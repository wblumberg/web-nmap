"""Exercise binary delivery through the real FastAPI routes without a database."""
from pathlib import Path
from unittest.mock import AsyncMock
import asyncio

import httpx
import numpy as np
import pytest
from fastapi import FastAPI

from backend.api.routers import gridded
from backend.api.readers.base import GridInfo, GriddedResult
from wxdata_pb2 import GridResponse


@pytest.fixture
def binary_api(monkeypatch):
    source = type('Source', (), {'variable_map': {'temperature': 't2m'},
        'get_path': AsyncMock(return_value=Path('/tmp/protobuf-test.zarr'))})()
    reader = type('Reader', (), {'read_gridded': AsyncMock(return_value=[
        GriddedResult(variable='temperature', units='K', valid_time='2026-12-03T00:00:00Z', fill_value=-32768,
            grid=GridInfo(grid_type='plate_carree', ni=2, nj=2,
                lon_min=-100, lon_max=-99, lat_min=35, lat_max=36),
            data=np.array([270, np.nan, 290, 300], dtype=np.float32)),
    ])})()
    monkeypatch.setattr(gridded, 'get_source', lambda _: source)
    monkeypatch.setattr(gridded, 'get_reader', lambda _: reader)
    gridded.grid_cache.clear()
    app = FastAPI()
    app.include_router(gridded.router, prefix='/api/v1/gridded')
    class Client:
        def get(self, url, **kwargs):
            async def request():
                async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                        base_url='http://test') as client:
                    return await client.get(url, **kwargs)
            return asyncio.run(request())
    yield Client(), reader
    gridded.grid_cache.clear()


@pytest.mark.parametrize('endpoint,query', [
    ('field', 'key=20261203_0000'),
    ('forecast', 'cycle=2026120300&fhr=6'),
])
def test_binary_routes_and_cached_response(binary_api, endpoint, query):
    client, reader = binary_api
    url = f'/api/v1/gridded/TEST/{endpoint}?variables=temperature&{query}'
    response = client.get(url, headers={'Accept': 'application/x-protobuf'})
    assert response.status_code == 200
    assert response.headers['content-type'] == 'application/x-protobuf'
    assert 'Accept' in response.headers['vary']
    decoded = GridResponse.FromString(response.content)
    field = decoded.fields['temperature']
    assert field.grid.ni == 2 and field.grid.nj == 2
    np.testing.assert_equal(np.frombuffer(field.data, dtype='<f4'), [270, np.nan, 290, 300])
    if endpoint == 'forecast':
        assert decoded.fhr == 6 and decoded.cycle == '2026120300'
    cached = client.get(url, headers={'Accept': 'application/x-protobuf'})
    assert cached.content == response.content
    assert reader.read_gridded.await_count == 1
    not_modified = client.get(url, headers={'Accept': 'application/x-protobuf',
        'If-None-Match': response.headers['etag']})
    assert not_modified.status_code == 304
    assert 'Accept' in not_modified.headers['vary']


@pytest.mark.parametrize('dtype', ['float16', 'float32'])
def test_float_payload_preserves_missing_values_and_byte_order(dtype):
    raw = gridded._pack_data(np.array([1, np.nan, -5], dtype='>f4'), dtype)
    np.testing.assert_equal(np.frombuffer(raw, dtype='<f2' if dtype == 'float16' else '<f4'), [1, np.nan, -5])


def test_json_remains_available(binary_api):
    client, reader = binary_api
    reader.read_gridded.return_value[0].data = np.array([270, 280, 290, 300], dtype=np.float32)
    response = client.get('/api/v1/gridded/TEST/field?variables=temperature&key=20261203_0000',
        headers={'Accept': 'application/json'})
    assert response.status_code == 200
    assert response.json()['fields']['temperature']['data'] == [270, 280, 290, 300]
    assert 'Accept' in response.headers['vary']
    binary = client.get('/api/v1/gridded/TEST/field?variables=temperature&key=20261203_0000',
        headers={'Accept': 'application/x-protobuf', 'If-None-Match': response.headers['etag']})
    assert binary.status_code == 200
    assert binary.headers['etag'] != response.headers['etag']
