"""Discover and run data pipelines without importing their scientific dependencies."""
from __future__ import annotations

import argparse
from collections import deque
from datetime import datetime, timedelta, timezone
import json
import logging
import os
from pathlib import Path
import shlex
import re
import signal
import subprocess
import sys
import tempfile
import threading
import time
import uuid

from backend.paths import PROJECT_ROOT, INGEST_JOBS_ROOT, PYTHON_RUNTIMES_FILE
from .common.progress import Stage, add_progress_arguments, configure_logging
from .common import telemetry
from .common import run_history

LOG = logging.getLogger(__name__)


def catalog():
    from backend.configuration_io import load_document
    return {job['id']:job for job in load_document(INGEST_JOBS_ROOT/'job_registry.yaml')['jobs']}


def environment():
    env=dict(os.environ)
    try:
        from dotenv import dotenv_values
    except ImportError:
        if (PROJECT_ROOT/'.env').exists():
            raise RuntimeError('Run conda env update -f environments/python/backend.yaml or select WEBNMAP_BACKEND_PYTHON to load .env')
    else:
        # Exported values take precedence; expand .env references using dotenv.
        env={**{k:v for k,v in dotenv_values(PROJECT_ROOT/'.env').items() if v is not None},**env}
    return env


def interpreter(runtime, env):
    from backend.configuration_io import load_document
    spec=load_document(PYTHON_RUNTIMES_FILE)[runtime]
    for variable in (spec['variable'], *spec.get('aliases', [])):
        if env.get(variable):
            return env[variable]
    if runtime == 'backend' and env.get('CONDA_PREFIX'):
        active = Path(env['CONDA_PREFIX']) / 'bin/python'
        if active.is_file() and os.access(active, os.X_OK):
            return str(active)
    for candidate in spec['candidates']:
        path=Path(candidate)
        if not path.is_absolute():path=PROJECT_ROOT/path
        if path.is_file() and os.access(path,os.X_OK):return str(path)
    raise RuntimeError(f'Set {spec["variable"]}; create its Conda environment with conda env create -f {spec["environment"]}')


def build_command(job, args, native, env):
    command=[interpreter(job['runtime'],env),'-m',job['module'],*job['arguments']]
    if args.preview:
        if not job.get('preview'):raise ValueError(f'{job["id"]} has no preview mode')
        command.append('--preview')
    if args.dry_run:
        if not job.get('dry_run'):raise ValueError(f'{job["id"]} does not support --dry-run; use --plan to inspect the command')
    forwarded=native[1:] if native[:1]==['--'] else native
    return command+forwarded+(['--dry-run'] if args.dry_run else [])


def record(job_id, data, env):
    directory=Path(env.get('WEBNMAP_STATE_ROOT','/data/store/state'))/'pipelines'
    directory.mkdir(parents=True,exist_ok=True)
    # Never persist environment values or command arguments containing credentials.
    with tempfile.NamedTemporaryFile('w',dir=directory,delete=False) as stream:
        json.dump(data,stream,indent=2)
        temporary=stream.name
    os.replace(temporary,directory/(job_id+'.json'))


class StderrCapture:
    """Tee stderr immediately, retaining only a bounded diagnostic tail."""
    def __init__(self, stream):
        self.stream = stream
        self.tail = b''
        self.errors = deque(maxlen=8)
        self.pending = b''
        self.thread = threading.Thread(target=self._copy, daemon=True, name='ingest-stderr')
        self.thread.start()

    def _copy(self):
        try:
            while True:
                chunk = self.stream.read1(8192)
                if not chunk:
                    break
                self.tail = (self.tail + chunk)[-32768:]
                lines = (self.pending + chunk).split(b'\n')
                self.pending = lines.pop()[-8192:]
                for line in lines:
                    if re.search(rb'\b(?:\w*(?:Error|Exception)|ERROR|CRITICAL|FATAL)\b|\bfailed\b|: error:', line):
                        self.errors.append(line[-2048:])
                try:
                    if hasattr(sys.stderr, 'buffer'):
                        sys.stderr.buffer.write(chunk)
                    else:
                        sys.stderr.write(chunk.decode('utf-8', errors='replace'))
                    sys.stderr.flush()
                except (OSError, ValueError):
                    pass  # A closed log destination must not stop draining.
        finally:
            self.stream.close()

    def finish(self):
        # Descendants may retain the pipe after the direct child exits.
        self.thread.join(timeout=2)
        captured = self.tail + b'\n' + b'\n'.join(self.errors)
        return captured.decode('utf-8', errors='replace')


