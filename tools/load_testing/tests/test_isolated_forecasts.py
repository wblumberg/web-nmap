import json

import pytest

from tools.load_testing.isolated_forecasts import serve, synthetic_responses


def test_synthetic_geometry_keeps_configured_levels_and_closed_nested_rings():
    snapshot = {'definition': {'products': [{'id': 'tornado', 'forecast': {
        'probabilityLevels': [.02, .05, .1]}}]}, 'tasks': [{'id': 'task', 'productId': 'tornado'}]}
    response = synthetic_responses(snapshot, 128)['task']
    assert response['status'] == 'complete'
    features = response['collection']['features']
    assert [f['properties']['value'] for f in features] == [2, 5, 10]
    assert all(f['properties']['units'] == '%' for f in features)
    rings = [f['geometry']['coordinates'][0] for f in features]
    assert all(len(ring) == 129 and ring[0] == ring[-1] for ring in rings)
    assert [max(point[0] for point in ring) for ring in rings] == [-91, -93, -95]


def test_isolated_server_refuses_inherited_operational_database(tmp_path, monkeypatch):
    config = tmp_path / 'config.json'
    config.write_text(json.dumps({'root': str(tmp_path)}))
    monkeypatch.setenv('TIMESCALE_CONN', 'postgresql+asyncpg://operational@localhost/production')
    with pytest.raises(ValueError, match='dedicated private socket'):
        serve(config)


def test_isolated_server_rejects_another_runs_socket(tmp_path, monkeypatch):
    config = tmp_path / 'config.json'
    config.write_text(json.dumps({'root': str(tmp_path)}))
    monkeypatch.setenv('TIMESCALE_CONN', 'postgresql+asyncpg://webnmap_load@/webnmap_load_test?host=/tmp/other/socket')
    with pytest.raises(ValueError, match='does not belong'):
        serve(config)
