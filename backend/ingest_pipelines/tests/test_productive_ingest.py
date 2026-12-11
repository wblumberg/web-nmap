"""Productive timing, history and resource evidence use isolated synthetic jobs."""
import argparse
import asyncio
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import sys
from types import SimpleNamespace

import pytest

from backend.ingest_pipelines import cli
from backend.ingest_pipelines.common import run_history, telemetry


@pytest.fixture
def measured(tmp_path, monkeypatch):
    path = tmp_path / 'metrics.json'
    monkeypatch.setenv('WEBNMAP_INGEST_METRICS', str(path))
    return path


def test_only_committed_data_counts_and_empty_work_does_not_add_duration(measured, monkeypatch):
    clock = [0.]
    monkeypatch.setattr(telemetry.time, 'monotonic', lambda: clock[0])
    with telemetry.Work():
        clock[0] += 10
        telemetry.input_bytes(1024)
        with telemetry.Transfer() as transfer:
            transfer.add(2048)
            clock[0] += 5
    value = telemetry.metrics(measured)
    assert not telemetry.productive(value) and value['work_seconds'] == 0
    with telemetry.Work():
        clock[0] += 1
        with telemetry.Work():
            clock[0] += 2
            telemetry.changed_rows(3)
        clock[0] += 1
    value = telemetry.metrics(measured)
    assert telemetry.productive(value) and value['work_seconds'] == 4
    clock[0] += 3600  # Watcher idle, then a duplicate-only file.
    with telemetry.Work():
        clock[0] += 7
        telemetry.changed_rows(0)
    assert telemetry.metrics(measured)['work_seconds'] == 4


def test_metadata_rewrite_is_not_new_weather_data(measured, tmp_path):
    path = tmp_path / '.zmetadata'
    path.write_text('{}')
    with telemetry.Work():
        telemetry.published(path, data=False)
    value = telemetry.metrics(measured)
    assert value['output_bytes'] == 2 and not telemetry.productive(value)
    assert cli._ingest_duration(value) is None


def sample(**extra):
    return {'pipeline': 'fixture', 'state': 'completed', 'mode': 'run', 'run_id': 'first',
            'started_at': '2026-12-04T00:00:00+00:00', 'elapsed_seconds': 90,
            'work_seconds': 60, 'new_data_units': 2, 'output_bytes': 2048, **extra}


def test_empty_polls_keep_coherent_previous_measurement(tmp_path, capsys):
    env = {'WEBNMAP_STATE_ROOT': str(tmp_path)}
    run_history.directory(env).mkdir()
    first = sample()
    run_history.save(first, env)
    current = sample(run_id='empty', new_data_units=0, work_seconds=0, output_bytes=0, elapsed_seconds=3,
                     started_at='2026-12-04T01:00:00+00:00')
    run_history.save(current, env)
    cli.record('fixture', current, env)
    state = cli.statuses([{'id': 'fixture'}], env)[0]
    assert state['last_productive_run']['run_id'] == 'first'
    assert not state['has_new_data']
    cli.print_status([state], detail=True)
    output = capsys.readouterr().out
    assert 'completed/no new data' in output and '0:01:00' in output
    assert '2026-12-04 00:00:00' in output and '2026-12-04 01:00:00' in output
    assert '3.00s' not in output
    assert len(run_history.recent('fixture', env)) == 2


def test_partial_failure_and_preview_are_kept_separately(tmp_path):
    env = {'WEBNMAP_STATE_ROOT': str(tmp_path)}
    run_history.directory(env).mkdir()
    normal = sample(state='failed', failure_reason='second file failed')
    run_history.save(normal, env)
    preview = sample(run_id='preview', mode='preview', work_seconds=2)
    run_history.save(preview, env)
    assert run_history.last_data('fixture', {'mode': 'run'}, env)['work_seconds'] == 60
    assert run_history.last_data('fixture', {'mode': 'preview'}, env)['work_seconds'] == 2
    assert not telemetry.productive(sample(mode='dry-run'))


