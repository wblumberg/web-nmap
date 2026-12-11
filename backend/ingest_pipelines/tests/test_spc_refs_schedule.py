"""Readiness gates must never start or acknowledge a partial/duplicate full ingest."""
from datetime import datetime, timedelta, timezone
from email.utils import format_datetime
import fcntl
import hashlib
import json
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
import requests

from backend.ingest_pipelines.forecasts import spc_refs as ingest
from backend.ingest_pipelines.forecasts import spc_refs_schedule as schedule
from backend.ingest_pipelines.forecasts.spc_http import RequestGate


@pytest.fixture
def setup(tmp_path, monkeypatch):
    now = [datetime(2026, 12, 4, 4, tzinfo=timezone.utc)]
    args = SimpleNamespace(root=tmp_path / 'output', schedule_state_dir=None,
                           workers=2, incremental=True, dry_run=False)
    cycle = '2026120400'
    shapes = {'valid_time': 60, 'valid_time_3h': 20, 'valid_time_4h_overlap': 57,
              'valid_time_6h': 10, 'valid_time_12h': 5,
              'valid_time_24h_overlap_12h': 4, 'valid_time_48h_overlap_12h': 2}
    metadata = {name + '/.zarray': {'shape': [count]} for name, count in shapes.items()}
    metadata['all_member_fields/.zarray'] = {'shape': [10, 60, 2, 3], 'chunks': [1, 1, 2, 3]}
    raw = [json.dumps({'metadata': metadata}).encode()]
    headers = {'Last-Modified': format_datetime(now[0] - timedelta(minutes=15), usegmt=True), 'ETag': '"v1"'}
    head = Mock(return_value=(200, headers))
    read = Mock(side_effect=lambda origin: (raw[0], metadata))

    def publish(origin, root, **options):
        target = root / 'native_spc_refs' / f'{cycle}.zarr'
        target.mkdir(parents=True, exist_ok=True)
        (target / '.zmetadata').write_bytes(options['metadata_snapshot'][0])
        ingest.write_json(target / 'webnmap-archive.json', {
            'cycle': cycle, 'missing_chunks': 0, 'views_complete': True,
        })
        return target

    publication = Mock(side_effect=publish)
    monkeypatch.setattr(schedule.CLIENT, 'gate', RequestGate())
    monkeypatch.setattr(schedule.CLIENT, 'head', head)
    monkeypatch.setattr(ingest, 'read_metadata', read)
    monkeypatch.setattr(ingest, 'validate_metadata', Mock())
    monkeypatch.setattr(ingest, 'publish', publication)
    task = SimpleNamespace(args=args, now=now, cycle=cycle, metadata=metadata, raw=raw,
                           head=head, headers=headers, read=read, publish=publication)
    task.run = lambda: schedule.run_scheduled(args, clock=lambda: now[0])
    task.state = lambda: json.loads(schedule._state_path(args.schedule_state_dir, cycle).read_text())
    return task


def test_dry_run_has_no_network_or_files_and_targets_one_eligible_cycle(setup):
    task = setup
    task.args.dry_run = True
    task.now[0] = task.now[0].replace(hour=3, minute=30)
    result = task.run()
    assert result == [{'cycle': '2026120318', 'status': 'planned', 'url': ingest.cycle_url('2026120318')}]
    assert not task.args.root.exists()
    task.head.assert_not_called()
    task.publish.assert_not_called()


def test_settled_cycle_archives_every_field_member_hour_then_skips_duplicates(setup):
    task = setup
    assert task.run() == [{'cycle': task.cycle, 'status': 'complete'}]
    options = task.publish.call_args.kwargs
    assert options['archive_all'] is True
    assert options['metadata_snapshot'] == (task.raw[0], task.metadata)
    assert options['expected_cycle'] == task.cycle
    assert task.state()['completed_sha256'] == hashlib.sha256(task.raw[0]).hexdigest()
    task.now[0] += timedelta(minutes=15)
    assert task.run() == []
    task.head.assert_called_once()
    task.publish.assert_called_once()


def test_head_revalidation_uses_conditional_headers_without_metadata_get(setup):
    task = setup
    task.run()
    state = task.state()
    state['next_check'] = 0
    ingest.write_archive_manifest(schedule._state_path(task.args.schedule_state_dir, task.cycle), state)
    task.head.return_value = (304, {})
    task.now[0] += timedelta(minutes=15)
    assert task.run() == [{'cycle': task.cycle, 'status': 'complete'}]
    assert task.head.call_args.kwargs['headers']['If-None-Match'] == '"v1"'
    task.read.assert_called_once()
    task.publish.assert_called_once()


