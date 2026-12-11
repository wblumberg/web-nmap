"""Versioned definitions, published assignments, private drafts, immutable receipts."""
from datetime import datetime, timedelta, timezone
import json
from uuid import uuid4

from fastapi import HTTPException
from starlette.concurrency import run_in_threadpool
from backend.api.services.forecast_validity import validate_package
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from .engine import get_engine
from backend.api.services.forecast_collection import digest, normalize_responses


def decoded(value):
    return json.loads(value) if isinstance(value, str) else value


def row_dict(row):
    value = dict(row)
    for name in ('document', 'snapshot', 'responses', 'payload', 'author', 'regions'):
        if name in value:
            value[name] = decoded(value[name])
    return value


async def add_definition(user_id, document):
    definition = document['definition']
    try:
        async with get_engine().begin() as connection:
            result = await connection.execute(text('''
                INSERT INTO forecast_definitions (id,owner_id,definition_key,version,title,sha256,document)
                VALUES (:id,:owner,:key,:version,:title,:sha256,CAST(:document AS jsonb)) RETURNING *
            '''), {'id':uuid4(),'owner':user_id,'key':definition['id'],'version':definition['definitionVersion'],
                   'title':definition['title'],'sha256':digest(document),'document':json.dumps(document)})
            return row_dict(result.mappings().one())
    except IntegrityError:
        raise HTTPException(409, 'This definition version already exists; upload a new version number') from None


async def definitions(user_id):
    async with get_engine().connect() as connection:
        result = await connection.execute(text('''SELECT id,title,definition_key,version,created_at,sha256
            FROM forecast_definitions WHERE owner_id=:owner ORDER BY created_at DESC LIMIT 200'''), {'owner':user_id})
        return [dict(row) for row in result.mappings()]


async def definition(definition_id, user_id):
    async with get_engine().connect() as connection:
        result = await connection.execute(text('SELECT * FROM forecast_definitions WHERE id=:id AND owner_id=:owner'),
                                          {'id':definition_id,'owner':user_id})
        row = result.mappings().one_or_none()
        if row is None:
            raise HTTPException(404, 'Definition not found')
        return row_dict(row)


async def add_assignment(assignment_id, user_id, definition_id, title, deadline, snapshot):
    async with get_engine().begin() as connection:
        await connection.execute(text('''INSERT INTO forecast_assignments
            (id,owner_id,definition_id,title,deadline,snapshot)
            VALUES (:id,:owner,:definition,:title,:deadline,CAST(:snapshot AS jsonb))'''),
            {'id':assignment_id,'owner':user_id,'definition':definition_id,'title':title,
             'deadline':deadline,'snapshot':json.dumps(snapshot)})
    return snapshot


async def assignments(include_removed=False, *, status='all', query='', limit=200, offset=0, user_id=None):
    closed = "(NOT active OR COALESCE(snapshot->>'lateSubmissionPolicy'='reject' AND deadline<=now(),false))"
    search = '%' + query.replace('\\','\\\\').replace('%','\\%').replace('_','\\_') + '%'
    async with get_engine().connect() as connection:
        result = await connection.execute(text(f'''WITH selected AS (
            SELECT * FROM forecast_assignments WHERE (active OR :removed)
            AND (:status='all' OR (:status='closed' AND {closed}) OR (:status='open' AND NOT {closed}))
            AND (title ILIKE :search OR snapshot->'definition'->>'id' ILIKE :search OR EXISTS (
                SELECT 1 FROM jsonb_array_elements(snapshot->'definition'->'regions') r
                WHERE COALESCE(r->>'label',r->>'id') ILIKE :search))
            ORDER BY {closed}, CASE WHEN NOT {closed} THEN deadline END ASC NULLS LAST,
                CASE WHEN {closed} THEN deadline END DESC NULLS LAST, published_at DESC, id
            LIMIT :limit OFFSET :offset)
            SELECT id,owner_id,title,published_at,deadline,active,retired_at,replacement_id,
                snapshot->>'lateSubmissionPolicy' AS late_submission_policy,
                snapshot->>'referenceTime' AS reference_time,
                jsonb_array_length(snapshot->'tasks') AS task_count,
                (SELECT MIN((t->>'validStart')::timestamptz) FROM jsonb_array_elements(snapshot->'tasks') t) AS valid_start,
                (SELECT MAX((t->>'validEnd')::timestamptz) FROM jsonb_array_elements(snapshot->'tasks') t) AS valid_end,
                (SELECT jsonb_agg(jsonb_build_object('id',r->>'id','label',COALESCE(r->>'label',r->>'id')))
                    FROM jsonb_array_elements(snapshot->'definition'->'regions') r) AS regions,
                progress.submission_count,progress.last_submitted_at,draft.draft_updated_at,
                COALESCE(draft.draft_revision > 0,false) AS has_draft
            FROM selected
            LEFT JOIN LATERAL (SELECT COUNT(*) AS submission_count,MAX(s.submitted_at) AS last_submitted_at
                FROM forecast_submissions s WHERE s.assignment_id=selected.id AND s.user_id=:user) progress ON true
            LEFT JOIN LATERAL (SELECT d.revision AS draft_revision,d.updated_at AS draft_updated_at
                FROM forecast_drafts d JOIN forecast_assignments a ON a.id=d.assignment_id
                WHERE d.assignment_id=selected.id AND d.user_id=:user AND {EXPIRY_SQL} > now()) draft ON true
            ORDER BY {closed}, CASE WHEN NOT {closed} THEN deadline END ASC NULLS LAST,
                CASE WHEN {closed} THEN deadline END DESC NULLS LAST, published_at DESC, id'''),
            {'removed':include_removed,'status':status,'search':search,'limit':limit,'offset':offset,'user':user_id})
        return [row_dict(row) for row in result.mappings()]