def _run_job(job, args, native, env):
    command=build_command(job,args,native,env)
    if args.plan:
        print(shlex.join(command));return 0
    # Keep command planning/native argument forwarding intact; the tiny worker
    # only collects resource usage around execution of the selected module.
    if command[1:2] == ['-m']:
        command = command[:2] + ['backend.ingest_pipelines.worker'] + command[2:]
    configure_logging(args)
    env = {**env, 'PYTHONUNBUFFERED': '1',
           'WEBNMAP_PROGRESS_INTERVAL': os.environ['WEBNMAP_PROGRESS_INTERVAL'],
           'WEBNMAP_INGEST_LOG_LEVEL': os.environ['WEBNMAP_INGEST_LOG_LEVEL']}
    started = time.monotonic()
    stamp=lambda:datetime.now(timezone.utc).isoformat()
    state={'pipeline':job['id'],'state':'starting','pid':os.getpid(),'started_at':stamp(),'runtime':job['runtime'],'mode':'dry-run' if args.dry_run or '--dry-run' in native else 'inspect' if any(flag in native for flag in ('--help', '-h', '--list-products')) else 'preview' if args.preview else 'run', 'run_id':uuid.uuid4().hex}
    if env.get('WEBNMAP_INGEST_WORKERS'):
        state.update(workers=int(env['WEBNMAP_INGEST_WORKERS']), native_threads=int(env.get('WEBNMAP_NATIVE_THREADS', '1')))
    state.update(heavy_job_slots=int(env.get('WEBNMAP_INGEST_SLOTS', '0')))
    queued_at = telemetry.read(run_history.directory(env) / (job['id'] + '.json')).get('queued_at')
    if queued_at:
        state.update(queued_at=queued_at, queue_seconds=max(0, (datetime.fromisoformat(state['started_at']) - datetime.fromisoformat(queued_at)).total_seconds()))
    record(job['id'],state,env)
    metrics_path = Path(env.get('WEBNMAP_STATE_ROOT', '/data/store/state')) / 'pipelines' / (job['id'] + '.metrics.json')
    env.pop('WEBNMAP_INGEST_METRICS', None)
    try:
        telemetry.atomic_json(metrics_path, {'run_id': state['run_id']})
    except OSError:
        LOG.warning('Could not initialize ingest byte metrics; continuing without byte accounting')
        metrics_path = None
    else:
        env['WEBNMAP_INGEST_METRICS'] = str(metrics_path.resolve())
    try:
        LOG.info('START pipeline=%s mode=%s runtime=%s', job['id'], state['mode'], job['runtime'])
        lease_fds = tuple(int(env[key]) for key in ('WEBNMAP_RESOURCE_LEASE_FD', 'WEBNMAP_PIPELINE_LEASE_FD') if key in env)
        process=subprocess.Popen(command,cwd=PROJECT_ROOT,env=env,start_new_session=True,
                                 pass_fds=lease_fds, stderr=subprocess.PIPE)
    except OSError as exc:
        state.update(state='failed',finished_at=stamp(),elapsed_seconds=round(time.monotonic()-started,3),
                     failure_reason=telemetry.redact(f'{type(exc).__name__}: {exc}', env))
        record(job['id'],state,env)
        LOG.exception('FAILED pipeline=%s elapsed=%.1fs (could not start)', job['id'], time.monotonic()-started)
        raise
    state.update(state='running',pid=process.pid)
    state.update(run_history.process_identity(process.pid))
    record(job['id'],state,env)
    overlap = run_history.Overlap(job['id'], env)
    overlap.start()
    stderr = StderrCapture(process.stderr)
    previous={}
    for sig in (signal.SIGINT,signal.SIGTERM):
        previous[sig]=signal.signal(sig,lambda received,frame:os.killpg(process.pid,received) if process.poll() is None else None)
    try:
        with Stage(LOG, f'pipeline={job["id"]}') as progress:
            code=process.wait()
            if code:
                pending = code == 75 and metrics_path is not None and telemetry.read(metrics_path).get('outcome') == 'waiting'
                progress.outcome = 'PENDING' if pending else 'INTERRUPTED' if code < 0 else 'FAILED'
            progress.detail = f'exit_code={code}'
    finally:
        for sig,handler in previous.items():signal.signal(sig,handler)
        state.update(overlap.finish())
    state.update(state='completed' if code==0 else 'interrupted' if code<0 else 'failed',exit_code=code,finished_at=stamp(),
                 elapsed_seconds=round(time.monotonic()-started,3))
    tail = stderr.finish()
    if metrics_path is not None:
        state.update(telemetry.metrics(metrics_path))
    if state.get('outcome') == 'waiting' and code == 75:
        state['state'] = 'waiting'
    elif code:
        state['failure_reason'] = telemetry.failure_reason(tail, code, env)
    state['has_new_data'] = telemetry.productive(state)
    if state['has_new_data']:
        state['ingest_seconds'] = state.get('work_seconds') or state['elapsed_seconds']
    if state.get('cpu_seconds') is not None:
        state['average_cpu_cores'] = state['cpu_seconds'] / max(.001, state['elapsed_seconds'])
    record(job['id'],state,env)
    try:
        run_history.save(state, env)
    except OSError:
        LOG.warning('Could not save ingest history')
    return code if code>=0 else 128-code


