"""Run accounting uses isolated state and synthetic children, never live ingest."""
import argparse
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor

import pytest

from backend.ingest_pipelines import cli
from backend.ingest_pipelines.common import telemetry
from backend.paths import PROJECT_ROOT


@pytest.fixture
def metrics_file(tmp_path, monkeypatch):
    path = tmp_path / 'metrics.json'
    monkeypatch.setenv('WEBNMAP_INGEST_METRICS', str(path))
    return path


def test_parallel_transfers_use_wall_time_and_count_partial_failures(metrics_file, monkeypatch):
    clock = [0.0]
    monkeypatch.setattr(telemetry.time, 'monotonic', lambda: clock[0])
    with telemetry.Transfer() as first:
        first.add(100)
        clock[0] = 1
        with pytest.raises(OSError), telemetry.Transfer() as second:
            second.add(200)
            clock[0] = 3
            raise OSError('lost connection after receiving a partial body')
        clock[0] = 5
        first.add(400)  # Periodic snapshot, then exit must not count twice.
    value = telemetry.metrics(metrics_file)
    assert value == {'download_bytes': 700, 'download_seconds': 5,
                     'download_bytes_per_second': 140}
    assert telemetry.read(metrics_file)['_active_downloads'] == []


def test_threaded_counters_are_exact_and_unknown_is_distinct_from_zero(metrics_file, tmp_path):
    telemetry.enable('output_bytes')
    assert telemetry.metrics(metrics_file) == {'output_bytes': 0}
    with ThreadPoolExecutor(max_workers=8) as pool:
        list(pool.map(telemetry.input_bytes, range(100)))
    store = tmp_path / 'frame.zarr'
    (store / 'field').mkdir(parents=True)
    (store / '.zmetadata').write_bytes(b'12345')
    (store / 'field/0').write_bytes(b'1234567')
    telemetry.published(store)
    value = telemetry.metrics(metrics_file)
    assert value['input_bytes'] == sum(range(100))
    assert value['output_bytes'] == 12
    assert 'download_bytes' not in value


def test_telemetry_is_opt_in_and_failure_does_not_fail_ingest(tmp_path, monkeypatch, caplog):
    monkeypatch.delenv('WEBNMAP_INGEST_METRICS', raising=False)
    telemetry.input_bytes(100)
    telemetry.published('/does-not-exist')
    assert not list(tmp_path.iterdir())
    monkeypatch.setenv('WEBNMAP_INGEST_METRICS', str(tmp_path / 'absent/metrics.json'))
    telemetry.input_bytes(100)
    assert 'Could not update' in caplog.text


@pytest.mark.parametrize('exit_kind', ['success', 'failure', 'signal'])
def test_real_child_records_timings_sizes_failure_and_preserves_output(tmp_path, monkeypatch, capfd, exit_kind):
    env = {**os.environ, 'WEBNMAP_STATE_ROOT': str(tmp_path), 'PRIVATE_API_TOKEN': 'very-private-token'}
    monkeypatch.setattr(cli, 'environment', lambda: env)
    source = '''
import json, os, signal, sys
from backend.ingest_pipelines.common import telemetry
telemetry.input_bytes(1024)
with telemetry.Transfer() as transfer:
    transfer.add(512)
print(json.dumps({'native': 'stdout'}), flush=True)
'''
    if exit_kind == 'failure':
        source += "raise ValueError('provider denied https://name:password@example.test/path?token=very-private-token')\n"
    elif exit_kind == 'signal':
        source += 'os.kill(os.getpid(), signal.SIGTERM)\n'
    monkeypatch.setattr(cli, 'build_command', lambda *args: [sys.executable, '-c', source])
    args = argparse.Namespace(plan=False, dry_run=False, preview=False)
    job = {'id': 'fixture', 'runtime': 'backend'}
    code = cli.run_job(job, args, [])
    value = json.loads((tmp_path / 'pipelines/fixture.json').read_text())
    assert value['pipeline'] == 'fixture'
    assert value['started_at'] and value['finished_at']
    assert value['elapsed_seconds'] >= 0
    assert value['input_bytes'] == 1024
    assert value['download_bytes'] == 512
    captured = capfd.readouterr()
    assert json.loads(captured.out) == {'native': 'stdout'}
    if exit_kind == 'success':
        assert code == 0 and value['state'] == 'completed'
        assert 'failure_reason' not in value
    elif exit_kind == 'failure':
        assert code == 1 and value['state'] == 'failed'
        assert 'ValueError' in value['failure_reason']
        assert 'very-private-token' not in json.dumps(value)
        assert 'name:password' not in json.dumps(value)
        assert 'very-private-token' in captured.err  # Native stderr remains intact.
    else:
        assert code == 128 + signal.SIGTERM and value['state'] == 'interrupted'
        assert 'SIGTERM' in value['failure_reason']


