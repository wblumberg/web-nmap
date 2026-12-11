import asyncio
from copy import deepcopy
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import unittest
from unittest.mock import AsyncMock, patch
from uuid import UUID, uuid4

import httpx
from fastapi import FastAPI, HTTPException
from sqlalchemy import text

from backend.api.access_identity import AccessVerifier, AccountPrivacyMiddleware
from backend.api.routers import accounts, forecasts
from backend.api.services.forecast_collection import definition_document, expand_tasks, normalize_responses
from backend.api.tests.test_access_accounts import SETTINGS, JWK, token
from backend.data_access.postgres import engine

EXAMPLE = Path(__file__).resolve().parents[3] / 'docs/examples/forecast-assignment-proposal.json'


def example():
    return json.loads(EXAMPLE.read_text())


class ForecastContractTests(unittest.TestCase):
    def test_dimensions_and_times_are_frozen_and_deterministic(self):
        definition = definition_document(example())['definition']
        assignment_id = uuid4()
        tasks = expand_tasks(definition,assignment_id,datetime(2026,12,2,12,tzinfo=timezone.utc))
        self.assertEqual(len(tasks),12)
        self.assertEqual(tasks,expand_tasks(definition,assignment_id,datetime(2026,12,2,12,tzinfo=timezone.utc)))
        self.assertEqual(tasks[0]['validEnd'],'2026-12-03T12:00:00Z')
        self.assertEqual({task['eventThreshold'] for task in tasks},{3,6,12})
        self.assertEqual(len({task['id'] for task in tasks}),12)

    def test_malformed_definitions_and_expansion_limits(self):
        mutations = [lambda d:d.update(formatVersion='proposal-1'),
            lambda d:d.update(formatVersion=True),
            lambda d:d['definition']['products'][0].update(kind=[]),
            lambda d:d['definition']['products'][0].update(event={'thresholds':[]}),
            lambda d:d['definition']['products'][0]['forecast'].update(probabilityLevels=[30]),
            lambda d:d['definition']['requirements'][0].update(productId=[]),
            lambda d:d['definition']['requirements'][0].update(regionIds=['missing']),
            lambda d:d['definition']['timeWindows'][0].update(endOffsetHours=-1)]
        for mutate in mutations:
            document = example(); mutate(document)
            with self.assertRaises(HTTPException) as error:
                definition_document(document)
            self.assertEqual(error.exception.status_code,422)
        document = example(); document['definition']['requirements'] *= 2
        with self.assertRaises(HTTPException):
            expand_tasks(definition_document(document)['definition'],uuid4(),datetime.now(timezone.utc))

    def test_collection_completeness_without_weather_validation(self):
        task = {'id':'task','required':True,'eventThreshold':6}
        assignment = {'tasks':[task]}
        normalize_responses(assignment,{},accounts.validate_collection)
        with self.assertRaises(HTTPException):
            normalize_responses(assignment,{},accounts.validate_collection,final=True)
        empty = {'task':{'status':'none'}}
        self.assertEqual(normalize_responses(assignment,empty,accounts.validate_collection,True)['task']['status'],'none')
        response = {'task':{'status':'complete','notes':'Discussion only'}}
        normalize_responses(assignment,response,accounts.validate_collection,True)
        response['task']['workspace'] = {'drawing':{'active':True}}
        with self.assertRaises(HTTPException):
            normalize_responses(assignment,response,accounts.validate_collection,True)


