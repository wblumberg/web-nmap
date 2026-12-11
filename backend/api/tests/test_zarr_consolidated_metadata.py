"""Native metadata consolidation must match individual proxy responses."""
import json
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient
import numpy as np
import pytest
import zarr

from backend.api.routers import zarr_proxy


@pytest.fixture
def delivery(tmp_path, monkeypatch):
    async def get_path(key):
        return tmp_path
    monkeypatch.setattr(zarr_proxy, 'get_source', lambda source: SimpleNamespace(zarr_transport=True, get_path=get_path))
    app = FastAPI()
    app.include_router(zarr_proxy.router, prefix='/api/v1/zarr')
    with TestClient(app) as client:
        yield tmp_path, client, '/api/v1/zarr/TEST/revision'


def test_native_index_and_chunk_bytes_are_served_verbatim(delivery):
    path, client, base = delivery
    group = zarr.open_group(str(path), mode='w')
    group.attrs['revision'] = 'immutable'
    for name in ('ml_cape', 'ml_cinh'):
        arr = group.create_dataset(name, data=np.arange(4, dtype='int16').reshape(2, 2), chunks=(2, 2))
        arr.attrs['units'] = 'J kg-1'
    zarr.consolidate_metadata(str(path))
    response = client.get(base + '/.zmetadata')
    assert response.status_code == 200
    assert response.content == (path / '.zmetadata').read_bytes()
    assert response.headers['content-type'] == 'application/json'
    for name in ('ml_cape', 'ml_cinh'):
        for leaf in ('.zarray', '.zattrs'):
            assert response.json()['metadata'][f'{name}/{leaf}'] == client.get(f'{base}/{name}/{leaf}').json()
        assert client.get(f'{base}/{name}/0.0').content == (path / name / '0.0').read_bytes()


def test_missing_index_is_retryable(delivery):
    _, client, base = delivery
    response = client.get(base + '/.zmetadata')
    assert response.status_code == 404
    assert response.headers['cache-control'] == 'no-store'


def test_index_symlink_cannot_escape_the_store(delivery, tmp_path):
    path, client, base = delivery
    outside = path.parent / (path.name + '-outside.json')
    outside.write_text('{}')
    (path / '.zmetadata').symlink_to(outside)
    assert client.get(base + '/.zmetadata').status_code == 400


def test_v3_index_matches_the_existing_v2_compatibility_metadata(delivery):
    path, client, base = delivery
    (path / 'zarr.json').write_text(json.dumps({'zarr_format': 3, 'node_type': 'group',
        'attributes': {'grid_type': 'lambert_conformal'},
        'consolidated_metadata': {'kind': 'inline', 'metadata': {'ml_cape': {
            'zarr_format': 3, 'node_type': 'array', 'shape': [2, 2], 'data_type': 'int16',
            'chunk_grid': {'configuration': {'chunk_shape': [2, 2]}}, 'fill_value': -1,
            'attributes': {'units': 'J kg-1'},
            'codecs': [{'name': 'blosc', 'configuration': {'cname': 'zstd', 'clevel': 3, 'shuffle': 'shuffle'}}],
        }}}}))
    response = client.get(base + '/.zmetadata')
    assert response.status_code == 200
    metadata = response.json()['metadata']
    for leaf in ('.zattrs', '.zgroup', 'ml_cape/.zarray', 'ml_cape/.zattrs'):
        assert metadata[leaf] == client.get(base + '/' + leaf).json()


def test_virtual_forecast_does_not_expose_a_native_3d_index(delivery):
    path, client, _ = delivery
    group = zarr.open_group(str(path), mode='w')
    times = group.create_dataset('time', data=np.array([0, 1], dtype='float64'))
    times.attrs['units'] = 'hours since 2026-11-29 00:00:00'
    arr = group.create_dataset('field', data=np.ones((2, 2, 2)), chunks=(1, 2, 2))
    arr.attrs['_ARRAY_DIMENSIONS'] = ['time', 'lat', 'lon']
    zarr.consolidate_metadata(str(path))
    base = '/api/v1/zarr/TEST/2026112900/fhr/1'
    assert client.get(base + '/.zmetadata').status_code == 404
    assert client.get(base + '/field/.zarray').json()['shape'] == [2, 2]