def test_launch_failure_keeps_start_time_and_error(tmp_path, monkeypatch):
    monkeypatch.setattr(cli, 'environment', lambda: {'WEBNMAP_STATE_ROOT': str(tmp_path)})
    monkeypatch.setattr(cli, 'build_command', lambda *args: ['/no/such/interpreter'])
    with pytest.raises(FileNotFoundError):
        cli.run_job({'id': 'fixture', 'runtime': 'backend'},
                    argparse.Namespace(plan=False, dry_run=False, preview=False), [])
    value = telemetry.read(tmp_path / 'pipelines/fixture.json')
    assert value['started_at'] and value['finished_at'] and value['elapsed_seconds'] >= 0
    assert value['state'] == 'failed' and 'FileNotFoundError' in value['failure_reason']


def test_status_table_handles_old_records_and_full_failure_details(tmp_path, monkeypatch, capsys):
    env = {'WEBNMAP_STATE_ROOT': str(tmp_path), 'WEBNMAP_DYNAMICAL_ROOT': str(tmp_path / 'forecasts')}
    monkeypatch.setattr(cli, 'environment', lambda: env)
    cli.record('surface', {'pipeline': 'surface', 'state': 'failed', 'started_at': '2026-12-04T00:00:00+00:00',
                          'elapsed_seconds': 3661, 'failure_reason': 'Useful database error ' * 20}, env)
    assert cli.main(['ingest', 'status', 'surface']) == 0
    text = capsys.readouterr().out
    assert 'LAST CHECK (UTC)' in text and '1:01:01' not in text
    assert '2026-12-04 00:00:00' in text and '—' in text
    assert 'Failure: Useful database error' in text
    assert cli.main(['ingest', 'status', 'surface', '--json']) == 0
    value = json.loads(capsys.readouterr().out)[0]
    assert 'input_bytes' not in value and value['state'] == 'failed'
    assert cli.main(['ingest', 'describe', 'surface']) == 0
    assert json.loads(capsys.readouterr().out)['module'] == cli.catalog()['surface']['module']


def test_live_metrics_and_stale_pid(tmp_path, monkeypatch):
    env = {'WEBNMAP_STATE_ROOT': str(tmp_path)}
    state = {'pipeline': 'fixture', 'state': 'running', 'pid': os.getpid(), 'run_id': 'current',
             'started_at': '2026-12-04T00:00:00+00:00'}
    cli.record('fixture', state, env)
    path = tmp_path / 'pipelines/fixture.metrics.json'
    path.write_text(json.dumps({'run_id': 'current', 'output_bytes': 42}))
    assert cli.statuses([{'id': 'fixture'}], env)[0]['output_bytes'] == 42
    path.write_text(json.dumps({'run_id': 'previous', 'output_bytes': 1000}))
    assert 'output_bytes' not in cli.statuses([{'id': 'fixture'}], env)[0]
    def gone(*args):
        raise ProcessLookupError()
    monkeypatch.setattr(cli.os, 'kill', gone)
    value = cli.statuses([{'id': 'fixture'}], env)[0]
    assert value['state'] == 'interrupted' and 'completion was not recorded' in value['failure_reason']


def test_stderr_tee_preserves_raw_stdin_and_native_stdout(tmp_path):
    source = '''
import sys
from backend.ingest_pipelines import cli
cli.build_command = lambda *args: [sys.executable, '-c',
    'import sys; sys.stdout.buffer.write(sys.stdin.buffer.read())']
raise SystemExit(cli.main(['ingest', 'run', 'surface']))
'''
    payload = b'raw bulletin\x00\xff\n'
    result = subprocess.run([sys.executable, '-c', source], input=payload, cwd=PROJECT_ROOT,
                            env={**os.environ, 'WEBNMAP_STATE_ROOT': str(tmp_path)}, capture_output=True, timeout=10)
    assert result.returncode == 0, result.stderr
    assert result.stdout == payload


def test_early_failure_survives_large_progress_tail(tmp_path, monkeypatch, capfd):
    env = {**os.environ, 'WEBNMAP_STATE_ROOT': str(tmp_path)}
    source = "import sys; print('ERROR: provider connection refused', file=sys.stderr); sys.stderr.write('INFO: checking later files\\n' * 4000); sys.exit(2)"
    monkeypatch.setattr(cli, 'build_command', lambda *args: [sys.executable, '-c', source])
    code = cli._run_job({'id': 'fixture', 'runtime': 'backend'},
                        argparse.Namespace(plan=False, dry_run=False, preview=False), [], env)
    assert code == 2
    path = tmp_path / 'pipelines/fixture.json'
    value = telemetry.read(path)
    assert 'provider connection refused' in value['failure_reason']
    assert path.stat().st_size < 4096
    assert 'checking later files' in capfd.readouterr().err


def test_failure_summary_redacts_credentials_and_discards_sql_parameters():
    text = '''sqlalchemy.exc.OperationalError: could not connect postgresql+asyncpg://name:pass@host/database
[SQL: INSERT INTO points VALUES ($1)]
[parameters: ('private raw weather data',)]
RuntimeError: request https://host/path?token=private-token failed; password=hunter2'''
    reason = telemetry.failure_reason(text, 1, {'SERVICE_TOKEN': 'private-token'})
    assert 'name:pass' not in reason and 'private-token' not in reason and 'hunter2' not in reason
    assert 'private raw weather data' not in reason and 'INSERT INTO' not in reason
    assert 'RuntimeError' in reason and 'OperationalError' in reason
