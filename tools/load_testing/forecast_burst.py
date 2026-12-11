"""One bounded forecast submission burst using distinct authenticated users.

Writes only to a separately confirmed target/package. Never loads API settings,
creates accounts, changes auth, or deletes drafts/submissions.
"""
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime, timezone
import argparse
import ipaddress
import hashlib
import json
import math
from pathlib import Path
import threading
import time
from urllib.parse import urlsplit
from uuid import UUID, uuid4

from backend.configuration_io import load_document
from .client import confirmed_target
from .reporting import DeliverySummary, write_report
from .workload import Request, validate_response


@dataclass(frozen=True)
class Identity:
    user_id: str
    token: str = field(repr=False)
    auth: str = 'assertion'

    def headers(self):
        return {'Cookie': f'CF_Authorization={self.token}'} if self.auth == 'cookie' else {
            'Cf-Access-Jwt-Assertion': self.token}


def plan_document(path):
    plan = load_document(path)
    keys = {'version', 'assignment_id', 'participants', 'responses', 'timeout_seconds', 'check_idempotency'}
    if not isinstance(plan, dict) or set(plan) != keys or type(plan['version']) is not int or plan['version'] != 1:
        raise ValueError('Expected a version 1 forecast plan with all documented fields')
    UUID(plan['assignment_id'])
    if type(plan['participants']) is not int or not 1 <= plan['participants'] <= 30:
        raise ValueError('Forecast bursts support 1–30 distinct participants')
    if not isinstance(plan['responses'], dict) or not plan['responses']:
        raise ValueError('Provide explicit task responses; no automatic empty/no-event forecasts')
    for key, value in plan['responses'].items():
        UUID(key)
        if not isinstance(value, dict) or value.get('status') not in ('complete', 'none'):
            raise ValueError('Each response needs a complete or none status')
    if len(json.dumps(plan['responses'], ensure_ascii=False).encode()) >= 5 * 1024 * 1024 - 4096:
        raise ValueError('Responses exceed the draft payload budget')
    if type(plan['check_idempotency']) is not bool:
        raise ValueError('check_idempotency must be true or false')
    timeout = plan['timeout_seconds']
    if type(timeout) not in (int, float) or not math.isfinite(timeout) or not 0 < timeout <= 300:
        raise ValueError('Timeout must be positive and at most 300 seconds')
    return plan


def load_identities(path, host, participants):
    path = Path(path)
    if path.stat().st_mode & 0o077:
        raise ValueError('Identity inventory must have owner-only permissions (chmod 600)')
    data = load_document(path)
    if (not isinstance(data, dict) or set(data) != {'version', 'target_origin', 'auth', 'identities'}
            or type(data['version']) is not int or data['version'] != 1):
        raise ValueError('Invalid private identity inventory')
    confirmed_target(host, data['target_origin'], 'none')
    hostname = urlsplit(host).hostname
    try:
        loopback = ipaddress.ip_address(hostname).is_loopback
    except ValueError:
        loopback = hostname == 'localhost'
    if urlsplit(host).scheme != 'https' and not loopback:
        raise ValueError('Human credentials require HTTPS except on loopback')
    if data['auth'] not in ('cookie', 'assertion') or not isinstance(data['identities'], list):
        raise ValueError('Identity auth must be cookie or assertion')
    identities = []
    for record in data['identities']:
        if not isinstance(record, dict) or set(record) != {'user_id', 'token'}:
            raise ValueError('Each identity needs user_id and token')
        user_id = str(UUID(record['user_id']))
        token = record['token']
        if not isinstance(token, str) or not 1 <= len(token) <= 16384 or any(c.isspace() or c == ';' for c in token):
            raise ValueError('Invalid identity token')
        identities.append(Identity(user_id, token, data['auth']))
    if len(identities) != participants or len({x.user_id for x in identities}) != participants or len({x.token for x in identities}) != participants:
        raise ValueError('Provide exactly one distinct authenticated identity per participant')
    return identities


class ForecastFailure(Exception):
    """An operation failed; never attach server response bodies or credentials."""


class BurstRecorder:
    def __init__(self):
        self.delivery = DeliverySummary()
        self.latencies = {}
        self.lock = threading.Lock()

    def record(self, name, response, body, elapsed, error):
        with self.lock:
            self.delivery.record(name, response.status_code if response is not None else 0,
                response.headers if response is not None else {}, len(body), bool(error))
            self.latencies.setdefault(name, []).append(elapsed)

    def document(self):
        def percentile(values, fraction):
            return round(sorted(values)[max(0, math.ceil(len(values) * fraction) - 1)], 3)
        return {name: {'samples': len(values), 'p50_ms': percentile(values, .5),
            'p95_ms': percentile(values, .95), 'p99_ms': percentile(values, .99)}
            for name, values in self.latencies.items()}


