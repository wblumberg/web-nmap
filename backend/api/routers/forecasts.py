"""Authenticated collection and forecast validity reports, without observational verification."""
import json
import os
from uuid import UUID
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from sqlalchemy.exc import SQLAlchemyError

from .accounts import require_user, read_json_document, validate_collection
from ..services.forecast_collection import normalize_responses
from backend.data_access.postgres import forecasts as store

router = APIRouter(tags=['Forecast collection'])


def can_publish(user):
    emails = {value.strip().casefold() for value in os.environ.get('WEBNMAP_FORECAST_PUBLISHERS', '').split(',') if value.strip()}
    return user['email'].casefold() in emails


async def publisher(user=Depends(require_user)):
    if not can_publish(user):
        raise HTTPException(403, 'This account cannot publish forecast packages')
    return user


async def database(operation):
    try:
        return await operation
    except SQLAlchemyError:
        raise HTTPException(503, 'Forecast storage is temporarily unavailable; your work was not confirmed saved') from None


def expected_revision(body):
    value = body.get('expectedRevision') if isinstance(body, dict) else None
    if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value <= 9007199254740991:
        raise HTTPException(422, 'expectedRevision must be a nonnegative integer')
    return value


def parse_uuid(value, field):
    try:
        return UUID(str(value))
    except (ValueError, TypeError):
        raise HTTPException(422, f'Invalid {field}') from None


def download(value, filename):
    return Response(json.dumps(value, default=str, allow_nan=False), media_type='application/json',
                    headers={'Content-Disposition':f'attachment; filename="{filename}"'})


@router.get('/capabilities')
async def capabilities(user=Depends(require_user)):
    return {'canPublish':can_publish(user),'userId':str(user['id'])}


@router.get('/definitions')
async def definitions(user=Depends(publisher)):
    return {'definitions':await database(store.definitions(user['id']))}


@router.get('/definitions/{definition_id}')
async def definition(definition_id: UUID, user=Depends(publisher)):
    return await database(store.definition(definition_id, user['id']))


@router.get('/assignments')
async def assignments(status: Literal['open','closed','all'] = 'open', q: str = Query('',max_length=200),
                      limit: int = Query(25,ge=1,le=100), offset: int = Query(0,ge=0,le=1000000), user=Depends(require_user)):
    records = await database(store.assignments(include_removed=status!='open',status=status,query=q,limit=limit+1,offset=offset,user_id=user['id']))
    return {'assignments':records[:limit],'hasMore':len(records)>limit,'offset':offset,'limit':limit}


@router.get('/assignments/{assignment_id}')
async def assignment(assignment_id: UUID, user=Depends(require_user)):
    return await database(store.assignment(assignment_id))


@router.get('/assignments/{assignment_id}/draft')
async def draft(assignment_id: UUID, user=Depends(require_user)):
    return await database(store.draft(assignment_id, user['id']))


@router.put('/assignments/{assignment_id}/draft')
async def save_draft(assignment_id: UUID, request: Request, user=Depends(require_user)):
    body = await read_json_document(request, store.MAX_DRAFT_BYTES)
    revision = expected_revision(body)
    snapshot = await database(store.assignment(assignment_id))
    responses = normalize_responses(snapshot, body.get('responses'), validate_collection)
    return await database(store.save_draft(assignment_id,user['id'],revision,responses))


@router.delete('/assignments/{assignment_id}/draft')
async def delete_draft(assignment_id: UUID, request: Request, user=Depends(require_user)):
    body = await read_json_document(request, 4096)
    revision = expected_revision(body)
    return await database(store.delete_draft(assignment_id, user['id'], revision))


@router.post('/assignments/{assignment_id}/validate')
async def validate_draft(assignment_id: UUID, request: Request, user=Depends(require_user)):
    revision = expected_revision(await read_json_document(request,4096))
    saved = await database(store.draft(assignment_id,user['id']))
    if saved['revision'] != revision:
        raise HTTPException(409,'The draft changed; refresh before validating')
    return {'revision':saved['revision'],'validation':saved['validation']}


@router.post('/assignments/{assignment_id}/submissions', status_code=201)
async def submit(assignment_id: UUID, request: Request, user=Depends(require_user)):
    body = await read_json_document(request, 4096)
    revision = expected_revision(body)
    key = parse_uuid(body.get('submissionKey'), 'submissionKey')
    saved = await database(store.submit(assignment_id,user,revision,key,validate_collection))
    return {key:saved[key] for key in ('id','assignment_id','revision','submitted_at','late','sha256')}


@router.get('/assignments/{assignment_id}/submissions')
async def submissions(assignment_id: UUID, user=Depends(require_user)):
    return {'submissions':await database(store.submissions(assignment_id,user['id'],can_publish(user)))}


@router.get('/assignments/{assignment_id}/collection')
async def collection(assignment_id: UUID, user=Depends(require_user)):
    snapshot = await database(store.assignment(assignment_id))
    if not can_publish(user) or snapshot['ownerId'] != str(user['id']):
        raise HTTPException(403, 'Only the forecast package publisher can download the collected forecasts')
    records = await database(store.submissions(assignment_id,user['id'],True,full=True))
    return download({'formatVersion':1,'assignment':snapshot,'submissions':records},f'forecasts-{assignment_id}.json')


@router.get('/submissions/{submission_id}')
async def submission(submission_id: UUID, user=Depends(require_user)):
    record = await database(store.submission(submission_id,user['id'],can_publish(user)))
    return download(record,f'forecast-{submission_id}.json')