def test_last_modified_only_uses_conditional_date_and_head_200_can_skip(setup):
    task = setup
    task.headers.pop('ETag')
    task.run()
    state = task.state()
    state['next_check'] = 0
    ingest.write_archive_manifest(schedule._state_path(task.args.schedule_state_dir, task.cycle), state)
    task.run()
    assert task.head.call_args.kwargs['headers']['If-Modified-Since'] == task.headers['Last-Modified']
    task.read.assert_called_once()
    task.publish.assert_called_once()


def test_recent_metadata_is_not_downloaded_until_quiet(setup):
    task = setup
    task.headers['Last-Modified'] = format_datetime(task.now[0] - timedelta(minutes=5), usegmt=True)
    assert task.run()[0]['status'] == 'settling'
    task.read.assert_not_called()
    task.publish.assert_not_called()
    task.now[0] += timedelta(minutes=15)
    assert task.run()[0]['status'] == 'complete'


@pytest.mark.parametrize('headers', [{}, {'Last-Modified': 'invalid'}, {'ETag': '"v1"'},
                                   {'Last-Modified': 'Fri, 04 Dec 2026 05:00:00 GMT'}])
def test_missing_invalid_or_future_modified_requires_two_stable_metadata_reads(setup, headers):
    task = setup
    task.head.return_value = (200, headers)
    assert task.run()[0]['status'] == 'settling'
    task.publish.assert_not_called()
    task.now[0] += timedelta(minutes=15)
    assert task.run()[0]['status'] == 'complete'
    assert task.read.call_count == 2
    task.publish.assert_called_once()


@pytest.mark.parametrize('status', [405, 501])
def test_unsupported_head_falls_back_to_metadata_hash(setup, status):
    task = setup
    task.head.return_value = (status, {})
    assert task.run()[0]['status'] == 'settling'
    task.now[0] += timedelta(minutes=15)
    assert task.run()[0]['status'] == 'complete'


def test_changed_metadata_restarts_quiet_period_without_headers(setup):
    task = setup
    task.head.return_value = (200, {})
    task.run()
    task.raw[0] += b' '
    task.now[0] += timedelta(minutes=15)
    assert task.run()[0]['status'] == 'settling'
    task.publish.assert_not_called()
    task.now[0] += timedelta(minutes=15)
    assert task.run()[0]['status'] == 'complete'


def test_full_hourly_and_windowed_shapes_are_required(setup):
    task = setup
    task.metadata['valid_time_3h/.zarray']['shape'] = [19]
    assert task.run()[0]['status'] == 'incomplete_metadata'
    task.publish.assert_not_called()


def test_missing_cycle_is_not_retried_until_persisted_deadline(setup):
    task = setup
    response = requests.Response()
    response.status_code = 404
    task.head.side_effect = requests.HTTPError(response=response)
    assert task.run()[0]['status'] == 'not_ready'
    task.now[0] += timedelta(minutes=1)
    assert task.run() == []
    task.head.assert_called_once()
    task.now[0] += timedelta(minutes=14)
    assert task.run()[0]['status'] == 'not_ready'
    assert task.head.call_count == 2
    task.publish.assert_not_called()


def test_late_cycle_backs_off_hourly(setup):
    task = setup
    task.now[0] = task.now[0].replace(minute=45)
    task.metadata['valid_time/.zarray']['shape'] = [50]
    assert task.run()[0]['status'] == 'incomplete_metadata'
    assert task.state()['next_check'] == (task.now[0] + timedelta(hours=1)).timestamp()


def test_delayed_cycle_still_finishes_when_the_newer_cycle_is_missing(setup):
    task = setup
    task.metadata['valid_time/.zarray']['shape'] = [50]
    task.run()
    task.now[0] += timedelta(hours=6)
    task.metadata['valid_time/.zarray']['shape'] = [60]

    def head(session, url, **kwargs):
        if '_0600.zarr' in url:
            response = requests.Response()
            response.status_code = 404
            raise requests.HTTPError(response=response)
        return 200, task.headers

    task.head.side_effect = head
    assert task.run() == [{'cycle': '2026120406', 'status': 'not_ready'},
                          {'cycle': task.cycle, 'status': 'complete'}]
    task.publish.assert_called_once()
    assert task.state()['status'] == 'complete'


def test_changed_finalized_metadata_is_flagged_without_replacing_archive(setup):
    task = setup
    task.run()
    state = task.state()
    state['next_check'] = 0
    ingest.write_archive_manifest(schedule._state_path(task.args.schedule_state_dir, task.cycle), state)
    task.raw[0] += b' '
    task.headers['ETag'] = '"v2"'
    task.now[0] += timedelta(minutes=15)
    assert task.run()[0]['status'] == 'revision_pending'
    assert task.state()['completed_sha256'] != task.state()['revision_sha256']
    task.publish.assert_called_once()
    archive = task.args.root / 'native_spc_refs' / f'{task.cycle}.zarr' / '.zmetadata'
    assert archive.read_bytes() != task.raw[0]