def test_history_is_bounded_but_last_productive_run_survives(tmp_path, monkeypatch):
    monkeypatch.setattr(run_history, 'HISTORY_LIMIT', 3)
    monkeypatch.setattr(run_history, 'ATTEMPT_LIMIT', 2)
    env = {'WEBNMAP_STATE_ROOT': str(tmp_path)}
    run_history.directory(env).mkdir()
    run_history.save(sample(), env)
    for index in range(8):
        run_history.save(sample(run_id=f'empty-{index}', new_data_units=0, output_bytes=0), env)
    assert len(run_history.recent('fixture', env)) == 3
    assert run_history.last_data('fixture', {}, env)['run_id'] == 'first'


def test_recover_matching_ifs_failure_and_field_from_log(tmp_path):
    env = {'WEBNMAP_INGEST_LOG_ROOT': str(tmp_path), 'SERVICE_TOKEN': 'private-token'}
    start = datetime(2026, 12, 4, 0, 37, 1, tzinfo=timezone.utc)
    def line(offset, text):
        stamp = (start + timedelta(seconds=offset)).astimezone().strftime('%Y-%m-%d %H:%M:%S,%f')[:23]
        return stamp + ' ' + text + '\n'
    path = tmp_path / 'ifs_ens.log'
    path.write_text(line(-100, 'ERROR different attempt must not appear') +
                    line(1, 'INFO 2026120318 F3 is not locally complete: geopotential_height_500hpa: insufficient members') +
                    line(2, 'ERROR IncompleteCycleError: no forecast hours are complete enough to publish private-token') +
                    line(100, 'ERROR later unrelated failure'))
    result = run_history.recover_failure('ifs_ens', {'state': 'failed', 'started_at': start.isoformat(),
        'finished_at': (start + timedelta(seconds=3)).isoformat(), 'exit_code': 1}, env)
    assert 'geopotential_height_500hpa' in result['failure_reason']
    assert 'different attempt' not in result['failure_reason'] and 'later unrelated' not in result['failure_reason']
    assert 'private-token' not in result['failure_reason']
    assert result['diagnostic_source'] == str(path)


@pytest.mark.parametrize('pipeline', ['surface', 'lightning'])
def test_database_duplicates_and_rollback_do_not_add_productive_time(measured, pipeline):
    if pipeline == 'surface':
        from backend.ingest_pipelines.observations.surface import run
        row = {'source_id': 'SAO', 'station_id': 'TEST', 'valid_time': datetime.now(timezone.utc),
               'lat': 30, 'lon': -100, 'properties': {}}
    else:
        from backend.ingest_pipelines.observations.lightning import run
        row = {'valid_time': datetime.now(timezone.utc), 'lat': 30, 'lon': -100, 'properties': '{}'}
    class Engine:
        count = 1
        fail = False
        @asynccontextmanager
        async def begin(self):
            yield self
            if self.fail:
                raise RuntimeError('commit failed')
        async def execute(self, sql, parameters):
            if pipeline == 'lightning':
                assert isinstance(parameters, dict) and 'ON CONFLICT' in str(sql)
            return SimpleNamespace(rowcount=self.count)
    engine = Engine()
    async def attempt():
        with telemetry.Work():
            await run.insert_rows(engine, [row])
    asyncio.run(attempt())
    first = telemetry.metrics(measured)
    assert first['changed_rows'] == 1 and first['work_seconds'] > 0
    engine.count = 0
    asyncio.run(attempt())
    assert telemetry.metrics(measured)['work_seconds'] == first['work_seconds']
    engine.count, engine.fail = 1, True
    with pytest.raises(RuntimeError):
        asyncio.run(attempt())
    assert telemetry.metrics(measured)['changed_rows'] == 1
    assert telemetry.metrics(measured)['work_seconds'] == first['work_seconds']


