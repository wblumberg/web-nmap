"""Incremental local forecast publication and catalog inventory."""
import asyncio
import copy
import numpy as np
import pytest
import xarray as xr
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.ingest_pipelines.forecasts.dynamical.dynamical_forecasts import (
    process_dataset, publish, publish_incremental, select_forecast,
)
from backend.api.sources.dynamical_forecasts import make_dynamical_sources


def recipe(source='DYNAMICAL_IFS_ENS'):
    return {
        'dataset_id': 'test', 'source_id': source, 'label': 'Test forecast',
        'mode': 'ensemble', 'product_suite': 'requested-v1',
        'cycle': '2026-11-10T00:00:00Z', 'bbox': [-100, 30, -99, 31],
        'lead_hours': [0, 6, 12], 'minimum_valid_fraction': 0.5,
        'variables': {'temperature': {'source': 'temperature', 'statistics': ['mean']}},
    }


def output(config, missing=()):
    values = np.ones((1, 2, 3, 2, 2), dtype='float32') * 5
    for index in missing:
        values[:, :, index, :, :] = np.nan
    ds = xr.Dataset(
        {'temperature': (('init_time', 'ensemble_member', 'lead_time', 'latitude', 'longitude'), values)},
        coords={'init_time': [np.datetime64('2026-11-10')], 'ensemble_member': [0, 1],
                'lead_time': np.array([0, 6, 12], dtype='timedelta64[h]'),
                'latitude': [30., 31.], 'longitude': [-100., -99.]},
    )
    selected, cycle = select_forecast(ds, config)
    return process_dataset(selected, cycle, config)


def test_incremental_publication_and_catalog_progress(tmp_path):
    config = recipe()
    publish_incremental(output(config, missing=(1, 2)), config, tmp_path)
    source = make_dynamical_sources(tmp_path)[config['source_id']]
    assert source.source_type == 'MODEL_ENS'
    assert source.product_suite == 'requested-v1'
    assert source.forecast_hours('2026111000', ['temperature_mean']) == [0]
    original = asyncio.run(source.resolve_forecast('2026111000', 0, 'temperature_mean'))
    assert source.cycle_inventory('2026111000', ['temperature_mean'])['local_progress'] == {
        'available': 1, 'expected': 3,
    }
    manifest_before = (original / 'webnmap.json').read_bytes()

    publish_incremental(output(config, missing=(2,)), config, tmp_path)
    assert source.forecast_hours('2026111000', ['temperature_mean']) == [0, 6]
    assert (original / 'webnmap.json').read_bytes() == manifest_before
    assert source.cycle_inventory('2026111000', ['temperature_mean'])['local_progress'] == {
        'available': 2, 'expected': 3,
    }
    publish_incremental(output(config), config, tmp_path)
    assert source.forecast_hours('2026111000', ['temperature_mean']) == [0, 6, 12]
    assert source.cycle_inventory('2026111000', ['temperature_mean'])['local_progress'] == {
        'available': 3, 'expected': 3,
    }
    assert len(list(original.parent.glob('*.zarr'))) == 3
    with pytest.raises(ValueError, match='incremental cycle'):
        publish(output(config), config, tmp_path)
    changed = copy.deepcopy(config)
    changed['minimum_valid_fraction'] = 1
    with pytest.raises(ValueError, match='another configuration'):
        publish_incremental(output(changed), changed, tmp_path)


def test_declared_initial_gap_is_product_specific(tmp_path):
    config = recipe('DYNAMICAL_RRFS84')
    config['variables']['temperature']['allow_missing_initialization'] = True
    publish_incremental(output(config, missing=(0, 2)), config, tmp_path)
    source = make_dynamical_sources(tmp_path)['DYNAMICAL_RRFS']
    assert source.forecast_hours('2026111000', ['temperature_mean']) == [6]
    assert source.cycle_inventory('2026111000', ['temperature_mean'])['local_progress'] == {
        'available': 1, 'expected': 2,
    }
    assert asyncio.run(source.resolve_forecast('2026111000', 0, 'temperature_mean')) is None


