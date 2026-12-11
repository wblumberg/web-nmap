import importlib.util
import json
import subprocess
import sys

import pytest

from backend.configuration_io import dump_document
from tools.load_testing.load_profile import load_profile
from tools.load_testing.workload import parse_workload
from tools.load_testing.zarr_manifest import chunk_paths, forecast_manifest
from tools.load_testing.tests.test_load_testing import configuration, fixture_server


def test_30_user_profile_boundaries():
    profile = load_profile('settings/load_testing/30_users.yaml')
    assert profile.tick(0) == (5, 5)
    assert profile.tick(10) == (10, 5)
    assert profile.tick(20) == (20, 10)
    assert profile.tick(30) == (30, 10)
    assert profile.tick(49.9) == (30, 10)
    assert profile.tick(50) is None


@pytest.mark.parametrize('users', [0, 31, True, 3.5])
def test_profile_rejects_counts_outside_scope(tmp_path, users):
    path = tmp_path / 'profile.yaml'
    path.write_text(dump_document({'version': 1, 'stages': [
        {'duration_seconds': 1, 'users': users, 'spawn_rate': 5}]}))
    with pytest.raises(ValueError):
        load_profile(path)


def test_chunk_paths_cover_partial_edge_chunks_and_dimensions():
    data = {'zarr_format': 2, 'shape': [1, 3, 5], 'chunks': [1, 2, 3]}
    assert chunk_paths(data) == ['0.0.0', '0.0.1', '0.1.0', '0.1.1']
    assert chunk_paths(dict(data, dimension_separator='/')) == ['0/0/0', '0/0/1', '0/1/0', '0/1/1']
    with pytest.raises(ValueError):
        chunk_paths(data, maximum=3)
    with pytest.raises(ValueError):
        chunk_paths(dict(data, shape=[0, 3, 5]))


def test_forecast_manifest_preserves_cycle_frames_fields_and_array_attributes():
    calls = []
    def fetch(path):
        calls.append(path)
        return {'zarr_format': 2, 'shape': [1, 3, 5], 'chunks': [1, 2, 3], 'dtype': '<f2'}
    data = forecast_manifest('MODEL', '2026121016', [1, 2], ['temperature', 'pressure'], fetch)
    workload = parse_workload(data)
    chunks = [r for r in workload.unique_requests() if r.kind == 'binary']
    assert len(chunks) == 16
    assert any('/fhr/2/pressure/' in r.path for r in chunks)
    assert all(r.reuse for r in chunks)
    assert len([path for path in calls if path.endswith('/.zattrs')]) == 6
    assert not any(path.endswith('0.0.0') for path in calls)
    with pytest.raises(ValueError):
        forecast_manifest('MODEL', 'latest', [1], ['../account'], fetch)


def test_real_shaped_runner_reaches_30_and_stops(fixture_server, tmp_path):
    if importlib.util.find_spec('locust') is None:
        pytest.skip('Requires the load-testing environment')
    host, handler = fixture_server
    workload = tmp_path / 'workload.json'
    workload.write_text(json.dumps(configuration()))
    profile = tmp_path / 'profile.yaml'
    profile.write_text(dump_document({'version': 1, 'stages': [
        {'duration_seconds': 3, 'users': 30, 'spawn_rate': 30}]}))
    report = tmp_path / 'delivery.json'
    samples = tmp_path / 'samples.jsonl'
    result = subprocess.run([sys.executable, '-m', 'locust',
        '-f', 'tools/load_testing/locustfile.py,tools/load_testing/shaped_load.py',
        '--workload', str(workload), '--load-profile', str(profile), '--host', host,
        '--confirm-target', host, '--delivery-mode', 'origin', '--delivery-report', str(report),
        '--request-samples', str(samples),
        '--headless', '--stop-timeout', '5', '--only-summary'],
        capture_output=True, text=True, timeout=25)
    assert result.returncode == 0, result.stdout + result.stderr
    data = json.loads(report.read_text())
    assert max(item['users'] for item in data['observed_load_levels']) == 30
    assert data['load_profile_sha256'] == load_profile(profile).fingerprint
    assert data['groups']['test-chunk']['failures'] == 0
    records = [json.loads(line) for line in samples.read_text().splitlines()]
    assert len([record for record in records if record['type'] == 'GET']) == len(handler.paths)
    assert all(set(record) == {'type', 'name', 'start_time', 'duration_ms', 'response_bytes', 'failed'} for record in records)
