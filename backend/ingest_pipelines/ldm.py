"""Finite LDM deliveries using the common pipeline catalog (stdlib bootstrap).

Unlike the scheduled runner, arrivals wait for a shared pipeline slot. Payloads
are passed unchanged: raw stdin, metadata-framed stdin, or a completed file.
"""
from __future__ import annotations

import argparse
from contextlib import ExitStack, contextmanager
from datetime import datetime, timezone
import fcntl
import json
import os
from pathlib import Path
import re
import shlex
import signal
import subprocess
import sys
import tempfile
import time
import uuid

from backend.paths import PROJECT_ROOT
from .cli import catalog, interpreter
from .configuration import expand, load_configuration


def boolean(value):
    if value not in ('0', '1'):
        raise ValueError('WEBNMAP_LDM_DRY_RUN must be 0 or 1')
    return value == '1'


def prepare(args, native, env):
    config = load_configuration('ldm', env)
    try:
        profile = config['profiles'][args.profile]
        job = catalog()[profile['pipeline']]
        limits = config['limits'][job['id']]
    except KeyError:
        raise ValueError('Unknown LDM profile, pipeline, or pipeline limits') from None
    if not re.fullmatch(r'[A-Za-z0-9_-]+', job['id']):
        raise ValueError('Pipeline ID must be a safe filename')
    for name in ('concurrency', 'timeout_seconds', 'queue_timeout_seconds'):
        if type(limits[name]) is not int or limits[name] <= 0:
            raise ValueError(f'{name} must be a positive integer')
    if limits['concurrency'] > 32:
        raise ValueError('concurrency must be at most 32')
    if profile['input'] == 'file':
        if args.file is None or not args.file.is_file():
            raise ValueError('This profile requires --file pointing to a completed regular file')
        input_path = str(args.file.resolve())
    elif profile['input'] == 'stdin':
        if args.file is not None:
            raise ValueError('This profile reads stdin; do not supply --file')
        input_path = ''
    else:
        raise ValueError('Profile input must be stdin or file')
    if profile.get('framing') not in ('raw', 'ldm-metadata', 'file'):
        raise ValueError('Unsupported input framing')
    if (profile['input'] == 'file') != (profile['framing'] == 'file'):
        raise ValueError('Profile input and framing disagree')
    dry = args.dry_run or ('--dry-run' in native) or (
        not args.execute and boolean(env.get('WEBNMAP_LDM_DRY_RUN', '1')))
    if args.plan and not job.get('dry_run'):
        dry = False
    if dry and not job.get('dry_run'):
        raise ValueError(f'{args.profile} has no decoder dry-run; use --plan or explicitly enable writes with --execute')
    if not dry and not args.plan:
        for name in profile.get('write_requires', []):
            if not env.get(name):
                raise ValueError(f'Set {name} explicitly in the selected deployment environment before writing')
    command = [interpreter(job['runtime'], env), '-u', '-m', job['module'], *job['arguments']]
    command.extend(expand(value, env).replace('{input}', input_path) for value in profile['arguments'])
    for variable, option in profile.get('optional_arguments', {}).items():
        if env.get(variable):
            command.extend([option, env[variable]])
    command.extend(native)
    if dry and '--dry-run' not in native:
        command.append('--dry-run')
    return profile, job, limits, command, dry


def stamp():
    return datetime.now(timezone.utc).isoformat()


def record(path, state):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile('w', dir=path.parent, delete=False) as stream:
            temporary = stream.name
            json.dump(state, stream, indent=2)
        os.replace(temporary, path)
    finally:
        if temporary and os.path.exists(temporary):
            os.unlink(temporary)


@contextmanager
def slot(directory, count, timeout):
    directory.mkdir(parents=True, exist_ok=True)
    deadline = time.monotonic() + timeout
    while True:
        for number in range(count):
            stream = (directory / f'{number}.lock').open('a')
            try:
                fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                stream.close()
                continue
            try:
                yield number
            finally:
                stream.close()
            return
        if time.monotonic() >= deadline:
            raise TimeoutError('Timed out waiting for an LDM pipeline slot')
        time.sleep(min(0.05, max(0, deadline - time.monotonic())))