def run_job(job, args, native):
    env = environment()
    if args.plan:
        return _run_job(job, args, native, env)
    from .runtime import pipeline_lock
    with pipeline_lock(job['id'], env) as pipeline_lease:
        env = {**env, 'WEBNMAP_PIPELINE_LEASE_FD': str(pipeline_lease.fileno())}
        from .resources import admission
        configure_logging(args)
        previous_state = telemetry.read(run_history.directory(env) / (job['id'] + '.json'))
        if telemetry.productive(previous_state):
            try:
                run_history.save(previous_state, env)
            except OSError:
                LOG.warning('Could not preserve previous productive ingest')
        record(job['id'], {'pipeline': job['id'], 'state': 'queued', 'pid': os.getpid(),
                          'queued_at': datetime.now(timezone.utc).isoformat()}, env)
        try:
            with admission(job, args, native, env) as allocated_env:
                code = _run_job(job, args, native, allocated_env)
        except BaseException as exc:
            path = Path(env.get('WEBNMAP_STATE_ROOT', '/data/store/state')) / 'pipelines' / (job['id'] + '.json')
            state = telemetry.read(path)
            state.update(pipeline=job['id'], state='interrupted' if isinstance(exc, KeyboardInterrupt) else 'failed',
                         finished_at=datetime.now(timezone.utc).isoformat())
            state.setdefault('failure_reason', telemetry.redact(f'{type(exc).__name__}: {exc}', env))
            record(job['id'], state, env)
            try:
                run_history.save(state, env)
            except OSError:
                LOG.warning('Could not save failed ingest history')
            raise
    if code == 0 and getattr(args, 'cleanup', False):
        from .retention import cleanup, print_report
        output_root = None
        for index, value in enumerate(native):
            if value == '--output-root' and index + 1 < len(native):
                output_root = native[index + 1]
            elif value.startswith('--output-root='):
                output_root = value.split('=', 1)[1]
        if output_root and not Path(output_root).is_absolute():
            output_root = str(PROJECT_ROOT / output_root)
        dry = args.dry_run or any(flag in native for flag in ('--dry-run','--help','-h','--list-products','--prepare-output'))
        report = cleanup(job['id'], env, apply=not dry,
            target=getattr(args, 'cleanup_target', 'all'), root=output_root, preview=args.preview)
        print_report(report)
        if any(target['errors'] for target in report['targets']):
            return 1
    return code