def test_real_worker_retains_cpu_memory_and_native_output(tmp_path, monkeypatch, capfd):
    probe = tmp_path / 'resource_fixture.py'
    probe.write_text('''
from backend.ingest_pipelines.common import telemetry
payload = bytearray(8 * 1024**2)
with telemetry.Work():
    total = sum(range(200000))
    telemetry.changed_rows(1)
print('native output')
''')
    env = {**os.environ, 'WEBNMAP_STATE_ROOT': str(tmp_path / 'state'), 'PYTHONPATH': str(tmp_path),
           'WEBNMAP_BACKEND_PYTHON': sys.executable}
    monkeypatch.setattr(cli, 'environment', lambda: env)
    job = {'id': 'fixture', 'runtime': 'backend', 'module': 'resource_fixture', 'arguments': []}
    assert cli.run_job(job, argparse.Namespace(plan=False, preview=False, dry_run=False), []) == 0
    value = telemetry.read(tmp_path / 'state/pipelines/fixture.json')
    assert value['cpu_seconds'] > 0 and value['peak_rss_bytes'] >= 8 * 1024**2
    assert value['work_seconds'] > 0 and value['average_cpu_cores'] > 0
    assert value['has_new_data'] and value['peak_other_ingests'] == 0
    assert capfd.readouterr().out == 'native output\n'


def test_overlap_distinguishes_heavy_jobs_from_observations(tmp_path):
    env = {'WEBNMAP_STATE_ROOT': str(tmp_path)}
    for name, slots in [('gfs', 2), ('surface', 0)]:
        cli.record(name, {'state': 'running', 'pid': os.getpid(), 'heavy_job_slots': slots}, env)
    overlap = run_history.Overlap('fixture', env)
    overlap.start()
    value = overlap.finish()
    assert value['peak_other_ingests'] == 2 and value['peak_other_heavy_ingests'] == 1
    assert value['overlapping_pipelines'] == ['gfs', 'surface']


def test_cycle_history_labels_incomplete_measurements(capsys):
    value = sample(cycles={'DYNAMICAL_TEST/2026120400': {
        'new_leads': [0, 3], 'expected_leads': [0, 3, 6], 'work_seconds': 60}})
    cli.print_history('fixture', [value], 10)
    output = capsys.readouterr().out
    assert '2/3 leads' in output and 'partial measurement' in output
    assert '0:01:00 work' in output


def test_waiting_worker_has_no_false_ingest_duration(tmp_path, monkeypatch, caplog):
    probe = tmp_path / 'waiting_fixture.py'
    probe.write_text("from backend.ingest_pipelines.common import telemetry\ntelemetry.report(outcome='waiting', waiting_reason='field X: valid members=0, required=26')\nraise SystemExit(75)\n")
    env = {**os.environ, 'WEBNMAP_STATE_ROOT': str(tmp_path / 'state'), 'PYTHONPATH': str(tmp_path),
           'WEBNMAP_BACKEND_PYTHON': sys.executable}
    monkeypatch.setattr(cli, 'environment', lambda: env)
    job = {'id': 'fixture', 'runtime': 'backend', 'module': 'waiting_fixture', 'arguments': []}
    assert cli.run_job(job, argparse.Namespace(plan=False, preview=False, dry_run=False), []) == 75
    value = telemetry.read(tmp_path / 'state/pipelines/fixture.json')
    assert value['state'] == 'waiting' and 'required=26' in value['waiting_reason']
    assert not value['has_new_data'] and 'ingest_seconds' not in value and 'failure_reason' not in value
    assert cli._ingest_duration(value) is None
    assert not (tmp_path / 'state/pipelines/fixture.last-data.json').exists()


def test_cli_history_json_is_coherent(tmp_path, monkeypatch, capsys):
    env = {'WEBNMAP_STATE_ROOT': str(tmp_path)}
    monkeypatch.setattr(cli, 'environment', lambda: env)
    value = sample(pipeline='surface')
    cli.record('surface', value, env)
    run_history.save(value, env)
    assert cli.main(['ingest', 'status', 'surface', '--history', '--json']) == 0
    result = json.loads(capsys.readouterr().out)[0]
    assert result['last_productive_run']['run_id'] == result['history'][0]['run_id'] == 'first'
    assert cli.main(['ingest', 'status', 'surface', '--history', '--limit', '1']) == 0
    output = capsys.readouterr().out
    assert 'recent productive ingests' in output and 'WORKERS' in output and 'CPU CORES' in output


