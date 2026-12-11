"""Shared server-side package creation; no meteorological verification."""
from datetime import datetime, timezone
from uuid import uuid4
from fastapi import HTTPException
from .forecast_collection import definition_document, expand_tasks, timestamp, utc
from ..routers.accounts import validate_collection
from backend.data_access.postgres import forecasts as store
from .forecast_validity import check_task_mappings, region_geometry


def prepare_definition(document):
    document = definition_document(document)
    for region in document['definition']['regions']:
        validate_collection({'type':'FeatureCollection','features':[{'type':'Feature','properties':{},'geometry':region['geometry']}]})
        try:
            region_geometry(region['geometry'])
        except ValueError as error:
            raise HTTPException(422,str(error)) from None
    tasks = expand_tasks(document['definition'],uuid4(),datetime(2000,1,1,tzinfo=timezone.utc))
    check_task_mappings(document['definition'],tasks)
    return document, len(tasks)


def package_snapshot(record, user_id, body, package_id=None):
    reference = timestamp(body.get('referenceTime'))
    deadline = timestamp(body['deadline']) if body.get('deadline') else None
    title = body.get('title',record['title'])
    if not isinstance(title,str) or not 1 <= len(title.strip()) <= 200:
        raise HTTPException(422,'Enter a forecast package title of at most 200 characters')
    policy = body.get('lateSubmissionPolicy','record')
    if policy not in ('record','reject'):
        raise HTTPException(422,'lateSubmissionPolicy must be record or reject')
    package_id = package_id or uuid4()
    snapshot = {'id':str(package_id),'ownerId':str(user_id),'title':title.strip(),
        'definitionId':str(record['id']),'definitionSha256':record['sha256'],
        'definition':record['document']['definition'],'referenceTime':utc(reference),
        'deadline':utc(deadline) if deadline else None,'lateSubmissionPolicy':policy,
        'tasks':expand_tasks(record['document']['definition'],package_id,reference),
        'publishedAt':utc(datetime.now(timezone.utc)),'meteorologicalValidationPerformed':False}
    check_task_mappings(snapshot['definition'],snapshot['tasks'])
    return package_id, deadline, snapshot


async def publish(record,user_id,body):
    package_id, deadline, snapshot = package_snapshot(record,user_id,body)
    return await store.add_assignment(package_id,user_id,record['id'],snapshot['title'],deadline,snapshot)