def statuses(jobs, env):
    directory=Path(env.get('WEBNMAP_STATE_ROOT','/data/store/state'))/'pipelines'
    result=[]
    forecast_root=Path(env.get('WEBNMAP_DYNAMICAL_ROOT',env.get('WEBNMAP_DYNAMICAL_PRODUCTS_ROOT','/data/store/grid/dynamical')))
    from .forecast_models import MODEL_FEEDS
    for job in jobs:
        file=directory/(job['id']+'.json')
        try:state=json.loads(file.read_text())
        except (OSError,ValueError):state={'pipeline':job['id'],'state':'not run through this CLI'}
        was_running = state.get('state') == 'running'
        if state.get('state') in ('starting', 'running', 'queued'):
            if not run_history.process_alive(state):
                state.update(state='interrupted', failure_reason='Process no longer exists or its PID was reused; completion was not recorded.')
        metrics_path = directory / (job['id'] + '.metrics.json')
        if was_running and state.get('run_id'):
            state.update(telemetry.metrics(metrics_path, live=state['state'] == 'running', run_id=state['run_id']))
        if state.get('state') == 'running' and state.get('started_at'):
            state['elapsed_seconds'] = max(0, (datetime.now(timezone.utc) - datetime.fromisoformat(state['started_at'])).total_seconds())
        state.update(run_history.recover_failure(job['id'], state, env))
        if state.get('state') in ('failed', 'interrupted') and not state.get('failure_reason'):
            state['failure_reason'] = 'No diagnostic was saved for this older run; its cause is unknown.'
        state['has_new_data'] = telemetry.productive(state)
        sample = run_history.last_data(job['id'], state, env)
        if sample:
            state['last_productive_run'] = sample
        if job['id'] in MODEL_FEEDS:
            published=[]
            for feed in MODEL_FEEDS[job['id']]:
                for manifest in forecast_root.joinpath('dynamical_'+feed).glob('*.zarr/webnmap.json'):
                    try:
                        value=json.loads(manifest.read_text())
                        published.append({'cycle':value['cycle'],'feed':feed,'maximum_lead':max(value['lead_hours'])})
                    except (OSError,ValueError,KeyError):continue
            state['published_cycles']=sorted(published,key=lambda p:p['cycle'],reverse=True)
        result.append(state)
    return result


def _size(value):
    if value is None:
        return '—'
    for unit in ('B', 'KiB', 'MiB', 'GiB', 'TiB'):
        if abs(value) < 1024 or unit == 'TiB':
            return f'{value:.1f} {unit}' if unit != 'B' else f'{value:.0f} B'
        value /= 1024


def _stamp(value):
    return datetime.fromisoformat(value).astimezone(timezone.utc).strftime('%Y-%m-%d %H:%M:%S') if value else '—'


def _duration(value):
    if value is None:
        return '—'
    return f'{value:.2f}s' if value < 60 else str(timedelta(seconds=round(value)))


def _ingest_duration(value):
    if not telemetry.productive(value):
        return None
    if value.get('work_seconds', 0) > 0:
        return value['work_seconds']
    if value.get('state') not in ('running', 'starting', 'queued'):
        return value.get('elapsed_seconds')


def _table(headers, rows):
    widths = [max(len(row[i]) for row in [headers, *rows]) for i in range(len(headers))]
    for row in [headers, *rows]:
        print('  '.join(cell.ljust(width) for cell, width in zip(row, widths)).rstrip())