@unittest.skipUnless(os.environ.get('WEBNMAP_FORECAST_DB_TEST') == '1', 'requires forecast schema and database access')
class ForecastDatabaseRouteTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.suffix = uuid4().hex
        self.email = f'forecast-test-{self.suffix}@example.invalid'
        self.other_email = f'forecast-other-{self.suffix}@example.invalid'
        self.verifier = patch.object(accounts,'get_access_verifier',return_value=AccessVerifier(SETTINGS,AsyncMock(return_value={'keys':[JWK]})))
        self.verifier.start()
        self.env = patch.dict(os.environ,{'WEBNMAP_FORECAST_PUBLISHERS':self.email,'WEBNMAP_AUTH_MODE':'cloudflare','WEBNMAP_ACCESS_TEAM_DOMAIN':SETTINGS.issuer,'WEBNMAP_ACCESS_AUD':SETTINGS.audience})
        self.env.start()
        app = FastAPI(); app.add_middleware(AccountPrivacyMiddleware)
        app.include_router(forecasts.router,prefix='/api/v1/forecasts')
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url='http://test/api/v1/forecasts')
        self.publisher = {'Cf-Access-Jwt-Assertion':token(email=self.email,sub=self.suffix)}
        self.other = {'Cf-Access-Jwt-Assertion':token(email=self.other_email,sub='other-'+self.suffix)}

    async def asyncTearDown(self):
        await self.client.aclose(); self.verifier.stop(); self.env.stop()
        async with engine.get_engine().begin() as connection:
            params = {'first':self.email,'other':self.other_email,'issuer':SETTINGS.issuer}
            users = '(SELECT id FROM app_users WHERE issuer=:issuer AND email IN (:first,:other))'
            for table in ('forecast_submissions','forecast_drafts'):
                await connection.execute(text(f'DELETE FROM {table} WHERE user_id IN {users}'),params)
            await connection.execute(text(f'UPDATE forecast_assignments SET replacement_id=NULL WHERE owner_id IN {users}'),params)
            for table in ('forecast_assignments','forecast_definitions'):
                await connection.execute(text(f'DELETE FROM {table} WHERE owner_id IN {users}'),params)
            await connection.execute(text('DELETE FROM app_users WHERE issuer=:issuer AND email IN (:first,:other)'),params)
        await engine.get_engine().dispose(); engine._engine = None

    async def make_definition(self):
        from fastapi.encoders import jsonable_encoder
        from backend.data_access.postgres import forecasts as storage
        from backend.api.services.forecast_packages import prepare_definition
        self.owner = await accounts.store.resolve_user({'issuer':SETTINGS.issuer,'subject':self.suffix,'email':self.email})
        return jsonable_encoder(await storage.add_definition(self.owner['id'],prepare_definition(example())[0]))

    async def make_package(self,body):
        from backend.api.services.forecast_packages import publish
        from backend.data_access.postgres import forecasts as storage
        record = await storage.definition(UUID(body['definitionId']),self.owner['id'])
        return await publish(record,self.owner['id'],body)

    async def call(self,method,path,headers=None,expected=200,**kwargs):
        result = await self.client.request(method,path,headers=headers or self.publisher,**kwargs)
        self.assertEqual(result.status_code,expected,result.text)
        self.assertEqual(result.headers['Cache-Control'],'private, no-store')
        self.assertEqual(result.headers['Cloudflare-CDN-Cache-Control'],'no-store')
        return result.json()

    async def test_complete_collection_lifecycle_and_authorization(self):
        unsigned = await self.client.get('/capabilities')
        self.assertEqual(unsigned.status_code,401)
        forged = await self.client.get('/capabilities',headers={'Cf-Access-Authenticated-User-Email':self.email})
        self.assertEqual(forged.status_code,401)
        self.assertFalse((await self.call('GET','/capabilities',self.other))['canPublish'])
        await self.call('POST','/definitions',self.other,expected=405,json=example())
        definition = await self.make_definition()
        with self.assertRaises(HTTPException) as duplicate:
            await self.make_definition()
        self.assertEqual(duplicate.exception.status_code,409)
        body = {'definitionId':definition['id'],'referenceTime':'2026-12-02T12:00:00Z',
                'deadline':'2000-01-01T00:00:00Z','lateSubmissionPolicy':'record'}
        assignment = await self.make_package(body)
        route = '/assignments/'+assignment['id']
        self.assertEqual((await self.call('GET',route,self.other))['tasks'],assignment['tasks'])
        responses = {task['id']:{'status':'none'} for task in assignment['tasks']}
        first_task = assignment['tasks'][0]['id']
        responses[first_task] = {'status':'complete','notes':'Test forecast','collection':{
            'type':'FeatureCollection','features':[{'type':'Feature','properties':{'forecastTask':{'id':'spoof'},'kind':'contour','value':10,'units':'%'},
            'geometry':{'type':'Polygon','coordinates':[[[-100,36],[-99,36],[-99,37],[-100,36]]]}}]}}
        saved = await self.call('PUT',route+'/draft',self.other,json={'expectedRevision':0,'responses':responses})
        self.assertEqual(saved['responses'][first_task]['collection']['features'][0]['properties']['forecastTask'],assignment['tasks'][0])
        self.assertEqual((await self.call('GET',route+'/draft'))['revision'],0)
        await self.call('PUT',route+'/draft',self.other,expected=409,json={'expectedRevision':0,'responses':{}})
        # Two concurrent writers with the same revision cannot overwrite each other.
        writes = await asyncio.gather(*[self.client.put(route+'/draft',headers=self.other,
            json={'expectedRevision':saved['revision'],'responses':responses}) for _ in range(2)])
        self.assertEqual(sorted(r.status_code for r in writes),[200,409])
        latest = (await self.call('GET',route+'/draft',self.other))['revision']
        submit = {'expectedRevision':latest,'submissionKey':str(uuid4())}
        receipt = await self.call('POST',route+'/submissions',self.other,expected=201,json=submit)
        repeated = await self.call('POST',route+'/submissions',self.other,expected=201,json=submit)
        self.assertEqual(receipt['id'],repeated['id']); self.assertTrue(receipt['late'])
        payload = (await self.call('GET','/submissions/'+receipt['id'],self.other))['payload']
        self.assertEqual(payload['submittedBy']['email'],self.other_email)
        self.assertTrue(payload['meteorologicalValidationPerformed'])
        self.assertTrue(payload['validation']['valid']); self.assertFalse(payload['verificationPerformed'])
        self.assertEqual((await self.call('GET',route+'/submissions'))['submissions'][0]['author']['email'],self.other_email)
        collected = await self.call('GET',route+'/collection')
        self.assertEqual(len(collected['submissions']),1)
        await self.call('GET',route+'/collection',self.other,expected=403)
        # Editing a draft leaves the prior submission immutable.
        edited = await self.call('PUT',route+'/draft',self.other,json={'expectedRevision':latest,'responses':{}})
        await self.call('POST',route+'/submissions',self.other,expected=422,json={'expectedRevision':edited['revision'],'submissionKey':str(uuid4())})
        self.assertEqual((await self.call('GET','/submissions/'+receipt['id'],self.other))['payload'],payload)
        # Publisher's own submission is private from another participant.
        own_draft = await self.call('PUT',route+'/draft',json={'expectedRevision':0,'responses':responses})
        own = await self.call('POST',route+'/submissions',expected=201,json={'expectedRevision':own_draft['revision'],'submissionKey':str(uuid4())})
        await self.call('GET','/submissions/'+own['id'],self.other,expected=404)
        body['lateSubmissionPolicy']='reject'
        body['deadline'] = datetime.now(timezone.utc).isoformat()
        closed = await self.make_package(body)
        closed_route = '/assignments/'+closed['id']
        empty = {task['id']:{'status':'none'} for task in closed['tasks']}
        await self.call('PUT',closed_route+'/draft',self.other,expected=423,json={'expectedRevision':0,'responses':empty})

    async def test_draft_limits_cleanup_delete_and_no_stale_resurrection(self):
        from datetime import timedelta
        from backend.data_access.postgres import forecasts as storage
        definition = await self.make_definition()
        async def publish(policy='record', deadline=None):
            body = {'definitionId':definition['id'],'referenceTime':'2026-12-02T12:00:00Z','lateSubmissionPolicy':policy}
            if deadline: body['deadline']=deadline.isoformat()
            return await self.make_package(body)
        snapshot = await publish()
        route = '/assignments/'+snapshot['id']
        responses = {t['id']:{'status':'none'} for t in snapshot['tasks']}
        saved = await self.call('PUT',route+'/draft',self.other,json={'expectedRevision':0,'responses':responses})
        self.assertEqual(saved['maxBytes'],5*1024*1024)
        expires = datetime.fromisoformat(saved['expiresAt'])
        self.assertAlmostEqual((expires-datetime.fromisoformat(saved['updated_at'])).total_seconds(),30*86400)
        receipt = await self.call('POST',route+'/submissions',self.other,expected=201,json={'expectedRevision':saved['revision'],'submissionKey':str(uuid4())})
        # Participants cannot delete another participant's saved draft.
        await self.call('DELETE',route+'/draft',json={'expectedRevision':0})
        self.assertEqual((await self.call('GET',route+'/draft',self.other))['revision'],saved['revision'])
        await self.call('DELETE',route+'/draft',self.other,expected=409,json={'expectedRevision':saved['revision']+1})
        await self.call('DELETE',route+'/draft',self.other,json={'expectedRevision':saved['revision']})
        replacement = await self.call('PUT',route+'/draft',self.other,json={'expectedRevision':0,'responses':responses})
        self.assertGreater(replacement['revision'],saved['revision'])
        await self.call('PUT',route+'/draft',self.other,expected=409,json={'expectedRevision':saved['revision'],'responses':{}})
        await self.call('DELETE',route+'/draft',self.other,expected=409,json={'expectedRevision':saved['revision']})
        # Transport cap and normalized persisted-size cap both leave prior work intact.
        await self.call('PUT',route+'/draft',self.other,expected=413,json={'expectedRevision':replacement['revision'],'padding':'x'*(5*1024*1024),'responses':{}})
        task = snapshot['tasks'][0]['id']
        with patch.object(storage,'MAX_DRAFT_BYTES',1000):
            await self.call('PUT',route+'/draft',self.other,expected=413,json={'expectedRevision':replacement['revision'],'responses':{task:{'notes':'x'*3000}}})
        self.assertEqual((await self.call('GET',route+'/draft',self.other))['revision'],replacement['revision'])
        # Backdate only this test user's draft. Cleanup must keep submissions.
        user_id = (await self.call('GET','/capabilities',self.other))['userId']
        async with engine.get_engine().begin() as connection:
            await connection.execute(text("UPDATE forecast_drafts SET updated_at=now()-interval '31 days' WHERE assignment_id=:id AND user_id=:user"),{'id':UUID(snapshot['id']),'user':UUID(user_id)})
        await self.call('POST',route+'/submissions',self.other,expected=409,json={'expectedRevision':replacement['revision'],'submissionKey':str(uuid4())})
        self.assertEqual(await storage.cleanup_drafts(user_id=UUID(user_id)),1)
        self.assertEqual((await self.call('GET',route+'/draft',self.other))['revision'],0)
        self.assertEqual((await self.call('GET','/submissions/'+receipt['id'],self.other))['id'],receipt['id'])
        now = datetime.now(timezone.utc)
        recent = await publish('reject',now+timedelta(days=1))
        recent_route = '/assignments/'+recent['id']
        current = await self.call('PUT',recent_route+'/draft',self.other,json={'expectedRevision':0,'responses':{}})
        async with engine.get_engine().begin() as connection:
            await connection.execute(text("UPDATE forecast_assignments SET deadline=:deadline,snapshot=jsonb_set(snapshot,'{deadline}',CAST(:stamp AS jsonb)) WHERE id=:id"),
                {'deadline':now-timedelta(days=6),'stamp':json.dumps((now-timedelta(days=6)).isoformat()),'id':UUID(recent['id'])})
        current = await self.call('GET',recent_route+'/draft',self.other)
        self.assertAlmostEqual((datetime.fromisoformat(current['expiresAt'])-now).total_seconds(),86400,delta=3)
        # A fresh edit cannot extend the absolute closed-request cutoff.
        old = await publish('reject',now-timedelta(days=8))
        old_route = '/assignments/'+old['id']
        await self.call('PUT',old_route+'/draft',self.other,expected=410,json={'expectedRevision':0,'responses':{}})
        # Simulate an existing draft on a request whose deadline has now elapsed.
        async with engine.get_engine().begin() as connection:
            await connection.execute(text('UPDATE forecast_assignments SET deadline=:deadline WHERE id=:id'),{'deadline':now-timedelta(days=8),'id':UUID(recent['id'])})
        self.assertEqual(await storage.cleanup_drafts(user_id=UUID(user_id)),1)
        self.assertEqual((await self.call('GET',recent_route+'/draft',self.other))['revision'],0)
        # Late-accepting requests are not closed by their deadline.
        late = await publish('record',now-timedelta(days=100))
        await self.call('PUT','/assignments/'+late['id']+'/draft',self.other,json={'expectedRevision':0,'responses':{}})
        self.assertEqual(await storage.cleanup_drafts(user_id=UUID(user_id)),0)

    async def test_server_package_cli_lifecycle(self):
        from tools.forecast_packages import execute, parser
        await self.make_definition()
        async def command(*argv):
            return await execute(parser().parse_args([*argv,'--owner',self.email]))
        document = EXAMPLE.parent/'forecast-spc-day1.json'
        created = await command('add',str(document),'--reference-time','2026-12-02T12:00:00Z')
        route = '/assignments/'+created['id']
        self.assertEqual(len(created['tasks']),3)
        responses = {task['id']:{'status':'none'} for task in created['tasks']}
        draft = await self.call('PUT',route+'/draft',self.other,json={'expectedRevision':0,'responses':responses})
        key = str(uuid4())
        receipt = await self.call('POST',route+'/submissions',self.other,expected=201,json={'expectedRevision':draft['revision'],'submissionKey':key})
        stored = await self.call('GET','/submissions/'+receipt['id'],self.other)
        edited = await command('edit',created['id'],'--title','Revised SPC package')
        self.assertNotEqual(edited['id'],created['id'])
        retired = await self.call('GET',route,self.other)
        self.assertFalse(retired['active']); self.assertEqual(retired['replacementId'],edited['id'])
        listed = await self.call('GET','/assignments',self.other)
        self.assertNotIn(created['id'],[item['id'] for item in listed['assignments']])
        self.assertIn(edited['id'],[item['id'] for item in listed['assignments']])
        metadata = await self.call('GET',route+'/draft',self.other)
        self.assertFalse(metadata['canSubmit']); self.assertFalse(metadata['canSave'])
        self.assertIsNotNone(metadata['draftWindowEndsAt'])
        await self.call('POST',route+'/submissions',self.other,expected=410,json={'expectedRevision':draft['revision'],'submissionKey':str(uuid4())})
        # Receipt retry remains idempotent even after the package is retired.
        retry = await self.call('POST',route+'/submissions',self.other,expected=201,json={'expectedRevision':draft['revision'],'submissionKey':key})
        self.assertEqual(retry['id'],receipt['id'])
        self.assertEqual((await self.call('GET','/submissions/'+receipt['id'],self.other))['payload'],stored['payload'])
        await command('remove',edited['id'])
        self.assertFalse((await self.call('GET','/assignments/'+edited['id']))['active'])
        old_records = await command('list','--include-removed')
        self.assertIn(UUID(created['id']),[item['id'] for item in old_records])
        # Retired-package cleanup observes the same seven-day bound while
        # retaining the immutable submission and its authorized download.
        from backend.data_access.postgres import forecasts as storage
        participant = await self.call('GET','/capabilities',self.other)
        async with engine.get_engine().begin() as connection:
            await connection.execute(text("UPDATE forecast_assignments SET retired_at=now()-interval '8 days' WHERE id=:id"),{'id':UUID(created['id'])})
        self.assertEqual(await storage.cleanup_drafts(user_id=UUID(participant['userId'])),1)
        self.assertEqual((await self.call('GET',route+'/draft',self.other))['revision'],0)
        self.assertEqual((await self.call('GET','/submissions/'+receipt['id'],self.other))['payload'],stored['payload'])
        await self.call('POST','/assignments',expected=405,json={})

    async def test_package_schedule_search_order_and_pagination(self):
        from datetime import timedelta
        from backend.data_access.postgres import forecasts as storage
        await self.make_definition()
        document = example(); document['definition']['definitionVersion']=2
        document['definition']['regions'][0]['label']=self.suffix+' Region'
        record = await storage.add_definition(self.owner['id'],document)
        now = datetime.now(timezone.utc)
        async def publish(title,minutes):
            return await self.make_package({'definitionId':str(record['id']),'referenceTime':'2026-12-02T12:00:00Z',
                'title':self.suffix+' '+title,'deadline':(now+timedelta(minutes=minutes)).isoformat(),'lateSubmissionPolicy':'reject'})
        second = await publish('Later',120)
        first = await publish('Nearest',60)
        closed = await publish('Past',-60)
        base = '/assignments?q='+self.suffix
        page = await self.call('GET',base+'&status=open&limit=1')
        self.assertTrue(page['hasMore']); self.assertEqual(page['assignments'][0]['id'],first['id'])
        brief = page['assignments'][0]
        self.assertEqual(brief['valid_start'],'2026-12-02T12:00:00+00:00')
        self.assertEqual(brief['valid_end'],'2026-12-04T12:00:00+00:00')
        self.assertEqual(brief['regions'][0]['label'],self.suffix+' Region')
        page2 = await self.call('GET',base+'&status=open&limit=1&offset=1')
        self.assertFalse(page2['hasMore']); self.assertEqual(page2['assignments'][0]['id'],second['id'])
        past = await self.call('GET',base+'&status=closed')
        self.assertEqual([r['id'] for r in past['assignments']],[closed['id']])
        regional = await self.call('GET','/assignments?q='+self.suffix+'%20Region&status=all')
        self.assertEqual(len(regional['assignments']),3)
        literal = await self.call('GET','/assignments?q='+self.suffix+'%25&status=all')
        self.assertEqual(literal['assignments'],[])
        await self.call('GET','/assignments?limit=101',expected=422)
        await self.call('GET','/assignments?status=invalid',expected=422)

    async def test_personal_package_progress_and_closing_deadline_lock(self):
        from datetime import timedelta
        definition = await self.make_definition()
        pkg = await self.make_package({'definitionId':definition['id'],
            'referenceTime':'2026-12-02T12:00:00Z','title':self.suffix,
            'deadline':(datetime.now(timezone.utc)+timedelta(days=1)).isoformat(),'lateSubmissionPolicy':'reject'})
        route='/assignments/'+pkg['id']
        responses={t['id']:{'status':'none'} for t in pkg['tasks']}
        saved=await self.call('PUT',route+'/draft',self.other,json={'expectedRevision':0,'responses':responses})
        brief=(await self.call('GET','/assignments?q='+self.suffix,self.other))['assignments'][0]
        self.assertTrue(brief['has_draft']); self.assertEqual(brief['submission_count'],0)
        own=(await self.call('GET','/assignments?q='+self.suffix))['assignments'][0]
        self.assertFalse(own['has_draft']); self.assertEqual(own['submission_count'],0)
        receipt=await self.call('POST',route+'/submissions',self.other,expected=201,json={'expectedRevision':saved['revision'],'submissionKey':str(uuid4())})
        brief=(await self.call('GET','/assignments?q='+self.suffix,self.other))['assignments'][0]
        self.assertEqual(brief['submission_count'],1); self.assertIsNotNone(brief['last_submitted_at'])
        own=(await self.call('GET','/assignments?q='+self.suffix))['assignments'][0]
        self.assertEqual(own['submission_count'],0); self.assertIsNone(own['last_submitted_at'])
        past=datetime.now(timezone.utc)-timedelta(seconds=1)
        async with engine.get_engine().begin() as connection:
            await connection.execute(text("UPDATE forecast_assignments SET deadline=:deadline,snapshot=jsonb_set(snapshot,'{deadline}',CAST(:stamp AS jsonb)) WHERE id=:id"),
                {'deadline':past,'stamp':json.dumps(past.isoformat()),'id':UUID(pkg['id'])})
        locked=await self.call('GET',route+'/draft',self.other)
        self.assertFalse(locked['canSave']); self.assertTrue(locked['recoveryAvailable'])
        await self.call('PUT',route+'/draft',self.other,expected=423,json={'expectedRevision':saved['revision'],'responses':{}})
        await self.call('DELETE',route+'/draft',self.other,expected=423,json={'expectedRevision':saved['revision']})
        await self.call('POST',route+'/submissions',self.other,expected=422,json={'expectedRevision':saved['revision'],'submissionKey':str(uuid4())})
        self.assertEqual((await self.call('GET',route+'/draft',self.other))['revision'],saved['revision'])
        self.assertEqual((await self.call('GET','/submissions/'+receipt['id'],self.other))['id'],receipt['id'])

    async def test_invalid_draft_saves_but_cannot_be_submitted(self):
        definition=await self.make_definition()
        pkg=await self.make_package({'definitionId':definition['id'],'referenceTime':'2026-12-02T12:00:00Z'})
        route='/assignments/'+pkg['id'];task=pkg['tasks'][0]
        responses={t['id']:{'status':'none'} for t in pkg['tasks']}
        feature={'type':'Feature','properties':{'kind':'contour','value':30,'units':'%'},
            'geometry':{'type':'Polygon','coordinates':[[[-104,36],[-100,36],[-100,39],[-104,39],[-104,36]]]}}
        responses[task['id']]={'status':'complete','workspace':{},'collection':{'type':'FeatureCollection',
            'forecastValidation':{'valid':True},'features':[feature]}}
        saved=await self.call('PUT',route+'/draft',self.other,json={'expectedRevision':0,'responses':responses})
        self.assertFalse(saved['validation']['valid'])
        self.assertEqual(saved['validation']['tasks'][task['id']]['status'],'invalid')
        check=await self.call('POST',route+'/validate',self.other,json={'expectedRevision':saved['revision']})
        self.assertFalse(check['validation']['valid'])
        await self.call('POST',route+'/validate',self.other,expected=409,json={'expectedRevision':saved['revision']+1})
        failed=await self.call('POST',route+'/submissions',self.other,expected=422,json={'expectedRevision':saved['revision'],'submissionKey':str(uuid4())})
        self.assertIn('validation',failed['detail'])
        # Correct the hierarchy without losing the saved invalid draft.
        lower=json.loads(json.dumps(feature));lower['properties']['value']=10
        responses[task['id']]['collection']['features'].append(lower)
        fixed=await self.call('PUT',route+'/draft',self.other,json={'expectedRevision':saved['revision'],'responses':responses})
        self.assertTrue(fixed['validation']['valid'],fixed['validation'])
        receipt=await self.call('POST',route+'/submissions',self.other,expected=201,json={'expectedRevision':fixed['revision'],'submissionKey':str(uuid4())})
        payload=(await self.call('GET','/submissions/'+receipt['id'],self.other))['payload']
        self.assertTrue(payload['validation']['valid']);self.assertFalse(payload['verificationPerformed'])

    async def test_conditional_probability_validation_runs_in_api_worker(self):
        from backend.api.services.forecast_packages import prepare_definition
        from backend.data_access.postgres import forecasts as storage
        await self.make_definition()
        document=json.loads((EXAMPLE.parent/'forecast-joint-conditional.json').read_text())
        # Keep this worker/LP test small; multipart CONUS is covered by region tests.
        region=document['definition']['regions'][0]
        region.pop('boundary',None)
        region['geometry']={'type':'Polygon','coordinates':[[[-102,36],[-96,36],[-96,42],[-102,42],[-102,36]]]}
        record=await storage.add_definition(self.owner['id'],prepare_definition(document)[0])
        pkg=await self.make_package({'definitionId':str(record['id']),'referenceTime':'2026-12-02T12:00:00Z'})
        route='/assignments/'+pkg['id'];region=pkg['definition']['regions'][0]['geometry']
        responses={t['id']:{'status':'complete','workspace':{},'collection':{'type':'FeatureCollection','features':[
            {'type':'Feature','geometry':region,'properties':{'kind':'contour','value':value,'units':'%'}}]}}
            for t,value in zip(pkg['tasks'],[60,50,40,80])}
        saved=await self.call('PUT',route+'/draft',self.other,json={'expectedRevision':0,'responses':responses})
        self.assertTrue(saved['validation']['valid'],saved['validation'])
        conditional=pkg['tasks'][-1]['id'];responses[conditional]['collection']['features'][0]['properties']['value']=60
        bad=await self.call('PUT',route+'/draft',self.other,json={'expectedRevision':saved['revision'],'responses':responses})
        self.assertFalse(bad['validation']['valid'])
        await self.call('POST',route+'/submissions',self.other,expected=422,json={'expectedRevision':bad['revision'],'submissionKey':str(uuid4())})


class DraftSizeGuardTests(unittest.IsolatedAsyncioTestCase):
    async def test_normalized_draft_size_is_checked_before_storage(self):
        from backend.data_access.postgres import forecasts as storage
        with patch.object(storage,'MAX_DRAFT_BYTES',100), patch.object(storage,'get_engine') as engine_mock:
            with self.assertRaises(HTTPException) as error:
                await storage.save_draft(uuid4(),uuid4(),0,{'notes':'é'*100})
            self.assertEqual(error.exception.status_code,413)
            engine_mock.assert_not_called()