def test_reused_pid_is_not_running_or_counted_as_overlap(tmp_path, monkeypatch):
    env = {'WEBNMAP_STATE_ROOT': str(tmp_path)}
    identity = run_history.process_identity(os.getpid())
    assert identity
    value = {'state': 'running', 'pid': os.getpid(), 'heavy_job_slots': 2, **identity}
    assert run_history.process_alive(value)
    value['pid_start_ticks'] -= 1000
    assert not run_history.process_alive(value)
    cli.record('gfs', value, env)
    overlap = run_history.Overlap('fixture', env)
    overlap.start()
    assert overlap.finish()['peak_other_ingests'] == 0


def test_recent_file_samples_are_bounded_and_exclude_idle(measured, tmp_path, monkeypatch):
    clock = [0.]
    monkeypatch.setattr(telemetry.time, 'monotonic', lambda: clock[0])
    for index in range(25):
        clock[0] += 100  # No watcher idle time in file processing samples.
        path = tmp_path / f'{index}.zarr'
        path.write_bytes(b'data')
        with telemetry.Work():
            clock[0] += 2
            telemetry.published(path)
    value = telemetry.metrics(measured)
    assert value['work_seconds'] == 50 and len(value['work_samples']) == 20
    assert all(v['seconds'] == 2 and v['new_data_units'] == 1 for v in value['work_samples'])


def test_ascat_path_orchestration_does_not_count_commits_twice(measured, monkeypatch):
    from contextlib import nullcontext
    from backend.ingest_pipelines.observations.ascat import run
    monkeypatch.setattr(run, '_open_dataset', lambda path: nullcontext(None))
    monkeypatch.setattr(run, 'rows_from_dataset', lambda *args: [{}, {}, {}])
    async def committed(rows, dry_run=False):
        telemetry.changed_rows(len(rows))
        return len(rows), 0
    monkeypatch.setattr(run, 'insert_rows', committed)
    assert asyncio.run(run.ingest_paths([Path('one.nc'), Path('two.nc')])) == (6, 0)
    value = telemetry.metrics(measured)
    assert value['changed_rows'] == 6 and value['work_samples'][-1]['changed_rows'] == 6


def test_alert_replay_and_rollback_do_not_count_as_new_data(measured):
    from backend.ingest_pipelines.observations.alerts.ingest import ingest_feature
    feature = {'type': 'Feature', 'geometry': {'type': 'Polygon', 'coordinates': [
        [[-100, 30], [-99, 30], [-99, 31], [-100, 30]]]},
        'properties': {'id': 'sample-alert', 'event': 'Special Weather Statement',
                       'sent': '2026-12-04T00:00:00Z', 'expires': '2026-12-04T01:00:00Z'}}
    class Engine:
        changed = True
        fail = False
        @asynccontextmanager
        async def begin(self):
            yield self
            if self.fail:
                raise RuntimeError('rollback')
        async def execute(self, sql, parameters):
            if 'SELECT raw_message IS DISTINCT' in str(sql):
                return SimpleNamespace(first=lambda: (self.changed,))
            return SimpleNamespace(rowcount=1)
    engine = Engine()
    async def attempt():
        with telemetry.Work():
            await ingest_feature(feature, engine=engine)
    asyncio.run(attempt())
    first = telemetry.metrics(measured)
    assert first['changed_rows'] == 1 and first['work_seconds'] > 0
    engine.changed = False
    asyncio.run(attempt())
    assert telemetry.metrics(measured)['work_seconds'] == first['work_seconds']
    engine.changed, engine.fail = True, True
    with pytest.raises(RuntimeError):
        asyncio.run(attempt())
    assert telemetry.metrics(measured)['changed_rows'] == 1
