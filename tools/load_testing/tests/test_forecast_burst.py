from collections import Counter
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import hashlib
import json
import threading
from uuid import uuid4

import pytest

from tools.load_testing.forecast_burst import BurstRecorder, Identity, load_identities, plan_document, run_burst


@pytest.fixture
def forecast_server():
    """Protocol fixture only: no API imports, auth bypass, database, or geometry solver."""
    state = {'assignment': str(uuid4()), 'task': str(uuid4()), 'identities': {},
             'drafts': {}, 'submissions': {}, 'calls': Counter(), 'fail_validation': None,
             'cache_status': None, 'revision': 0, 'lock': threading.Lock()}
    class Handler(BaseHTTPRequestHandler):
        def send_json(self, value, status=200):
            body = json.dumps(value).encode()
            self.send_response(status)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Cache-Control', 'private, no-store')
            self.send_header('Cloudflare-CDN-Cache-Control', 'no-store')
            if state['cache_status']:
                self.send_header('CF-Cache-Status', state['cache_status'])
            self.end_headers()
            self.wfile.write(body)

        def dispatch(self):
            user = state['identities'].get(self.headers.get('Cf-Access-Jwt-Assertion'))
            if not user:
                self.send_json({'detail': 'Sign in'}, 401)
                return
            root = '/api/v1/forecasts/assignments/' + state['assignment']
            length = int(self.headers.get('Content-Length', '0'))
            payload = json.loads(self.rfile.read(length)) if length else {}
            with state['lock']:
                state['calls'][(self.command, self.path)] += 1
                if self.path == '/api/v1/forecasts/capabilities':
                    value, status = {'userId': user}, 200
                elif self.path == root:
                    value, status = {'id': state['assignment'], 'tasks': [{'id': state['task'], 'required': True}]}, 200
                elif self.path == root + '/draft' and self.command == 'GET':
                    value, status = state['drafts'].get(user, {'revision': 0, 'responses': {}}), 200
                elif self.path == root + '/draft' and self.command == 'PUT':
                    previous = state['drafts'].get(user, {'revision': 0})
                    if payload['expectedRevision'] != previous['revision']:
                        value, status = {'detail': 'conflict'}, 409
                    else:
                        state['revision'] += 1
                        value = {'revision': state['revision'], 'responses': payload['responses'],
                                 'validation': {'valid': True, 'complete': True}}
                        state['drafts'][user] = value
                        status = 200
                elif self.path == root + '/validate':
                    value = {'revision': state['drafts'][user]['revision'], 'validation': {
                        'valid': user != state['fail_validation'], 'complete': True}}
                    status = 200
                elif self.path == root + '/submissions':
                    key = (user, payload['submissionKey'])
                    if key not in state['submissions']:
                        receipt_payload = {'submittedBy': {'id': user}}
                        state['submissions'][key] = {'id': str(uuid4()), 'assignment_id': state['assignment'],
                            'revision': 1, 'sha256': hashlib.sha256(json.dumps(receipt_payload,
                                sort_keys=True, separators=(',', ':')).encode()).hexdigest(), 'payload': receipt_payload}
                    value, status = state['submissions'][key], 201
                elif self.path.startswith('/api/v1/forecasts/submissions/'):
                    value = next(v for (owner, _), v in state['submissions'].items()
                                 if v['id'] == self.path.split('/')[-1] and owner == user)
                    status = 200
                else:
                    value, status = {}, 404
            self.send_json(value, status)

        do_GET = dispatch
        do_PUT = dispatch
        do_POST = dispatch

        def log_message(self, *args):
            pass
    class Server(ThreadingHTTPServer):
        request_queue_size = 128
    server = Server(('127.0.0.1', 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield f'http://127.0.0.1:{server.server_port}', state
    server.shutdown()
    server.server_close()
    thread.join()


def prepare(state, count):
    identities = [Identity(str(uuid4()), f'fixture-token-{n}') for n in range(count)]
    state['identities'] = {i.token: i.user_id for i in identities}
    plan = {'version': 1, 'assignment_id': state['assignment'], 'participants': count,
        'responses': {state['task']: {'status': 'none'}}, 'timeout_seconds': 10, 'check_idempotency': True}
    return plan, identities


def test_30_distinct_users_submit_and_retry_once_without_duplicate_receipts(forecast_server):
    host, state = forecast_server
    plan, identities = prepare(state, 30)
    checkpoints = []
    report = run_burst(plan, identities, host, checkpoint=lambda value: checkpoints.append(json.loads(json.dumps(value))))
    assert report['completed'] == 30
    assert report['burst_started']
    assert len(state['drafts']) == len(state['submissions']) == 30
    assert len({r['submission_key'] for r in report['results']}) == 30
    assert report['groups']['forecast/submit']['status_counts'] == {'201': 30}
    assert report['groups']['forecast/idempotent-retry']['requests'] == 30
    assert report['groups']['forecast/verify-receipt']['failures'] == 0
    assert not any(method == 'DELETE' for method, _ in state['calls'])
    assert all(i.token not in json.dumps(report) for i in identities)
    assert [c['phase'] for c in checkpoints] == ['preparing', 'ready-to-submit']
    assert all(not r['prepared'] for r in checkpoints[0]['results'])
    assert {r['submission_key'] for r in checkpoints[0]['results']} == {r['submission_key'] for r in report['results']}


def test_http_error_status_is_preserved_even_when_response_is_falsey():
    class Response:
        status_code = 409
        headers = {'Cache-Control': 'private, no-store'}
        def __bool__(self):
            return False
    recorder = BurstRecorder()
    recorder.record('conflict', Response(), b'{}', 1, 'conflict')
    assert recorder.delivery.groups['conflict']['status_counts'] == {'409': 1}


def test_failed_preparation_aborts_whole_burst_without_deleting_saved_work(forecast_server):
    host, state = forecast_server
    plan, identities = prepare(state, 3)
    state['fail_validation'] = identities[0].user_id
    report = run_burst(plan, identities, host)
    assert not report['burst_started']
    assert not state['submissions']
    assert len(state['drafts']) == 3
    assert 'incomplete or invalid' in report['results'][0]['error']


def test_existing_draft_is_never_overwritten(forecast_server):
    host, state = forecast_server
    plan, identities = prepare(state, 1)
    previous = {'revision': 10, 'responses': {'existing': 'work'}}
    state['drafts'][identities[0].user_id] = previous.copy()
    report = run_burst(plan, identities, host)
    assert not report['burst_started']
    assert state['drafts'][identities[0].user_id] == previous
    assert not any(method == 'PUT' for method, _ in state['calls'])


def test_cached_private_responses_abort_before_any_draft_writes(forecast_server):
    host, state = forecast_server
    plan, identities = prepare(state, 1)
    state['cache_status'] = 'HIT'
    report = run_burst(plan, identities, host)
    assert report['completed'] == 0
    assert not state['drafts']
    assert report['groups']['forecast/identity']['failures'] == 1


def test_authenticated_identity_must_match_unique_expected_user(forecast_server):
    host, state = forecast_server
    plan, identities = prepare(state, 1)
    state['identities'][identities[0].token] = str(uuid4())
    report = run_burst(plan, identities, host)
    assert report['completed'] == 0
    assert not state['drafts']


def test_private_credentials_are_target_bound_and_not_reused(tmp_path):
    path = tmp_path / 'identities.json'
    data = {'version': 1, 'target_origin': 'http://localhost:5173', 'auth': 'assertion',
            'identities': [{'user_id': str(uuid4()), 'token': 'secret'}]}
    path.write_text(json.dumps(data))
    path.chmod(0o600)
    identities = load_identities(path, data['target_origin'], 1)
    assert 'secret' not in repr(identities)
    with pytest.raises(ValueError):
        load_identities(path, 'https://caelumforge.org', 1)
    with pytest.raises(ValueError):
        load_identities(path, data['target_origin'], 30)
    path.chmod(0o644)
    with pytest.raises(ValueError):
        load_identities(path, data['target_origin'], 1)


def test_example_plan_is_explicit_and_bounded():
    plan = plan_document('settings/load_testing/forecast_submission.example.yaml')
    assert plan['participants'] == 30
    assert plan['check_idempotency']
    assert next(iter(plan['responses'].values()))['collection']['features']