def print_status(values, *, detail=False):
    headers = ('PIPELINE', 'LATEST STATE', 'LAST CHECK (UTC)', 'LAST NEW DATA (UTC)', 'INGEST', 'NEW', 'OUTPUT', 'DOWNLOAD', 'DL AVG', 'NOTE / FAILURE')
    rows = []
    for value in values:
        sample = value.get('last_productive_run', {})
        state = value.get('state', 'unknown')
        if value.get('mode', 'run') != 'run':
            state += '/' + value['mode']
        elif state == 'completed' and not value.get('has_new_data') and any(k in value for k in ('new_data_units', 'changed_rows', 'work_seconds')):
            state += '/no new data'
        reason = ' '.join((value.get('failure_reason') or value.get('waiting_reason') or '').split())
        units, changed = sample.get('new_data_units', 0), sample.get('changed_rows', 0)
        added = ', '.join([*([f'{units} files'] if units else []), *([f'{changed} rows'] if changed else [])]) or '—'
        rows.append((value['pipeline'], state, _stamp(value.get('started_at')), _stamp(sample.get('started_at')),
                     _duration(_ingest_duration(sample)), added, _size(sample.get('output_bytes')),
                     _size(sample.get('download_bytes')),
                     _size(sample['download_bytes_per_second']) + '/s' if 'download_bytes_per_second' in sample else '—',
                     '…' + reason[-77:] if len(reason) > 78 else reason or '—'))
    _table(headers, rows)
    print('\nINGEST and byte columns describe the last run that persisted new data. Empty polls do not replace it.')
    print('INGEST excludes watcher idle time; — = unavailable/unmeasured. Times are UTC.')
    if detail:
        for value in values:
            if value.get('finished_at'):
                print(f'Latest check finished: {value["finished_at"]}')
            if value.get('failure_reason'):
                print(f'Failure: {value["failure_reason"]}')
            if value.get('waiting_reason'):
                print(f'Waiting: {value["waiting_reason"]}')
            if value.get('diagnostic_source'):
                print(f'Diagnostic recovered from: {value["diagnostic_source"]}')
            sample = value.get('last_productive_run', {})
            if not sample:
                print('No productive ingest measurement is available yet.')
                continue
            print(f'Productive run: {sample.get("state", "unknown")}; mode={sample.get("mode", "run")}; input={_size(sample.get("input_bytes"))}')
            print(f'Productive run wall time: {_duration(sample.get("elapsed_seconds"))}; measured work: {_duration(sample.get("work_seconds"))}')
            print(f'Capacity queue: {_duration(sample.get("queue_seconds"))}')
            print(f'Workers: {sample.get("workers", "—")}; native threads: {sample.get("native_threads", "—")}; '
                  f'CPU seconds: {round(sample["cpu_seconds"], 2) if "cpu_seconds" in sample else "—"}; peak process RSS: {_size(sample.get("peak_rss_bytes"))}')
            print(f'Other CLI jobs (peak): {sample.get("peak_other_ingests", "—")}; other heavy jobs (peak): {sample.get("peak_other_heavy_ingests", "—")}; '
                  f'overlap: {", ".join(sample.get("overlapping_pipelines", [])) or "—"}')
            if sample.get('work_samples'):
                print('Recent productive operations (a file, finite batch or model cycle; idle checks excluded):')
                for operation in sample['work_samples'][-10:]:
                    print(f'  {_stamp(operation["finished_at"])}: {_duration(operation["seconds"])}; '
                          f'{operation["new_data_units"]} files, {operation["changed_rows"]} rows; '
                          f'{", ".join(operation["files"] or operation["cycles"]) or "database batch"}')
    for value in values:
        if 'published_cycles' in value:
            print(f'{value["pipeline"]}: {len(value["published_cycles"])} published feed/cycle stores (inventory total)')


