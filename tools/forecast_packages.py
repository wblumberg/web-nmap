"""Server-side forecast package management: webnmap packages --help."""
import argparse
import asyncio
import json
import os
from pathlib import Path
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from backend.data_access.postgres import engine, forecasts as store
from backend.api.access_identity import AccessSettings
from backend.api.services.forecast_collection import digest
from backend.api.services.forecast_packages import prepare_definition, package_snapshot, publish


def read_definition(path):
    data = Path(path).read_bytes()
    if len(data) > 1024*1024:
        raise ValueError('Definition files must be at most 1 MiB')
    def finite(value):
        raise ValueError('Non-finite JSON is not supported')
    # Re-encoding below also rejects numeric overflow parsed as infinity.
    document = json.loads(data,parse_constant=finite)
    json.dumps(document,allow_nan=False)
    return prepare_definition(document)


async def owner_account(email=None):
    publishers = {v.strip().casefold() for v in os.environ.get('WEBNMAP_FORECAST_PUBLISHERS','').split(',') if v.strip()}
    if email is None and len(publishers) == 1:
        email = next(iter(publishers))
    if not email or email.casefold() not in publishers:
        raise ValueError('Select an allowlisted publisher with --owner EMAIL (WEBNMAP_FORECAST_PUBLISHERS)')
    settings = AccessSettings.from_env()
    async with engine.get_engine().connect() as connection:
        result = await connection.execute(text('SELECT id,email FROM app_users WHERE issuer=:issuer AND email=:email AND active'),
            {'issuer':settings.issuer,'email':email.casefold()})
        user = result.mappings().one_or_none()
        if user is None:
            raise ValueError('The publisher must sign in to WebNMAP once before managing packages')
        return dict(user)


async def register_definition(user_id,document):
    async with engine.get_engine().connect() as connection:
        result = await connection.execute(text('''SELECT * FROM forecast_definitions
            WHERE owner_id=:owner AND definition_key=:key AND version=:version'''),
            {'owner':user_id,'key':document['definition']['id'],'version':document['definition']['definitionVersion']})
        row = result.mappings().one_or_none()
    if row:
        if row['sha256'] != digest(document):
            raise ValueError('This definition version already has different content; increment definitionVersion')
        return store.row_dict(row)
    return await store.add_definition(user_id,document)


async def owned_package(package_id,user):
    snapshot = await store.assignment(package_id)
    if snapshot['ownerId'] != str(user['id']):
        raise ValueError('This package belongs to another publisher')
    return snapshot


async def retire(package_id,user_id,replacement=None,connection=None):
    if connection is None:
        async with engine.get_engine().begin() as connection:
            return await retire(package_id,user_id,replacement,connection)
    result = await connection.execute(text('''UPDATE forecast_assignments SET active=false,
        retired_at=COALESCE(retired_at,now()),replacement_id=COALESCE(:replacement,replacement_id)
        WHERE id=:id AND owner_id=:owner AND active RETURNING id'''),
        {'id':package_id,'owner':user_id,'replacement':replacement})
    if result.scalar_one_or_none() is None:
        raise ValueError('Package is already removed or replaced')


