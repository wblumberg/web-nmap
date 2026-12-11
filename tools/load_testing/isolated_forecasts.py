"""Create, benchmark, and stop a disposable PostgreSQL/forecast API stack.

Requires the backend environment and PostgreSQL server binaries. PostgreSQL
listens only on a private Unix socket; the API binds only to loopback. Production
API startup, weather watchers, and operational migrations are never invoked.
"""
from contextlib import closing
import argparse
import asyncio
from datetime import datetime, timezone
import json
import math
import os
from pathlib import Path
import shlex
import socket
import subprocess
import sys
import tempfile
import time
from uuid import uuid4


def synthetic_responses(snapshot, vertices):
    """Three nested probability contours per task; not a meteorological forecast."""
    products = {p['id']: p for p in snapshot['definition']['products']}
    responses = {}
    for task in snapshot['tasks']:
        levels = products[task['productId']]['forecast']['probabilityLevels'][:3]
        features = []
        for index, level in enumerate(levels):
            radius = 6 - index * 2
            ring = [[round(-97 + radius * math.cos(2 * math.pi * n / vertices), 6),
                     round(37 + radius * math.sin(2 * math.pi * n / vertices), 6)] for n in range(vertices)]
            ring.append(ring[0])
            features.append({'type': 'Feature', 'properties': {'kind': 'contour', 'value': level * 100, 'units': '%'},
                             'geometry': {'type': 'Polygon', 'coordinates': [ring]}})
        responses[task['id']] = {'status': 'complete', 'notes': 'Synthetic load benchmark',
                                'collection': {'type': 'FeatureCollection', 'features': features}}
    return responses