class ForecastClient:
    def __init__(self, host, identity, timeout, recorder, session):
        self.host, self.identity, self.timeout = host, identity, timeout
        self.recorder, self.session = recorder, session

    def request(self, method, path, name, *, payload=None, status=200, keys=()):
        import requests
        started = time.perf_counter()
        response, body, error = None, b'', None
        try:
            response = self.session.request(method, self.host + '/api/v1/forecasts' + path,
                headers={**self.identity.headers(), 'Cache-Control': 'no-store'},
                json=payload, timeout=self.timeout, allow_redirects=False)
            body = response.content
            if response.status_code != status:
                raise ForecastFailure(f'{name}: expected HTTP {status}; received {response.status_code}')
            validation = validate_response(Request(name, path, 'json', tuple(keys), (), 1, None, False),
                                           200, response.headers, body)
            if validation:
                raise ForecastFailure(f'{name}: {validation}')
            cc = response.headers.get('Cache-Control', '').lower()
            if ('no-store' not in cc or 'private' not in cc or
                    response.headers.get('CF-Cache-Status', '').upper() in ('HIT', 'STALE', 'UPDATING', 'REVALIDATED')):
                raise ForecastFailure(f'{name}: personal forecast response was not private and uncached')
            return response.json()
        except requests.RequestException:
            error = f'{name}: connection failed or download incomplete'
            raise ForecastFailure(error) from None
        except ForecastFailure as exc:
            error = str(exc)
            raise
        finally:
            self.recorder.record(name, response, body, (time.perf_counter() - started) * 1000, error)


