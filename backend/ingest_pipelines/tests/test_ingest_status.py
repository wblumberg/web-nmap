"""Status from real batch runners preserves their success/error contracts."""
import asyncio
import json
import logging
from types import SimpleNamespace

import pytest


@pytest.mark.parametrize('failure', [False, True])
def test_zarr_sync_status_matches_result_and_preserves_manifest(tmp_path, monkeypatch, caplog, failure):
    from backend.ingest_pipelines.forecasts.zarr_sync import run
    caplog.set_level(logging.INFO, logger='zarr_sync')
    metadata = {'metadata': {'field/.zarray': {'shape': [1], 'chunks': [1]}}}
    response = SimpleNamespace(content=json.dumps(metadata).encode(), raise_for_status=lambda: None)
    monkeypatch.setattr(run, '_create_session', lambda: SimpleNamespace(get=lambda *args, **kwargs: response))
    monkeypatch.setattr(run, '_download_one', lambda *args: (
        ('error', 'field/0', None, 'download failed') if failure else
        ('downloaded', 'field/0', {'etag': 'sample'}, None)))
    config = run.SyncConfig(base_url='https://example.invalid/data/', output_dir=tmp_path,
                            workers=1, timeout=1, variables=None, verify_remote=False,
                            force=False, manifest_path=tmp_path/'manifest.json')
    assert run.run_sync(config) == int(failure)
    manifest = json.loads(config.manifest_path.read_text())
    assert manifest['objects'] == ({} if failure else {'field/0': {'etag': 'sample'}})
    assert ('FAILED' if failure else 'DONE') + ' Synchronize remote Zarr store' in caplog.text
    assert f'errors={int(failure)}' in caplog.text


def test_alert_progress_counts_skips_and_dry_runs_without_database(caplog):
    from backend.ingest_pipelines.observations.alerts.run import run
    caplog.set_level(logging.INFO, logger='backend.ingest_pipelines.observations.alerts.run')
    features = [{'properties': {'id': 'urn:sample', 'event': 'Statement'}},
                {'properties': {'id': 'sample-alert', 'event': 'Warning'}}]
    assert asyncio.run(run(features, shp_path=None, dry_run=True, skip_urn=True)) == (1, 1, 0)
    assert 'progress=2/2 (100.0%)' in caplog.text
    assert 'ok=1 skipped=1 errors=0' in caplog.text
    assert 'DONE Ingest alert features' in caplog.text


def test_zarr_sync_times_threaded_publications_but_not_metadata_only_poll(tmp_path, monkeypatch):
    from backend.ingest_pipelines.forecasts.zarr_sync import run
    from backend.ingest_pipelines.common import telemetry
    metrics = tmp_path / 'metrics.json'
    monkeypatch.setenv('WEBNMAP_INGEST_METRICS', str(metrics))
    metadata = {'metadata': {'field/.zarray': {'shape': [1], 'chunks': [1]}}}
    response = SimpleNamespace(content=json.dumps(metadata).encode(), raise_for_status=lambda: None)
    monkeypatch.setattr(run, '_create_session', lambda: SimpleNamespace(get=lambda *args, **kwargs: response))
    def publish(*args):
        target = tmp_path / 'field/0'
        target.write_bytes(b'new chunk')
        telemetry.published(target)
        return 'downloaded', 'field/0', {'etag': 'sample'}, None
    monkeypatch.setattr(run, '_download_one', publish)
    config = run.SyncConfig(base_url='https://example.invalid/data/', output_dir=tmp_path,
                            workers=1, timeout=1, variables=None, verify_remote=False,
                            force=False, manifest_path=tmp_path/'manifest.json')
    assert run.run_sync(config) == 0
    first = telemetry.metrics(metrics)
    assert first['new_data_units'] == 1 and first['work_seconds'] > 0
    assert first['work_samples'][-1]['new_data_units'] == 1
    monkeypatch.setattr(run, '_download_one', lambda *args: ('skipped_exists', 'field/0', {'etag': 'sample'}, None))
    assert run.run_sync(config) == 0
    after = telemetry.metrics(metrics)
    assert after['new_data_units'] == 1 and after['work_seconds'] == first['work_seconds']