async def seed(config):
    # The parent exports a private socket DSN and disables dotenv before this
    # module imports any database code. No operational connection is inherited.
    from cryptography.hazmat.primitives.asymmetric import rsa
    import jwt
    from backend.data_access.postgres import accounts as users, forecasts as storage, engine
    from backend.api.services.forecast_packages import prepare_definition, publish
    root = Path(config['root'])
    private = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(private.public_key()))
    public.update(kid='isolated-load-test', alg='RS256', use='sig')
    issuer, audience = 'https://isolated-load-test.cloudflareaccess.com', 'b' * 64
    identities = []
    owner = None
    try:
        for number in range(config['participants']):
            email, subject = f'participant-{number + 1}@example.invalid', str(uuid4())
            user = await users.resolve_user({'issuer': issuer, 'email': email, 'subject': subject})
            owner = owner or user
            now = int(time.time())
            token = jwt.encode({'iss': issuer, 'aud': audience, 'sub': subject, 'email': email,
                'type': 'app', 'iat': now, 'exp': now + 3600}, private, algorithm='RS256',
                headers={'kid': public['kid']})
            identities.append({'user_id': str(user['id']), 'token': token})
        document = json.loads((Path(config['repository']) / 'docs/examples/forecast-spc-day1.json').read_text())
        definition = document['definition']
        definition.update(id='isolated-submission-load', title='Synthetic forecast load benchmark')
        region = definition['regions'][0]
        region.pop('boundary', None)
        region['geometry'] = {'type': 'Polygon', 'coordinates': [[[-125, 24], [-66, 24], [-66, 50], [-125, 50], [-125, 24]]]}
        prepared, _ = prepare_definition(document)
        record = await storage.add_definition(owner['id'], prepared)
        for number in range(1, config.get('rounds', 1) + 1):
            snapshot = await publish(record, owner['id'], {'referenceTime': datetime.now(timezone.utc).isoformat(),
                'title': f'Synthetic submission benchmark round {number}', 'lateSubmissionPolicy': 'record'})
            plan = {'version': 1, 'assignment_id': snapshot['id'], 'participants': config['participants'],
                'timeout_seconds': 30, 'check_idempotency': True,
                'responses': synthetic_responses(snapshot, config['vertices'])}
            (root / f'plan-{number:03}.json').write_text(json.dumps(plan))
            if number == 1:
                (root / 'plan.json').write_text(json.dumps(plan))
        descriptor = os.open(root / 'identities.json', os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        with os.fdopen(descriptor, 'w') as file:
            json.dump({'version': 1, 'target_origin': config['host'], 'auth': 'assertion', 'identities': identities}, file)
    finally:
        if engine._engine is not None:
            await engine._engine.dispose()
            engine._engine = None
    return issuer, audience, public


def serve(config_path):
    config = json.loads(Path(config_path).read_text())
    if not os.environ.get('TIMESCALE_CONN', '').startswith('postgresql+asyncpg://webnmap_load@/webnmap_load_test?host='):
        raise ValueError('The isolated server requires its dedicated private socket database')
    if Path(os.environ['TIMESCALE_CONN'].split('?host=', 1)[1]).resolve() != (Path(config['root']) / 'socket').resolve():
        raise ValueError('Database socket does not belong to this isolated run')
    issuer, audience, public = asyncio.run(seed(config))
    from fastapi import FastAPI
    import uvicorn
    from backend.api.access_identity import AccessSettings, AccessVerifier, AccountPrivacyMiddleware
    from backend.api.routers import accounts, forecasts
    async def local_keys():
        return {'keys': [public]}
    verifier = AccessVerifier(AccessSettings('cloudflare', issuer, audience), local_keys)
    # Only this subprocess uses a local key source. Human JWT signatures and
    # claims plus the real account lookup remain verified by the owning code.
    accounts.get_access_verifier = lambda: verifier
    app = FastAPI()
    app.add_middleware(AccountPrivacyMiddleware)
    app.include_router(forecasts.router, prefix='/api/v1/forecasts')
    if config.get('weather_snapshot'):
        from tools.load_testing.weather_snapshot import install_snapshot
        install_snapshot(app, config['weather_snapshot'])
    counters = {'weather_requests': 0, 'forecast_requests': 0}
    @app.middleware('http')
    async def count_requests(request, call_next):
        if request.url.path.startswith('/api/v1/zarr/'):
            counters['weather_requests'] += 1
        elif request.url.path.startswith('/api/v1/forecasts/'):
            counters['forecast_requests'] += 1
        response = await call_next(request)
        response.headers['X-WebNMAP-Benchmark-PID'] = str(os.getpid())
        return response
    @app.get('/api/v1/benchmark/status')
    def benchmark_status():
        return {'process_id': os.getpid(), **counters}
    @app.get('/api/v1/health')
    def health():
        return {'status': 'ok', 'isolatedRunId': config['run_id']}
    uvicorn.run(app, host='127.0.0.1', port=config['port'], access_log=False, log_level='warning')


def run(args):
    from tools.load_testing.forecast_burst import load_identities, plan_document, run_burst
    from tools.load_testing.reporting import write_report
    import requests
    if args.report.exists():
        raise ValueError('Report already exists; choose a new path')
    combined = args.weather_workload is not None
    if combined:
        from tools.load_testing.client import confirmed_target
        from tools.load_testing.combined_run import validate_schedule
        from tools.load_testing.workload import load_workload
        args.weather_origin = confirmed_target(args.weather_origin, args.confirm_weather_origin, 'none')
        validate_schedule(args.load_profile, args.burst_at)
        load_workload(args.weather_workload)
        if args.load_python is None or not args.load_python.is_file():
            raise ValueError('Provide the Python executable from the Locust environment')
    binaries = Path(args.postgres_bin)
    for name in ('initdb', 'pg_ctl', 'psql'):
        if not (binaries / name).is_file():
            raise ValueError(f'Missing PostgreSQL server binary: {name}')
    root = Path(tempfile.mkdtemp(prefix='webnmap-forecast-load-'))
    (root / 'socket').mkdir(mode=0o700)
    with closing(socket.socket()) as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    host = f'http://127.0.0.1:{port}'
    environment = dict(os.environ, PYTHON_DOTENV_DISABLED='1', PGHOST=str(root / 'socket'), PGPORT='5432',
        PGUSER='webnmap_load', PGDATABASE='postgres', WEBNMAP_STATE_ROOT=str(root / 'state'),
        WEBNMAP_DATA_ROOT=str(root / 'data'),
        TIMESCALE_CONN=f'postgresql+asyncpg://webnmap_load@/webnmap_load_test?host={root / "socket"}')
    # Ignore connection defaults inherited from an operator shell.
    for key in ('PGSERVICE', 'PGSERVICEFILE', 'PGPASSWORD', 'PGOPTIONS', 'PGHOSTADDR'):
        environment.pop(key, None)
    config = {'root': str(root), 'repository': str(Path(__file__).resolve().parents[2]),
        'host': host, 'port': port, 'participants': args.participants, 'vertices': args.vertices,
        'run_id': str(uuid4()), 'rounds': len(args.burst_at) if combined else 1}
    if combined:
        from tools.load_testing.weather_snapshot import capture_snapshot
        capture_snapshot(args.weather_workload, args.weather_origin, root / 'weather')
        config['weather_snapshot'] = str(root / 'weather')
    (root / 'config.json').write_text(json.dumps(config))
    started = False
    api = None
    def command(arguments):
        subprocess.run([str(x) for x in arguments], env=environment, check=True,
                       stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=40)
    try:
        command([binaries / 'initdb', '-D', root / 'pgdata', '-A', 'trust', '-U', 'webnmap_load', '--locale=C', '-E', 'UTF8'])
        options = shlex.join(['-c', 'listen_addresses=', '-c', f'unix_socket_directories={root / "socket"}'])
        # An interrupted pg_ctl start may already have launched PostgreSQL.
        # Include that case in cleanup even if the command itself fails.
        started = True
        command([binaries / 'pg_ctl', '-D', root / 'pgdata', '-l', root / 'postgres.log', '-o', options, '-w', 'start'])
        command([binaries / 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-c', 'CREATE DATABASE webnmap_load_test'])
        environment['PGDATABASE'] = 'webnmap_load_test'
        migrations = Path(config['repository']) / 'backend/data_access/postgres/migrations'
        for filename in ('014_application_accounts.sql', '015_forecast_collection.sql',
                         '016_forecast_draft_limits.sql', '017_forecast_packages.sql'):
            command([binaries / 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-f', migrations / filename])
        with (root / 'api.log').open('w') as log:
            api = subprocess.Popen([sys.executable, '-m', 'tools.load_testing.isolated_forecasts',
                '--serve', str(root / 'config.json')], env=environment, stdout=log, stderr=log)
            deadline = time.monotonic() + 30
            while True:
                if api.poll() is not None:
                    raise RuntimeError(f'Isolated API failed; inspect {root / "api.log"}')
                try:
                    response = requests.get(host + '/api/v1/health', timeout=1)
                    if response.json().get('isolatedRunId') == config['run_id']:
                        break
                except (requests.RequestException, ValueError):
                    pass
                if time.monotonic() >= deadline:
                    raise RuntimeError('Isolated API did not become ready')
                time.sleep(.1)
            print(f'Disposable forecast API ready: {host}; private database: {root / "pgdata"}', flush=True)
            plan = plan_document(root / 'plan.json')
            identities = load_identities(root / 'identities.json', host, args.participants)
            if combined:
                from tools.load_testing.combined_run import run_combined
                report = run_combined(args, config, root, api, environment)
            else:
                report = run_burst(plan, identities, host, checkpoint=lambda progress: write_report(args.report, progress))
            sql = '''SELECT json_build_object('drafts',(SELECT count(*) FROM forecast_drafts),
                'submissions',count(*),'distinct_users',count(DISTINCT user_id),
                'distinct_submission_keys',count(DISTINCT request_key),
                'distinct_assignments',count(DISTINCT assignment_id)) FROM forecast_submissions'''
            counts = subprocess.run([str(binaries / 'psql'), '-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', sql],
                env=environment, check=True, capture_output=True, text=True, timeout=10)
            report.update(isolated_database_counts=json.loads(counts.stdout), temporary_root=str(root),
                synthetic_geometry={'tasks': len(plan['responses']), 'contours_per_task': 3,
                    'vertices_per_contour': args.vertices + 1,
                    'responses_json_bytes': len(json.dumps(plan['responses']).encode())},
                limitations=(['Captured weather served through the canonical forecast Zarr route in the same API process; snapshot source resolution replaces live inventories.'] if combined else
                    ['Forecast router only; no simultaneous weather reads or CDN.']) + [
                    'Local generated human JWTs with real signature/claim validation, not Cloudflare login/network.',
                    'Local HTTP only; excludes browser rendering, Cloudflare, and operational watchers.',
                    'Synthetic nested polygons and a rectangular region; not a full capacity guarantee.'])
            write_report(args.report, report)
            expected = args.participants * config['rounds']
            print(f'{report["completed"]}/{expected} receipts verified; database counts: {report["isolated_database_counts"]}', flush=True)
            return int(report['completed'] != expected or
                       report['isolated_database_counts']['submissions'] != expected or
                       combined and any(group['failures'] for group in report['weather']['groups'].values()))
    finally:
        if api is not None:
            api.terminate()
            try:
                api.wait(timeout=10)
            except subprocess.TimeoutExpired:
                api.kill()
                api.wait(timeout=5)
        if started and (root / 'pgdata/postmaster.pid').exists():
            command([binaries / 'pg_ctl', '-D', root / 'pgdata', '-m', 'fast', '-w', 'stop'])
        print(f'Disposable services stopped; private run files retained at {root}', flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--serve', type=Path, help=argparse.SUPPRESS)
    parser.add_argument('--participants', type=int, default=30)
    parser.add_argument('--vertices', type=int, default=128)
    parser.add_argument('--postgres-bin', default='/usr/pgsql-17/bin')
    parser.add_argument('--report', type=Path)
    parser.add_argument('--weather-workload', type=Path, help='Enable combined weather/submission soak')
    parser.add_argument('--weather-origin', help='Read-only source for the frozen weather snapshot')
    parser.add_argument('--confirm-weather-origin')
    parser.add_argument('--load-python', type=Path, help='Python executable from the separate Locust environment')
    parser.add_argument('--load-profile', type=Path, default=Path('settings/load_testing/30_users_soak.yaml'))
    parser.add_argument('--burst-at', type=float, nargs='+', default=[60, 150, 240])
    args = parser.parse_args()
    if args.serve:
        serve(args.serve)
        return 0
    if not 1 <= args.participants <= 30 or not 8 <= args.vertices <= 2048 or args.report is None:
        parser.error('Provide --report, 1–30 participants, and 8–2048 vertices per contour')
    return run(args)


if __name__ == '__main__':
    raise SystemExit(main())
