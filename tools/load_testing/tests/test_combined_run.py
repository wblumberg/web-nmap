import json

import pytest

from tools.load_testing.combined_run import process_sample, summarize_timings, validate_schedule
from tools.load_testing.weather_snapshot import location, native_frame


def test_snapshot_preserves_compressed_payloads_and_spatial_metadata():
    raw = b'compressed-weather-chunk'
    files = {'.zgroup': b'{"zarr_format":2}', '.zattrs': b'{"cycle":"2026121016"}',
        'temperature/.zarray': json.dumps({'zarr_format': 2, 'shape': [4, 8], 'chunks': [2, 4],
            'dtype': '<f2', 'compressor': {'id': 'blosc'}, 'fill_value': 'NaN'}).encode(),
        'temperature/.zattrs': b'{"units":"K","_ARRAY_DIMENSIONS":["y","x"]}',
        'temperature/0.0': raw, 'temperature/1.1': raw}
    native = native_frame(files)
    metadata = json.loads(native['temperature/.zarray'])
    assert metadata['shape'] == [1, 4, 8]
    assert metadata['chunks'] == [1, 2, 4]
    assert metadata['dtype'] == '<f2'
    assert metadata['compressor'] == {'id': 'blosc'}
    assert json.loads(native['temperature/.zattrs']) == {'units': 'K', '_ARRAY_DIMENSIONS': ['time', 'y', 'x']}
    assert native['temperature/0.0.0'] is raw
    assert native['temperature/0.1.1'] is raw
    assert native['.zattrs'] == files['.zattrs']
    assert 'temperature/0.0' not in native
    assert 'temperature/0.0' in files


@pytest.mark.parametrize('path', ['/api/v1/account/me', '/api/v1/zarr/X/2026121016/fhr/1/x?member=2',
    '/api/v1/zarr/X/2026121016/fhr/1/../secret', '/api/v1/zarr/X/2026121016/fhr/1/%2e%2e',
    '/api/v1/zarr/X/2026999999/fhr/1/x', 'https://other.example/api/v1/zarr/X/2026121016/fhr/1/x'])
def test_snapshot_rejects_unsupported_paths(path):
    with pytest.raises(ValueError):
        location(path)


def test_five_minute_soak_and_burst_schedule():
    profile, duration = validate_schedule('settings/load_testing/30_users_soak.yaml', [60, 150, 240])
    assert duration == 330
    assert profile.tick(30) == profile.tick(329) == (30, 10)
    assert profile.tick(330) is None
    for invalid in ([330], [1, 1], [20, 10], [-1], [float('nan')]):
        with pytest.raises(ValueError):
            validate_schedule('settings/load_testing/30_users_soak.yaml', invalid)


def test_request_and_journey_timings_are_separate_and_count_overlap():
    samples = [{'type': 'GET', 'duration_ms': 2000, 'start_time': 99, 'failed': False},
               {'type': 'GET', 'duration_ms': 10, 'start_time': 102, 'failed': False},
               {'type': 'SESSION', 'duration_ms': 5000, 'start_time': 98, 'failed': True}]
    report = summarize_timings(samples, [{'start_epoch': 100, 'end_epoch': 101}])
    assert report['GET']['all']['samples'] == 2
    assert report['GET']['during_forecast_workflows']['samples'] == 1
    assert report['GET']['outside_forecast_workflows']['p95_ms'] == 10
    assert report['SESSION']['during_forecast_workflows']['failures'] == 1


def test_process_sampler_reads_only_numeric_resource_fields():
    import os
    sample = process_sample(os.getpid())
    assert sample['rss_bytes'] > 0
    assert sample['cpu_seconds'] >= 0
    assert set(sample) == {'rss_bytes', 'cpu_seconds'}