def stop_group(process):
    # Include descendants even if the immediate child has already exited.
    try:
        os.killpg(process.pid, signal.SIGTERM)
    except ProcessLookupError:
        return
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        process.poll()
        try:
            os.killpg(process.pid, 0)
        except ProcessLookupError:
            return
        time.sleep(0.05)
    try:
        os.killpg(process.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    process.wait()


def run(args, native, env):
    profile, job, limits, command, dry = prepare(args, native, env)
    if args.plan:
        print(shlex.join(command))
        return 0
    # Explicit roots prevent a missing deployment setting from selecting production.
    for name in ('WEBNMAP_STATE_ROOT', 'WEBNMAP_LDM_LOG_ROOT'):
        if not env.get(name):
            raise ValueError(f'Set {name} in the selected deployment environment')
    root = Path(env['WEBNMAP_STATE_ROOT']) / 'ldm'
    logs = Path(env['WEBNMAP_LDM_LOG_ROOT'])
    logs.mkdir(parents=True, exist_ok=True)
    # Profile names originate in configuration but still must not escape log root.
    if not re.fullmatch(r'[A-Za-z0-9_-]+', args.profile):
        raise ValueError('Profile ID must be a safe filename')
    state = {'run_id': uuid.uuid4().hex, 'profile': args.profile, 'pipeline': job['id'],
             'mode': 'dry-run' if dry else 'run', 'started_at': stamp(), 'state': 'waiting'}
    process = None
    status_path = None
    previous = {}

    def interrupted(received, frame):
        raise InterruptedError(received)

    with ExitStack() as locks, (logs / f'{args.profile}.log').open('ab', buffering=0) as log:
        def event():
            log.write((json.dumps(state) + '\n').encode())
        event()
        try:
            for sig in (signal.SIGTERM, signal.SIGINT):
                previous[sig] = signal.signal(sig, interrupted)
            number = locks.enter_context(slot(root / 'locks' / job['id'], limits['concurrency'], limits['queue_timeout_seconds']))
            status_path = root / 'status' / f'{job["id"]}-{number}.json'
            state.update(state='running', slot=number, runner_pid=os.getpid())
            record(status_path, state)
            process = subprocess.Popen(command, cwd=PROJECT_ROOT, env=env,
                stdin=None if profile['input'] == 'stdin' else subprocess.DEVNULL,
                stdout=log, stderr=log, start_new_session=True)
            state['pid'] = process.pid
            record(status_path, state)
            try:
                code = process.wait(timeout=limits['timeout_seconds'])
            except subprocess.TimeoutExpired:
                state['state'] = 'timed-out'
                stop_group(process)
                code = 124
            else:
                state['state'] = 'completed' if code == 0 else 'failed'
                code = code if code >= 0 else 128 - code
            state.update(exit_code=code, finished_at=stamp())
            record(status_path, state)
        except (OSError, TimeoutError) as exc:
            if process is not None:
                # A second termination signal must not interrupt child cleanup.
                for sig in previous:
                    signal.signal(sig, signal.SIG_IGN)
                stop_group(process)
            code = 128 + exc.args[0] if isinstance(exc, InterruptedError) else 124 if isinstance(exc, TimeoutError) else 1
            state.update(state='interrupted' if isinstance(exc, InterruptedError) else 'failed',
                         exit_code=code, finished_at=stamp())
            # No decoder arguments or environment (which may contain passwords).
            state['error'] = type(exc).__name__
            if status_path is not None:
                record(status_path, state)
        finally:
            for sig, handler in previous.items():
                signal.signal(sig, handler)
            event()
    if code:
        print(f'LDM profile {args.profile} failed ({code}); see its deployment log', file=sys.stderr)
    return code


def main(argv=None):
    parser = argparse.ArgumentParser(prog='webnmap ldm')
    sub = parser.add_subparsers(dest='action', required=True)
    sub.add_parser('list')
    describe = sub.add_parser('describe'); describe.add_argument('profile')
    sub.add_parser('status')
    runner = sub.add_parser('run')
    runner.add_argument('profile')
    runner.add_argument('--file', type=Path)
    runner.add_argument('--plan', action='store_true')
    mode = runner.add_mutually_exclusive_group()
    mode.add_argument('--dry-run', action='store_true')
    mode.add_argument('--execute', action='store_true')
    values = list(sys.argv[1:] if argv is None else argv)
    cut = values.index('--') if '--' in values else len(values)
    args = parser.parse_args(values[:cut])
    native = values[cut + 1:]
    # Deliberately do not call cli.environment(): the deployment file is authoritative.
    env = {**os.environ, 'PYTHON_DOTENV_DISABLED': '1'}
    try:
        if args.action == 'run':
            return run(args, native, env)
        if native:
            raise ValueError('Decoder arguments are only valid with run')
        if args.action == 'status':
            if not env.get('WEBNMAP_STATE_ROOT'):
                raise ValueError('Set WEBNMAP_STATE_ROOT for this deployment')
            values = [json.loads(path.read_text()) for path in sorted(
                (Path(env['WEBNMAP_STATE_ROOT']) / 'ldm/status').glob('*.json'))]
            print(json.dumps(values, indent=2))
            return 0
        profiles = load_configuration('ldm', env)['profiles']
        print(json.dumps(profiles[args.profile] if args.action == 'describe' else profiles, indent=2))
        return 0
    except (KeyError, OSError, RuntimeError, ValueError) as exc:
        parser.error(str(exc))


if __name__ == '__main__':
    raise SystemExit(main())