def print_history(pipeline, values, limit):
    productive = [v for v in values if telemetry.productive(v)]
    print(f'\n{pipeline}: recent productive ingests (latest {limit}; empty checks excluded)')
    rows = []
    for value in productive[:limit]:
        rows.append((_stamp(value.get('started_at')), _duration(_ingest_duration(value)),
                     str(value.get('new_data_units', '—')), str(value.get('changed_rows', '—')),
                     _size(value.get('output_bytes')), str(value.get('workers', '—')),
                     f'{value["average_cpu_cores"]:.2f}' if 'average_cpu_cores' in value else '—',
                     _size(value.get('peak_rss_bytes')), str(value.get('peak_other_heavy_ingests', '—')),
                     value.get('state', 'unknown'), value.get('mode', 'run')))
    _table(('START (UTC)', 'INGEST', 'FILES', 'ROWS', 'OUTPUT', 'WORKERS', 'CPU CORES', 'PEAK RSS', 'HEAVY PEERS', 'STATE', 'MODE'), rows)
    cycles = {}
    for value in productive:
        for key, cycle in value.get('cycles', {}).items():
            key = f'{value.get("mode", "run")}: {key}' + (f' recipe={cycle["config_sha256"][:8]}' if cycle.get('config_sha256') else '')
            entry = cycles.setdefault(key, {'leads': set(), 'expected': set(), 'seconds': 0, 'runs': 0})
            entry['leads'].update(cycle['new_leads'])
            entry['expected'].update(cycle['expected_leads'])
            entry['seconds'] += cycle.get('work_seconds', 0)
            entry['runs'] += 1
    if cycles:
        print('Cycle processing totals from retained productive measurements (exclude provider waiting between polls):')
        for key, cycle in sorted(cycles.items(), reverse=True)[:limit]:
            coverage = 'all leads measured' if cycle['leads'] >= cycle['expected'] else 'partial measurement'
            print(f'{key}: {len(cycle["leads"])}/{len(cycle["expected"])} leads; '
                  f'{_duration(cycle["seconds"]) if cycle["seconds"] else "—"} work; {cycle["runs"]} productive runs; {coverage}')