async def assignment(assignment_id, connection=None):
    if connection is None:
        async with get_engine().connect() as connection:
            return await assignment(assignment_id, connection)
    result = await connection.execute(text('SELECT snapshot,active,retired_at,replacement_id FROM forecast_assignments WHERE id=:id FOR SHARE'), {'id':assignment_id})
    value = result.mappings().one_or_none()
    if value is None:
        raise HTTPException(404, 'Forecast package not found')
    return {**decoded(value['snapshot']), 'active':value['active'],
            'retiredAt':value['retired_at'].isoformat() if value['retired_at'] else None,
            'replacementId':str(value['replacement_id']) if value['replacement_id'] else None}


MAX_DRAFT_BYTES = 5 * 1024 * 1024
DRAFT_DAYS = 30
CLOSED_GRACE_DAYS = 7
# LEAST ignores NULL: accepting late submissions does not close a request.
EXPIRY_SQL = """LEAST(d.updated_at + interval '30 days', CASE
    WHEN a.snapshot->>'lateSubmissionPolicy' = 'reject'
    THEN a.deadline + interval '7 days' END, a.retired_at + interval '7 days')"""


def draft_metadata(snapshot, row=None):
    window_end = None
    if snapshot.get('deadline') and snapshot.get('lateSubmissionPolicy') == 'reject':
        window_end = datetime.fromisoformat(snapshot['deadline'].replace('Z','+00:00')) + timedelta(days=CLOSED_GRACE_DAYS)
    if snapshot.get('retiredAt'):
        retired_end = datetime.fromisoformat(snapshot['retiredAt']) + timedelta(days=CLOSED_GRACE_DAYS)
        window_end = min(window_end, retired_end) if window_end else retired_end
    expires = row['updated_at'] + timedelta(days=DRAFT_DAYS) if row else None
    if expires and window_end:
        expires = min(expires, window_end)
    can_submit = snapshot.get('active',True) and not (snapshot.get('lateSubmissionPolicy') == 'reject'
        and snapshot.get('deadline') and datetime.now(timezone.utc) >= datetime.fromisoformat(snapshot['deadline'].replace('Z','+00:00')))
    return {'canSubmit':can_submit,'expiresAt':expires,'draftWindowEndsAt':window_end,
            'canSave':bool(can_submit),'recoveryAvailable':window_end is None or datetime.now(timezone.utc) < window_end,
            'maxBytes':MAX_DRAFT_BYTES,'retentionDays':DRAFT_DAYS,'closedGraceDays':CLOSED_GRACE_DAYS}


async def cleanup_drafts(user_id=None, assignment_id=None, connection=None):
    if connection is None:
        async with get_engine().begin() as connection:
            return await cleanup_drafts(user_id, assignment_id, connection)
    result = await connection.execute(text(f'''WITH expired AS (
        SELECT d.ctid FROM forecast_drafts d JOIN forecast_assignments a ON a.id=d.assignment_id
        WHERE {EXPIRY_SQL} <= now()
        AND (CAST(:user AS uuid) IS NULL OR d.user_id=:user)
        AND (CAST(:assignment AS uuid) IS NULL OR d.assignment_id=:assignment)
        LIMIT 1000 FOR UPDATE OF d SKIP LOCKED)
        DELETE FROM forecast_drafts d USING expired e WHERE d.ctid=e.ctid'''),
        {'user':user_id,'assignment':assignment_id})
    return result.rowcount


