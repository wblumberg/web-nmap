"""Ingest status must describe actual work without changing outputs or failures."""
import argparse
import asyncio
import json
import logging
import os
import subprocess
import sys
import threading

import pytest

from backend.paths import PROJECT_ROOT
from backend.ingest_pipelines.common.progress import Stage, add_progress_arguments, dask_stage, timed

LOG = logging.getLogger('backend.ingest_pipelines.test_progress')


def test_heartbeat_continues_during_blocking_work_and_stops_on_exit(caplog, monkeypatch):
    caplog.set_level(logging.INFO, logger=LOG.name)
    observed = threading.Event()
    original = LOG.info

    def info(message, *args):
        original(message, *args)
        if message.startswith('RUNNING'):
            observed.set()

    monkeypatch.setattr(LOG, 'info', info)
    with Stage(LOG, 'slow download', total=10, interval=.01) as stage:
        stage.started -= 5
        stage.update(2, detail='downloaded=1 reused=1')
        assert observed.wait(2), 'No status while the caller was blocked'
    assert not stage._thread.is_alive()
    assert 'RUNNING slow download elapsed=' in caplog.text
    assert 'progress=2/10 (20.0%)' in caplog.text
    assert 'ETA~' in caplog.text and 'downloaded=1 reused=1' in caplog.text
    assert 'DONE slow download' in caplog.text


@pytest.mark.parametrize('error,outcome', [(ValueError('bad input'), 'FAILED'), (KeyboardInterrupt(), 'INTERRUPTED')])
def test_exception_identity_and_thread_cleanup(error, outcome, caplog):
    caplog.set_level(logging.INFO, logger=LOG.name)
    with pytest.raises(type(error)) as caught:
        with Stage(LOG, 'conversion', interval=.01) as stage:
            raise error
    assert caught.value is error
    assert not stage._thread.is_alive()
    assert f'{outcome} conversion elapsed=' in caplog.text
    assert 'DONE conversion' not in caplog.text


def test_expected_missing_inputs_are_pending_not_success_or_error(caplog):
    class Pending(ValueError):
        pass
    caplog.set_level(logging.INFO, logger=LOG.name)
    with pytest.raises(Pending):
        with Stage(LOG, 'provider coverage', pending=(Pending,)):
            raise Pending('F006 has not arrived')
    assert 'PENDING provider coverage' in caplog.text
    assert not any(record.levelno >= logging.ERROR for record in caplog.records)


def test_async_timing_wraps_awaited_work_and_return_value(caplog):
    caplog.set_level(logging.INFO, logger=LOG.name)

    @timed(LOG, 'async ingest')
    async def ingest():
        LOG.info('inside awaited work')
        await asyncio.sleep(0)
        return {'written': 2}

    assert asyncio.run(ingest()) == {'written': 2}
    messages = [record.message for record in caplog.records]
    assert messages[0] == 'START async ingest'
    assert messages[1] == 'inside awaited work'
    assert messages[-1].startswith('DONE async ingest elapsed=')


def test_dask_reports_completed_tasks_and_preserves_calculation(caplog):
    from dask import delayed
    caplog.set_level(logging.INFO, logger=LOG.name)
    value = delayed(lambda: 7)()
    value = delayed(lambda x: x * 3)(value)
    with dask_stage(LOG, 'forecast write') as stage:
        assert value.compute(scheduler='threads') == 21
    assert stage.completed == stage.total and stage.total > 0
    assert not stage._thread.is_alive()
    assert 'Dask tasks (read/compute/compress/write)' in caplog.text


def test_quiet_reporting_creates_no_heartbeat_thread(caplog):
    caplog.set_level(logging.WARNING, logger=LOG.name)
    with Stage(LOG, 'quiet conversion') as stage:
        stage.update(1)
    assert stage._thread is None
    assert not caplog.records


def test_nonzero_exit_status_is_not_reported_as_success(caplog):
    caplog.set_level(logging.INFO, logger=LOG.name)

    @timed(LOG, 'failed batch', exit_code=True)
    def run():
        return 1

    assert run() == 1
    assert 'FAILED failed batch' in caplog.text and 'exit_code=1' in caplog.text
    assert 'DONE failed batch' not in caplog.text


def test_launcher_records_failed_exit_code_and_elapsed_time(tmp_path, caplog, monkeypatch):
    from backend.ingest_pipelines import cli
    caplog.set_level(logging.INFO, logger='backend.ingest_pipelines')
    monkeypatch.delenv('WEBNMAP_INGEST_LOG_LEVEL', raising=False)
    job = {'id': 'test-failure', 'runtime': 'backend', 'module': 'json.tool',
           'arguments': [str(tmp_path / 'missing.json')]}
    args = argparse.Namespace(plan=False, preview=False, dry_run=False)
    env = {'WEBNMAP_STATE_ROOT': str(tmp_path), 'WEBNMAP_BACKEND_PYTHON': sys.executable}
    assert cli._run_job(job, args, [], env) == 2
    state = json.loads((tmp_path / 'pipelines/test-failure.json').read_text())
    assert state['state'] == 'failed' and state['exit_code'] == 2
    assert state['elapsed_seconds'] >= 0
    assert 'FAILED pipeline=test-failure' in caplog.text


@pytest.mark.parametrize('value', ['0', '-1', 'nan', 'inf'])
def test_invalid_intervals_fail_at_argument_parsing(value):
    parser = argparse.ArgumentParser()
    add_progress_arguments(parser)
    with pytest.raises(SystemExit) as caught:
        parser.parse_args(['--progress-interval', value])
    assert caught.value.code == 2


def test_status_uses_stderr_and_preserves_stdout_json():
    script = '''
import argparse, json, logging
from backend.ingest_pipelines.common.progress import Stage, add_progress_arguments, configure_logging
parser = argparse.ArgumentParser()
add_progress_arguments(parser)
args = parser.parse_args()
configure_logging(args)
with Stage(logging.getLogger('backend.ingest_pipelines.smoke'), 'test ingest', total=1) as stage:
    stage.update(1)
print(json.dumps({'published': 1}))
'''
    env = {k: v for k, v in os.environ.items() if k not in ('WEBNMAP_INGEST_LOG_LEVEL', 'WEBNMAP_PROGRESS_INTERVAL')}
    result = subprocess.run([sys.executable, '-c', script], cwd=PROJECT_ROOT, env=env, text=True, capture_output=True)
    assert result.returncode == 0, result.stderr
    assert json.loads(result.stdout) == {'published': 1}
    assert 'START test ingest total=1' in result.stderr
    assert 'DONE test ingest elapsed=' in result.stderr
    quiet = subprocess.run([sys.executable, '-c', script, '--quiet'], cwd=PROJECT_ROOT, env=env, text=True, capture_output=True)
    assert quiet.returncode == 0 and not quiet.stderr
    assert json.loads(quiet.stdout) == {'published': 1}