async def execute(args):
    if args.command == 'validate':
        document,count = read_definition(args.file)
        return {'valid':True,'id':document['definition']['id'],'title':document['definition']['title'],
                'tasks':count,'meteorologicalValidationPerformed':False}
    user = await owner_account(args.owner)
    if args.command == 'list':
        return [item for item in await store.assignments(args.include_removed) if str(item['owner_id']) == str(user['id'])]
    if args.command == 'add':
        document,_ = read_definition(args.file)
        record = await register_definition(user['id'],document)
        body = {'referenceTime':args.reference_time,'lateSubmissionPolicy':args.late_policy}
        if args.title is not None: body['title']=args.title
        if args.deadline: body['deadline']=args.deadline
        return await publish(record,user['id'],body)
    old = await owned_package(args.id,user)
    if args.command == 'show':
        return {'formatVersion':1,'definition':old['definition']} if args.definition_only else old
    if args.command == 'remove':
        await retire(args.id,user['id'])
        return {'removed':str(args.id),'collectedForecastsPreserved':True}
    if args.command == 'edit':
        if not any(getattr(args,key) is not None for key in ('file','title','reference_time','deadline','late_policy')):
            raise ValueError('Supply an edit: --definition, --title, --reference-time, --deadline, or --late-policy')
        if not old['active']: raise ValueError('Cannot edit a removed package')
        record = await register_definition(user['id'],read_definition(args.file)[0]) if args.file else await store.definition(UUID(old['definitionId']),user['id'])
        body = {'referenceTime':args.reference_time or old['referenceTime'],
                'title':args.title if args.title is not None else old['title'],
                'deadline':old['deadline'] if args.deadline is None else (None if args.deadline == 'none' else args.deadline),
                'lateSubmissionPolicy':args.late_policy or old['lateSubmissionPolicy']}
        package_id,deadline,snapshot = package_snapshot(record,user['id'],body)
        async with engine.get_engine().begin() as connection:
            # One transaction publishes the replacement and retires the old ID.
            await connection.execute(text('''INSERT INTO forecast_assignments
                (id,owner_id,definition_id,title,deadline,snapshot)
                VALUES (:id,:owner,:definition,:title,:deadline,CAST(:snapshot AS jsonb))'''),
                {'id':package_id,'owner':user['id'],'definition':record['id'],'title':snapshot['title'],
                 'deadline':deadline,'snapshot':json.dumps(snapshot)})
            await retire(args.id,user['id'],package_id,connection)
        return {**snapshot,'replaces':str(args.id)}
    raise ValueError('Unknown package command')


def parser():
    result = argparse.ArgumentParser(prog='webnmap packages',description=__doc__)
    sub = result.add_subparsers(dest='command',required=True)
    check = sub.add_parser('validate',help='Check a definition without publishing or connecting to the database')
    check.add_argument('file',type=Path)
    for name in ('list','show','add','edit','remove'):
        command = sub.add_parser(name,help={'list':'List packages','show':'Print package or definition JSON',
            'add':'Publish a package from a definition','edit':'Publish a replacement version; preserve old forecasts',
            'remove':'Retire a package; preserve collected forecasts'}[name])
        command.add_argument('--owner',help='Publisher email; defaults to the sole configured publisher')
        if name in ('show','edit','remove'): command.add_argument('id',type=UUID)
        if name == 'list': command.add_argument('--include-removed',action='store_true')
        if name == 'show': command.add_argument('--definition-only',action='store_true')
        if name == 'add': command.add_argument('file',type=Path)
        if name == 'edit': command.add_argument('--definition',dest='file',type=Path)
        if name in ('add','edit'):
            command.add_argument('--reference-time',required=name=='add',help='ISO 8601 UTC reference time, e.g. 2026-12-02T12:00:00Z')
            command.add_argument('--title')
            command.add_argument('--deadline',help='ISO 8601 deadline; edit accepts none to clear it')
            command.add_argument('--late-policy',choices=('record','reject'),default='record' if name=='add' else None)
    return result


def main(argv=None):
    command = parser()
    args = command.parse_args(argv)
    async def run():
        try:
            return await execute(args)
        finally:
            if engine._engine is not None: await engine._engine.dispose()
    try:
        value = asyncio.run(run())
        print(json.dumps(value,indent=2,default=str,allow_nan=False))
        return 0
    except HTTPException as error:
        command.error(str(error.detail))
    except (ValueError,OSError) as error:
        command.error(str(error))
    except SQLAlchemyError:
        command.error('Package storage is unavailable. Check database access and apply migrations 014–017.')


if __name__ == '__main__':
    raise SystemExit(main())