def test_header_touch_with_identical_metadata_does_not_download_chunks(setup):
    task = setup
    task.run()
    state = task.state()
    state['next_check'] = 0
    ingest.write_archive_manifest(schedule._state_path(task.args.schedule_state_dir, task.cycle), state)
    task.headers['ETag'] = '"new-header-same-bytes"'
    assert task.run()[0]['status'] == 'complete'
    task.publish.assert_called_once()


def test_interruption_and_partial_publication_are_not_marked_complete(setup):
    task = setup
    task.publish.side_effect = OSError('disk full')
    with pytest.raises(OSError, match='disk full'):
        task.run()
    assert task.state()['status'] == 'failed'
    assert 'completed_sha256' not in task.state()


def test_successful_call_without_a_complete_archive_stays_pending(setup):
    task = setup
    task.publish.side_effect = lambda *args, **kwargs: task.args.root / 'partial'
    assert task.run()[0]['status'] == 'incomplete'
    assert 'completed_sha256' not in task.state()
    task.now[0] += timedelta(minutes=15)
    assert task.run()[0]['status'] == 'incomplete'
    assert task.publish.call_count == 2


def test_native_archive_without_finished_views_is_resumed(setup):
    task = setup
    task.run()
    marker = task.args.root / 'native_spc_refs' / f'{task.cycle}.zarr' / 'webnmap-archive.json'
    saved = json.loads(marker.read_text())
    saved['views_complete'] = False
    ingest.write_archive_manifest(marker, saved)
    schedule._state_path(task.args.schedule_state_dir, task.cycle).unlink()
    assert task.run()[0]['status'] == 'complete'
    assert task.publish.call_count == 2


def test_completed_native_archive_is_adopted_after_missing_scheduler_state(setup):
    task = setup
    task.run()
    schedule._state_path(task.args.schedule_state_dir, task.cycle).unlink()
    assert task.run()[0]['status'] == 'complete'
    task.publish.assert_called_once()


def test_overlapping_job_and_cooldown_exit_without_requesting(setup):
    task = setup
    directory = task.args.root / '.spc-refs-schedule'
    directory.mkdir(parents=True)
    with (directory / 'scheduler.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        assert task.run() == [{'status': 'already_running'}]
    schedule.CLIENT.gate.pause(900, 'HTTP 429')
    assert task.run()[0]['status'] == 'cooldown'
    task.head.assert_not_called()
    task.publish.assert_not_called()


def test_companions_refresh_even_when_completed_native_cycle_is_not_due(setup, monkeypatch):
    from backend.ingest_pipelines.forecasts import spc_refs_guidance as guidance
    task = setup
    task.run()
    assert task.head.call_count == task.publish.call_count == 1
    task.args.include_guidance = True
    due = Mock(return_value=True)
    sync = Mock(return_value=[{'family': 'grefs-4hr', 'status': 'complete'}])
    monkeypatch.setattr(guidance, 'due', due)
    monkeypatch.setattr(guidance, 'sync_cycle', sync)
    result = task.run()
    assert result[0]['guidance'] == sync.return_value
    assert task.head.call_count == task.publish.call_count == 1
    assert sync.call_args.args == (task.cycle, task.args.root)
    due.return_value = False
    assert task.run() == []


def test_scheduled_guidance_dry_run_never_creates_state_or_downloads(setup):
    task = setup
    task.args.include_guidance = True
    task.args.dry_run = True
    result = task.run()
    assert len(result[0]['guidance']) == 4
    assert all(part['status'] == 'planned' for part in result[0]['guidance'])
    assert not task.args.root.exists()
    task.head.assert_not_called()
    task.publish.assert_not_called()


def test_companion_only_retry_does_not_bootstrap_another_large_native_archive(setup, monkeypatch):
    from backend.ingest_pipelines.forecasts import spc_refs_guidance as guidance
    task = setup
    task.run()
    task.args.include_guidance = True
    older = '2026120318'
    ingest.write_json(guidance.state_path(task.args.root, older), {'grefs-4hr': {'status': 'not_ready', 'next_check': 0}})
    monkeypatch.setattr(guidance, 'due', lambda root, cycle, now: cycle == older)
    sync = Mock(return_value=[{'family': 'grefs-4hr', 'status': 'complete'}])
    monkeypatch.setattr(guidance, 'sync_cycle', sync)
    result = task.run()
    assert [entry['cycle'] for entry in result] == [older]
    assert sync.call_args.args[0] == older
    assert task.publish.call_count == 1 and task.head.call_count == 1