def main(argv=None):
    parser=argparse.ArgumentParser(prog='webnmap',description='WebNMAP pipeline inventory and runner')
    top=parser.add_subparsers(dest='area',required=True)
    ingest=top.add_parser('ingest').add_subparsers(dest='action',required=True)
    listing=ingest.add_parser('list');listing.add_argument('--json',action='store_true')
    describe=ingest.add_parser('describe');describe.add_argument('pipeline')
    status=ingest.add_parser('status');status.add_argument('pipeline',nargs='?');status.add_argument('--json',action='store_true')
    status.add_argument('--history', action='store_true', help='Compare retained productive ingests, resources and cycle work')
    status.add_argument('--limit', type=int, default=10, help='History rows per pipeline (default: 10)')
    run=ingest.add_parser('run',help='Run one pipeline; additional arguments are passed to its runner')
    run.add_argument('pipeline');run.add_argument('--preview',action='store_true');run.add_argument('--dry-run',action='store_true');run.add_argument('--plan',action='store_true')
    add_progress_arguments(run)
    cleanup_parser = ingest.add_parser('cleanup', help='Show a retention plan; use --apply to delete')
    cleanup_parser.add_argument('pipeline', help='Pipeline ID or all')
    cleanup_parser.add_argument('--target', choices=('processed','inputs','all'), default='processed')
    cleanup_parser.add_argument('--older-than')
    cleanup_parser.add_argument('--keep-latest', type=int)
    cleanup_parser.add_argument('--root', type=Path)
    cleanup_parser.add_argument('--preview', action='store_true')
    cleanup_parser.add_argument('--json', action='store_true')
    cleanup_mode = cleanup_parser.add_mutually_exclusive_group()
    cleanup_mode.add_argument('--apply', action='store_true')
    cleanup_mode.add_argument('--dry-run', action='store_true')
    run.add_argument('--cleanup', action='store_true', help='Apply enabled retention policies after a successful run')
    run.add_argument('--cleanup-target', choices=('processed','inputs','all'), default='all')
    top.add_parser('services', add_help=False)
    top.add_parser('packages', add_help=False)
    top.add_parser('ldm', add_help=False)
    db=top.add_parser('db').add_subparsers(dest='action',required=True);db.add_parser('inspect',add_help=False)
    tools=top.add_parser('tools').add_subparsers(dest='action',required=True)
    tools.add_parser('list');tool_run=tools.add_parser('run',add_help=False);tool_run.add_argument('tool')
    args,native=parser.parse_known_args(argv)
    if args.area == 'packages':
        from tools.forecast_packages import main as packages_main
        return packages_main(native)
    if args.area == 'ldm':
        from .ldm import main as ldm_main
        return ldm_main(native)
    if args.area == 'services':
        from .services import main as services_main
        return services_main(native)
    jobs=catalog()
    tool_modules={'rechunk':'tools.zarr.rechunk','extract-awips-symbols':'tools.assets.extract_awips2_symbols',
                  'build-awips-catalog':'tools.assets.build_awips2_symbol_catalog','fix-awips-rendering':'tools.assets.fix_awips2_symbol_rendering',
                  'generate-forecast-products':'backend.ingest_pipelines.forecasts.dynamical.model_product_catalog',
                  'generate-mrms-products':'backend.ingest_pipelines.imagery.mrms.product_catalog'}
    try:
        if args.area=='db' or args.area=='tools' and args.action=='run':
            module='tools.database.inspect' if args.area=='db' else tool_modules[args.tool]
            env=environment()
            return subprocess.call([interpreter('backend',env),'-m',module,*native],cwd=PROJECT_ROOT,env=env)
        if args.area=='tools':
            print('\n'.join(tool_modules));return 0
        if native and args.action!='run':parser.error('Unexpected arguments: '+' '.join(native))
        if args.action == 'cleanup':
            from .retention import cleanup, print_report
            names = list(jobs) if args.pipeline == 'all' else [args.pipeline]
            env = environment()
            code = 0
            reports = []
            for name in names:
                if name not in jobs:raise ValueError(f'Unknown pipeline: {name}')
                report = cleanup(name, env, apply=args.apply, target=args.target, age=args.older_than,
                    root=args.root, preview=args.preview, keep_latest=args.keep_latest)
                reports.append(report)
                if not args.json:
                    print_report(report)
                code = max(code, int(any(target['errors'] for target in report['targets'])))
            if args.json:
                print(json.dumps(reports if args.pipeline == 'all' else reports[0], indent=2))
            return code
        if args.action=='list':
            if args.json:print(json.dumps(list(jobs.values()),indent=2))
            else:
                print(f'{"PIPELINE":<20} {"CATEGORY":<14} {"STATUS":<14} MODE')
                for job in jobs.values():print(f'{job["id"]:<20} {job["category"]:<14} {job["status"]:<14} {job["mode"]}')
            return 0
        if args.action=='status':
            selected=[jobs[args.pipeline]] if args.pipeline else list(jobs.values())
            env = environment()
            values=statuses(selected,env)
            if args.limit < 1:
                raise ValueError('--limit must be positive')
            if args.history:
                for value in values:
                    value['history'] = run_history.recent(value['pipeline'], env)
            if args.json:print(json.dumps(values,indent=2))
            else:
                print_status(values, detail=bool(args.pipeline))
                if args.history:
                    for value in values:
                        print_history(value['pipeline'], value['history'], args.limit)
            return 0
        job=jobs[args.pipeline]
        if args.action=='describe':
            print(json.dumps(job,indent=2));return 0
        return run_job(job,args,native)
    except (KeyError,RuntimeError,ValueError,OSError) as exc:
        parser.error(str(exc))


if __name__=='__main__':
    raise SystemExit(main())