def test_cycles_endpoint_and_chunk_delivery(tmp_path, monkeypatch):
    from backend.api.routers import catalog, zarr_frame_bundle, zarr_proxy
    from backend.api.sources import registry
    config = recipe()
    publish_incremental(output(config, missing=(1, 2)), config, tmp_path)
    sources = make_dynamical_sources(tmp_path)
    monkeypatch.setattr(registry, 'SOURCES', sources)
    monkeypatch.setattr(catalog, 'SOURCES', sources)
    monkeypatch.setattr(catalog, 'get_source', lambda key: sources[key])
    monkeypatch.setattr(zarr_proxy, 'get_source', lambda key: sources[key])
    monkeypatch.setattr(zarr_frame_bundle, 'get_source', lambda key: sources[key])
    app = FastAPI()
    app.include_router(catalog.router, prefix='/catalog')
    app.include_router(zarr_frame_bundle.router, prefix='/zarr')
    app.include_router(zarr_proxy.router, prefix='/zarr')
    with TestClient(app) as client:
        response = client.get('/catalog/DYNAMICAL_IFS_ENS/cycles?variables=temperature_mean')
        assert response.status_code == 200
        assert response.json()['cycles'][0]['local_progress'] == {'available': 1, 'expected': 3}
        assert client.get('/zarr/DYNAMICAL_IFS_ENS/2026111000/fhr/0/temperature_mean/0.0').status_code == 200
        assert client.get('/zarr/DYNAMICAL_IFS_ENS/2026111000/fhr/6/temperature_mean/0.0').status_code == 404
        bundle = client.get('/zarr/DYNAMICAL_IFS_ENS/2026111000/frame/0?variables=temperature_mean')
        assert bundle.status_code == 200 and bundle.content.startswith(b'WNFB')
        assert client.get('/zarr/DYNAMICAL_IFS_ENS/2026111000/frame/6?variables=temperature_mean').status_code == 404


def test_no_complete_leads_is_reported(tmp_path):
    config = recipe()
    with pytest.raises(ValueError, match='no forecast hours'):
        publish_incremental(output(config, missing=(0, 1, 2)), config, tmp_path)
    assert not list(tmp_path.rglob('*.zarr'))


def test_incremental_size_guard_applies_to_entire_cycle(tmp_path):
    config = recipe()
    config['max_output_gib'] = 1e-12
    with pytest.raises(ValueError, match='output estimate'):
        publish_incremental(output(config), config, tmp_path)


def test_fractional_hours_use_exact_immutable_paths(tmp_path):
    config = recipe('DYNAMICAL_RRFS_SUBHOURLY')
    field = output(config).assign_coords(time=[.25, .5, .75])
    field.time.attrs['units'] = 'hours since 2026-11-10 00:00:00'
    config['lead_hours'] = [.25, .5, .75]
    publish_incremental(field, config, tmp_path)
    source = make_dynamical_sources(tmp_path)['DYNAMICAL_RRFS']
    assert source.forecast_hours('2026111000', ['temperature_mean']) == [.25, .5, .75]
    path = asyncio.run(source.resolve_forecast('2026111000', .25, 'temperature_mean'))
    assert path.name == '2026111000_f900.zarr'


@pytest.mark.parametrize(('source_id', 'source_type'), [
    ('DYNAMICAL_GFS', 'MODEL_DET'),
    ('DYNAMICAL_GEFS050', 'MODEL_ENS'),
])
def test_gfs_and_gefs_incremental_source_discovery(tmp_path, source_id, source_type):
    config = recipe(source_id)
    if source_type == 'MODEL_DET':
        config['mode'] = 'deterministic'
        config['variables']['temperature']['statistics'] = ['identity']
        ds = output(recipe())
        ds = ds.rename({'temperature_mean': 'temperature'})
        ds.attrs['products'] = {'temperature': {'units': '1'}}
        ds.attrs['selected_member_count'] = 0
    else:
        ds = output(config)
    publish_incremental(ds, config, tmp_path)
    source = make_dynamical_sources(tmp_path)[source_id]
    assert source.source_type == source_type
    assert source.cycle_inventory('2026111000')['local_progress'] == {'available': 3, 'expected': 3}
    assert asyncio.run(source.resolve_forecast('2026111000', 6)) is not None