async def draft(assignment_id, user_id):
    async with get_engine().begin() as connection:
        snapshot = await assignment(assignment_id, connection)
        await cleanup_drafts(user_id, assignment_id, connection)
        result = await connection.execute(text(f'''SELECT d.revision,d.updated_at,d.responses
            FROM forecast_drafts d JOIN forecast_assignments a ON a.id=d.assignment_id
            WHERE d.assignment_id=:id AND d.user_id=:user AND {EXPIRY_SQL} > now()'''),
            {'id':assignment_id,'user':user_id})
        row = result.mappings().one_or_none()
        saved = {**(row_dict(row) if row else {'revision':0,'responses':{}}), **draft_metadata(snapshot,row)}
    saved['validation'] = await run_in_threadpool(validate_package,snapshot,saved['responses'])
    return saved


async def save_draft(assignment_id, user_id, revision, responses):
    serialized = json.dumps(responses, ensure_ascii=False, allow_nan=False)
    if len(serialized.encode('utf-8')) > MAX_DRAFT_BYTES:
        raise HTTPException(413, 'Draft exceeds the 5 MiB limit. Remove drawings or notes before saving.')
    async with get_engine().begin() as connection:
        snapshot = await assignment(assignment_id, connection)
        if not draft_metadata(snapshot)['recoveryAvailable']:
            raise HTTPException(410, 'The seven-day draft recovery period for this closed forecast package has ended')
        if not draft_metadata(snapshot)['canSubmit']:
            raise HTTPException(423, 'This forecast package is locked. Its saved draft can still be downloaded until it expires.')
        await cleanup_drafts(user_id, assignment_id, connection)
        if revision == 0:
            statement = '''INSERT INTO forecast_drafts (assignment_id,user_id,revision,responses)
                VALUES (:id,:user,nextval('forecast_draft_revision_seq'),CAST(:responses AS jsonb))
                ON CONFLICT (assignment_id,user_id) DO NOTHING RETURNING revision,updated_at,responses'''
        else:
            statement = '''UPDATE forecast_drafts SET revision=nextval('forecast_draft_revision_seq'),
                responses=CAST(:responses AS jsonb),updated_at=now()
                WHERE assignment_id=:id AND user_id=:user AND revision=:revision
                RETURNING revision,updated_at,responses'''
        result = await connection.execute(text(statement),
            {'id':assignment_id,'user':user_id,'revision':revision,'responses':serialized})
        row = result.mappings().one_or_none()
        if row is None:
            raise HTTPException(409, 'This draft changed, expired, or was deleted. Download a backup and refresh before saving.')
        saved = {**row_dict(row), **draft_metadata(snapshot,row)}
    saved['validation'] = await run_in_threadpool(validate_package,snapshot,responses)
    return saved


async def delete_draft(assignment_id, user_id, revision):
    async with get_engine().begin() as connection:
        snapshot = await assignment(assignment_id, connection)
        if not draft_metadata(snapshot)['canSubmit']:
            raise HTTPException(423, 'This forecast package is locked; saved drafts cannot be changed.')
        # Compare-and-delete preserves work saved by another tab during confirmation.
        result = await connection.execute(text('''SELECT revision FROM forecast_drafts
            WHERE assignment_id=:id AND user_id=:user FOR UPDATE'''),{'id':assignment_id,'user':user_id})
        current = result.scalar_one_or_none()
        if current is not None and current != revision:
            raise HTTPException(409, 'This draft changed in another tab. Refresh before deleting it.')
        await connection.execute(text('DELETE FROM forecast_drafts WHERE assignment_id=:id AND user_id=:user AND revision=:revision'),
            {'id':assignment_id,'user':user_id,'revision':revision})
        return {'revision':0,'responses':{},**draft_metadata(snapshot)}


