"""Heavy jobs share capacity while observations remain independently runnable."""
from backend.configuration_io import load_document
import argparse
import json
import os
import selectors
import subprocess
import sys

import pytest

from backend.paths import PROJECT_ROOT
from backend.ingest_pipelines import cli, resources


@pytest.fixture
def config(monkeypatch):
    monkeypatch.setattr(resources, 'machine_capacity', lambda: (32, 62))
    return load_document(PROJECT_ROOT / 'settings/ingest_jobs/resource_limits.yaml')


def test_defaults_and_explicit_workers_fit_shared_cpu_and_memory(config, monkeypatch):
    job = {'id': 'ifs_ens', 'runtime': 'dynamical'}
    result = resources.budget(job, {}, [], config)
    assert (result.slots, result.workers, result.native_threads) == (2, 8, 1)
    assert resources.budget(job, {}, ['--workers=4'], config).workers == 4
    assert resources.budget(job, {'WEBNMAP_DYNAMICAL_WORKERS': '6'}, [], config).workers == 6
    with pytest.raises(ValueError, match='shared budget'):
        resources.budget(job, {}, ['--workers', '16'], config)
    monkeypatch.setattr(resources, 'machine_capacity', lambda: (4, 10))
    result = resources.budget(job, {}, [], config)
    assert (result.slots, result.workers) == (1, 1)


def test_observations_bypass_pool_and_nested_threads_are_bounded(config):
    assert resources.budget({'id': 'alerts', 'runtime': 'backend'}, {}, [], config) is None
    result = resources.child_environment({'OPENBLAS_NUM_THREADS': '32'})
    assert result['OPENBLAS_NUM_THREADS'] == '1'
    assert 'WEBNMAP_DYNAMICAL_WORKERS' not in result


DRIVER = '''
import argparse, os, sys
from backend.ingest_pipelines.resources import admission
env = dict(os.environ, WEBNMAP_RESOURCES_FILE=sys.argv[1], WEBNMAP_STATE_ROOT=sys.argv[2])
with admission({'id': sys.argv[3], 'runtime': 'dynamical'}, argparse.Namespace(dry_run=False), [], env):
    print('admitted', flush=True)
    sys.stdin.readline()
'''


def ready(process, timeout=5):
    with selectors.DefaultSelector() as selector:
        selector.register(process.stdout, selectors.EVENT_READ)
        return bool(selector.select(timeout))


def test_cross_process_queue_release_and_crash_recovery(tmp_path, config):
    path = tmp_path / 'resources.json'
    path.write_text(json.dumps(config))
    processes = []

    def start(name):
        child = subprocess.Popen([sys.executable, '-c', DRIVER, str(path), str(tmp_path), name],
                                 cwd=PROJECT_ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                 stderr=subprocess.PIPE, text=True)
        processes.append(child)
        return child

    try:
        first, second = start('ifs_ens'), start('gfs')
        for child in (first, second):
            assert ready(child)
            assert child.stdout.readline().strip() == 'admitted'
        third = start('hrrr')
        assert not ready(third, .2)
        first.stdin.write('\n')
        first.stdin.flush()
        assert first.wait(timeout=5) == 0
        assert ready(third)
        assert third.stdout.readline().strip() == 'admitted'
        third.kill()
        third.wait(timeout=5)
        fourth = start('rrfs')
        assert ready(fourth)
        assert fourth.stdout.readline().strip() == 'admitted'
    finally:
        for child in processes:
            if child.poll() is None:
                child.kill()
            child.communicate(timeout=5)


