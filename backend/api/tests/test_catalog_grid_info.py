"""Grid-info lookup must not trigger redundant inventory scans."""
from pathlib import Path
from unittest.mock import AsyncMock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.api.readers.base import GridInfo
from backend.api.routers import catalog
from backend.api.sources.types.raster_source import RasterSource


def make_source(root):
    return RasterSource('GRID_INFO_TEST','Grid test',root,'*.zarr',
        r'data_(?P<year>\d{4})(?P<month>\d{2})(?P<day>\d{2})_(?P<hour>\d{2})(?P<minute>\d{2})\.zarr')


def make_app():
    app = FastAPI()
    app.include_router(catalog.router, prefix='/catalog')
    return app


def test_latest_grid_uses_one_shared_inventory(tmp_path):
    (tmp_path/'data_20261130_0100.zarr').mkdir()
    (tmp_path/'data_20261130_0200.zarr').mkdir()
    source = make_source(tmp_path)
    reader = AsyncMock()
    reader.read_grid_info.return_value = GridInfo(grid_type='plate_carree',ni=2,nj=2)
    with patch.object(catalog,'get_source',return_value=source), \
         patch('backend.api.readers.get_reader',return_value=reader), \
         patch.object(source,'_list_times_sync',wraps=source._list_times_sync) as scan, \
         TestClient(make_app()) as client:
        for _ in range(2):
            response = client.get('/catalog/GRID_INFO_TEST/grid_info')
            assert response.status_code == 200
            assert response.json()['key'] == '20261130_0200'
        assert scan.call_count == 1
        assert source.inventory_snapshot_status()['entries'] == 2


def test_explicit_grid_key_does_not_prefetch_inventory(tmp_path):
    source = make_source(tmp_path)
    source.get_path = AsyncMock(return_value=tmp_path/'data_20261130_0200.zarr')
    source.list_times = AsyncMock(side_effect=AssertionError('unnecessary inventory'))
    reader = AsyncMock()
    reader.read_grid_info.return_value = GridInfo(grid_type='plate_carree',ni=2,nj=2)
    with patch.object(catalog,'get_source',return_value=source), \
         patch('backend.api.readers.get_reader',return_value=reader), \
         TestClient(make_app()) as client:
        response = client.get('/catalog/GRID_INFO_TEST/grid_info?key=20261130_0200')
        assert response.status_code == 200
        source.list_times.assert_not_awaited()