async def submit(assignment_id, user, revision, request_key, check_collection):
    async with get_engine().begin() as connection:
        snapshot = await assignment(assignment_id, connection)
        # Serializes edits and submissions from the same user's tabs.
        result = await connection.execute(text("""SELECT d.revision,d.responses FROM forecast_drafts d
            JOIN forecast_assignments a ON a.id=d.assignment_id
            WHERE d.assignment_id=:id AND d.user_id=:user AND """ + EXPIRY_SQL + """ > now() FOR UPDATE OF d"""), {'id':assignment_id,'user':user['id']})
        saved = result.mappings().one_or_none()
        previous = await connection.execute(text('''SELECT * FROM forecast_submissions
            WHERE assignment_id=:id AND user_id=:user AND request_key=:key'''),
            {'id':assignment_id,'user':user['id'],'key':request_key})
        existing = previous.mappings().one_or_none()
        if existing:
            return row_dict(existing)
        if not snapshot.get('active',True):
            raise HTTPException(410,'This forecast package has been removed or replaced. Download your draft before it expires.')
        if saved is None or saved['revision'] != revision:
            raise HTTPException(409, 'Save the latest draft before submitting')
        responses = normalize_responses(snapshot, decoded(saved['responses']), check_collection, final=True)
        now, submission_id = datetime.now(timezone.utc), uuid4()
        deadline = snapshot.get('deadline')
        late = bool(deadline and now > datetime.fromisoformat(deadline.replace('Z','+00:00')))
        if late and snapshot.get('lateSubmissionPolicy') == 'reject':
            raise HTTPException(422, 'This forecast package deadline has passed')
        validation = await run_in_threadpool(validate_package,snapshot,responses)
        if not validation['valid'] or not validation['complete']:
            raise HTTPException(422,{'message':'Forecast validation failed. Correct the listed issues before submitting.','validation':validation})
        now = datetime.now(timezone.utc)
        late = bool(deadline and now >= datetime.fromisoformat(deadline.replace('Z','+00:00')))
        if late and snapshot.get('lateSubmissionPolicy') == 'reject':
            raise HTTPException(422, 'This forecast package deadline has passed')
        for task_id,response in responses.items():
            checked = validation['tasks'][task_id]
            response['collection']['forecastValidation'] = {
                'performed':True,'version':validation['version'],'status':checked['status'],
                'valid':True if checked['status']=='valid' else False if checked['status']=='invalid' else None,
                'issues':checked['issues'],'verificationPerformed':False}
        result = await connection.execute(text('''SELECT COALESCE(MAX(revision),0)+1 FROM forecast_submissions
            WHERE assignment_id=:id AND user_id=:user'''), {'id':assignment_id,'user':user['id']})
        next_revision = result.scalar_one()
        payload = {'formatVersion':1,'submissionId':str(submission_id),'assignment':snapshot,
                   'submittedBy':{'id':str(user['id']),'email':user['email']},'submittedAt':now.isoformat(),
                   'revision':next_revision,'late':late,'responses':responses,
                   'meteorologicalValidationPerformed':True,'verificationPerformed':False,'validation':validation}
        result = await connection.execute(text('''INSERT INTO forecast_submissions
            (id,assignment_id,user_id,request_key,revision,submitted_at,late,sha256,payload)
            VALUES (:id,:assignment,:user,:key,:revision,:now,:late,:sha256,CAST(:payload AS jsonb)) RETURNING *'''),
            {'id':submission_id,'assignment':assignment_id,'user':user['id'],'key':request_key,
             'revision':next_revision,'now':now,'late':late,'sha256':digest(payload),'payload':json.dumps(payload)})
        return row_dict(result.mappings().one())


async def submissions(assignment_id, user_id, publisher=False, full=False):
    await assignment(assignment_id)
    columns = 's.*' if full else 's.id,s.user_id,s.revision,s.submitted_at,s.late,s.sha256,s.payload->\'submittedBy\' AS author'
    async with get_engine().connect() as connection:
        result = await connection.execute(text(f'''SELECT {columns} FROM forecast_submissions s
            JOIN forecast_assignments a ON a.id=s.assignment_id WHERE a.id=:id
            AND (s.user_id=:user OR (:publisher AND a.owner_id=:user))
            ORDER BY s.submitted_at DESC'''), {'id':assignment_id,'user':user_id,'publisher':publisher})
        return [row_dict(row) for row in result.mappings()]


async def submission(submission_id, user_id, publisher=False):
    async with get_engine().connect() as connection:
        result = await connection.execute(text('''SELECT s.* FROM forecast_submissions s
            JOIN forecast_assignments a ON a.id=s.assignment_id WHERE s.id=:id
            AND (s.user_id=:user OR (:publisher AND a.owner_id=:user))'''),
            {'id':submission_id,'user':user_id,'publisher':publisher})
        row = result.mappings().one_or_none()
        if row is None:
            raise HTTPException(404, 'Submission not found')
        return row_dict(row)