def test_child_holds_lease_after_launcher_releases_it(tmp_path, config):
    path = tmp_path / 'resources.json'
    config['max_jobs'] = 1
    path.write_text(json.dumps(config))
    env = {'WEBNMAP_STATE_ROOT': str(tmp_path), 'WEBNMAP_RESOURCES_FILE': str(path)}
    args = argparse.Namespace(dry_run=False)
    with resources.admission({'id': 'ifs_ens', 'runtime': 'dynamical'}, args, [], env) as allocated:
        fd = int(allocated['WEBNMAP_RESOURCE_LEASE_FD'])
        child = subprocess.Popen([sys.executable, '-c', 'import sys; sys.stdin.readline()'],
                                 stdin=subprocess.PIPE, pass_fds=(fd,))
    try:
        import fcntl
        with (tmp_path / 'resources/heavy-0.lock').open('a+') as stream:
            with pytest.raises(BlockingIOError):
                fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
    finally:
        child.communicate(b'\n', timeout=5)


def test_cli_passes_allocation_and_preserves_lease_fd(tmp_path, monkeypatch):
    captured = {}

    class Process:
        pid = 123
        def __init__(self, command, **kwargs):
            import io
            self.stderr = io.BytesIO()
            captured.update(kwargs)
        def wait(self):
            return 0

    monkeypatch.setattr(cli.subprocess, 'Popen', Process)
    args = argparse.Namespace(plan=False, preview=False, dry_run=False)
    cli._run_job({'id': 'ifs_ens', 'runtime': 'backend', 'module': 'json.tool', 'arguments': []}, args, [],
                 {'WEBNMAP_RESOURCE_LEASE_FD': '7', 'WEBNMAP_INGEST_WORKERS': '8',
                  'WEBNMAP_STATE_ROOT': str(tmp_path)})
    assert captured['pass_fds'] == (7,)
    assert captured['env']['WEBNMAP_INGEST_WORKERS'] == '8'


def test_real_cli_child_receives_workers_native_threads_and_both_locks(tmp_path, config, monkeypatch):
    configuration = tmp_path / 'resources.json'
    configuration.write_text(json.dumps(config))
    output = tmp_path / 'probe.json'
    (tmp_path / 'resource_probe.py').write_text('''
import fcntl, json, os, sys
from pathlib import Path
for name in ('WEBNMAP_RESOURCE_LEASE_FD', 'WEBNMAP_PIPELINE_LEASE_FD'):
    os.fstat(int(os.environ[name]))
for path in ('resources/heavy-0.lock', 'locks/ifs_ens.lock'):
    with (Path(os.environ['WEBNMAP_STATE_ROOT']) / path).open('a+') as stream:
        try:
            fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            pass
        else:
            raise AssertionError('Child did not inherit lock: ' + path)
Path(sys.argv[1]).write_text(json.dumps({key: os.environ[key] for key in
    ('WEBNMAP_DYNAMICAL_WORKERS', 'OPENBLAS_NUM_THREADS', 'WEBNMAP_NATIVE_THREADS')}))
''')
    env = {**os.environ, 'PYTHONPATH': str(tmp_path), 'WEBNMAP_STATE_ROOT': str(tmp_path),
           'WEBNMAP_RESOURCES_FILE': str(configuration), 'WEBNMAP_BACKEND_PYTHON': sys.executable,
           'OPENBLAS_NUM_THREADS': '32'}
    env.pop('WEBNMAP_DYNAMICAL_WORKERS', None)
    monkeypatch.setattr(cli, 'environment', lambda: env)
    args = argparse.Namespace(plan=False, preview=False, dry_run=False)
    job = {'id': 'ifs_ens', 'runtime': 'backend', 'module': 'resource_probe', 'arguments': [str(output)]}
    assert cli.run_job(job, args, []) == 0
    assert json.loads(output.read_text()) == {'WEBNMAP_DYNAMICAL_WORKERS': '8',
                                            'OPENBLAS_NUM_THREADS': '1', 'WEBNMAP_NATIVE_THREADS': '1'}
    state = json.loads((tmp_path / 'pipelines/ifs_ens.json').read_text())
    assert state['state'] == 'completed' and state['workers'] == 8 and state['native_threads'] == 1