def run_burst(plan, identities, host, session_factory=None, checkpoint=None):
    import requests
    session_factory = requests.Session if session_factory is None else session_factory
    count = plan['participants']
    started_at = datetime.now(timezone.utc).isoformat()
    if len(identities) != count or len({i.user_id for i in identities}) != count:
        raise ValueError('Distinct participant identities are required')
    recorder = BurstRecorder()
    clients = [ForecastClient(host, identity, plan['timeout_seconds'], recorder, session_factory()) for identity in identities]
    root = '/assignments/' + plan['assignment_id']
    results = [{'participant': n + 1, 'submission_key': str(uuid4()), 'prepared': False,
                'submitted': False, 'verified': False} for n in range(count)]
    starts = []
    starts_lock = threading.Lock()

    def prepare(index):
        client, result = clients[index], results[index]
        try:
            capability = client.request('GET', '/capabilities', 'forecast/identity', keys=['userId'])
            if capability['userId'] != client.identity.user_id:
                raise ForecastFailure('Authenticated user differs from the assigned participant')
            assignment = client.request('GET', root, 'forecast/assignment', keys=['id', 'tasks'])
            tasks = assignment['tasks']
            if (assignment['id'] != plan['assignment_id'] or not isinstance(tasks, list)
                    or not all(isinstance(t, dict) and isinstance(t.get('id'), str) for t in tasks)):
                raise ForecastFailure('Unexpected assignment identity or task contract')
            required = {t['id'] for t in tasks if t.get('required', True)}
            if not required <= set(plan['responses']) <= {t['id'] for t in tasks}:
                raise ForecastFailure('Plan responses do not match the selected assignment tasks')
            draft = client.request('GET', root + '/draft', 'forecast/read-draft', keys=['revision', 'responses'])
            if draft['revision'] != 0 or draft['responses']:
                raise ForecastFailure('Refusing to overwrite an existing participant draft; use a fresh isolated assignment')
            saved = client.request('PUT', root + '/draft', 'forecast/save-draft',
                payload={'expectedRevision': 0, 'responses': plan['responses']}, keys=['revision', 'validation'])
            revision = saved['revision']
            if type(revision) is not int or revision <= 0:
                raise ForecastFailure('Draft did not return a valid saved revision')
            checked = client.request('POST', root + '/validate', 'forecast/validate',
                payload={'expectedRevision': revision}, keys=['revision', 'validation'])
            if (checked['revision'] != revision or not isinstance(checked['validation'], dict)
                    or not checked['validation'].get('valid') or not checked['validation'].get('complete')):
                raise ForecastFailure('Saved forecast is incomplete or invalid')
            result.update(prepared=True, draft_revision=revision)
        except (ForecastFailure, KeyError, TypeError, ValueError) as exc:
            result['error'] = str(exc) if isinstance(exc, ForecastFailure) else 'Unexpected forecast response contract'

    barrier = threading.Barrier(count)

    def submit(index):
        client, result = clients[index], results[index]
        try:
            barrier.wait(timeout=15)
            with starts_lock:
                starts.append(time.perf_counter())
            payload = {'expectedRevision': result['draft_revision'], 'submissionKey': result['submission_key']}
            receipt = client.request('POST', root + '/submissions', 'forecast/submit',
                payload=payload, status=201, keys=['id', 'assignment_id', 'revision', 'sha256'])
            if receipt['assignment_id'] != plan['assignment_id']:
                raise ForecastFailure('Submission receipt belongs to a different assignment')
            result.update(submitted=True, submission_id=receipt['id'])
            if plan['check_idempotency']:
                repeated = client.request('POST', root + '/submissions', 'forecast/idempotent-retry',
                    payload=payload, status=201, keys=['id', 'sha256'])
                if repeated['id'] != receipt['id'] or repeated['sha256'] != receipt['sha256']:
                    raise ForecastFailure('Reusing the same submission key created a different receipt')
            downloaded = client.request('GET', '/submissions/' + str(UUID(receipt['id'])),
                'forecast/verify-receipt', keys=['id', 'sha256', 'payload'])
            if (downloaded['id'] != receipt['id'] or downloaded['sha256'] != receipt['sha256'] or
                    downloaded['payload']['submittedBy']['id'] != client.identity.user_id):
                raise ForecastFailure('Receipt identity, checksum, or ownership verification failed')
            digest = hashlib.sha256(json.dumps(downloaded['payload'], sort_keys=True,
                separators=(',', ':'), allow_nan=False).encode()).hexdigest()
            if digest != receipt['sha256']:
                raise ForecastFailure('Downloaded payload does not match its server checksum')
            result['verified'] = True
        except (ForecastFailure, KeyError, TypeError, ValueError, threading.BrokenBarrierError) as exc:
            result['error'] = str(exc) if isinstance(exc, ForecastFailure) else 'Unexpected forecast response contract or burst barrier failure'

    try:
        def save_progress(phase):
            if checkpoint:
                checkpoint({'version': 1, 'phase': phase, 'target_origin': host,
                    'assignment_id': plan['assignment_id'], 'participants': count, 'results': results})
        # Confirm report storage before any HTTP requests, and persist every
        # submission key before writes. A crash must not force blind new keys.
        save_progress('preparing')
        with ThreadPoolExecutor(max_workers=count) as executor:
            list(executor.map(prepare, range(count)))
            if all(r['prepared'] for r in results):
                save_progress('ready-to-submit')
                list(executor.map(submit, range(count)))
    finally:
        for client in clients:
            client.session.close()
    return recorder.delivery.document(target_origin=host, assignment_id=plan['assignment_id'],
        started_at=started_at, participants=count,
        burst_started=bool(starts), submit_start_skew_ms=round((max(starts) - min(starts)) * 1000, 3) if starts else None,
        completed=sum(r['verified'] for r in results), results=results,
        latency=recorder.document(), note='Prepared drafts and immutable submissions remain on the selected target. '
            'No automatic retries or cleanup; explicit idempotency probes reuse the original submission keys.')


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest='command', required=True)
    validate = sub.add_parser('validate')
    validate.add_argument('plan', type=Path)
    run = sub.add_parser('run')
    run.add_argument('plan', type=Path)
    run.add_argument('--identities', required=True, type=Path)
    run.add_argument('--host', required=True)
    run.add_argument('--confirm-write-target', required=True)
    run.add_argument('--output', required=True, type=Path)
    args = parser.parse_args(argv)
    try:
        plan = plan_document(args.plan)
        if args.command == 'validate':
            print(f'Valid forecast plan: {plan["participants"]} participants, {len(plan["responses"])} tasks; no requests sent')
            return 0
        host = confirmed_target(args.host, args.confirm_write_target, 'none')
        identities = load_identities(args.identities, host, plan['participants'])
        if args.output.exists():
            raise ValueError('Output already exists; choose a new burst report path')
        report = run_burst(plan, identities, host, checkpoint=lambda progress: write_report(args.output, progress))
        write_report(args.output, report)
        print(f'Forecast burst: {report["completed"]}/{plan["participants"]} receipts verified; report: {args.output}')
        return int(report['completed'] != plan['participants'])
    except (ValueError, KeyError, TypeError, OSError):
        # Do not echo parser/JSON errors from a private token inventory.
        parser.exit(2, 'Invalid plan, target, identity inventory, or output path; check the documented schema and permissions\n')


if __name__ == '__main__':
    raise SystemExit(main())
