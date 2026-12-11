"""Regional source recipes, projected grid alignment, and 15-minute transport."""
import asyncio
import json
from pathlib import Path

import numpy as np
import pytest
import xarray as xr
from pyproj import CRS, Transformer

from backend.ingest_pipelines.forecasts.dynamical.regional_product_catalog import MODELS, build_suite
from backend.ingest_pipelines.forecasts.dynamical.dynamical_forecasts import (
    select_forecast, process_dataset, publish, resolve_lead_hours, grid_definition, load_config,
    IncompleteCycleError,
)
from backend.ingest_pipelines.forecasts.dynamical.forecast_diagnostics import ForecastResolver
from backend.api.readers.zarr_reader import ZarrReader
from backend.api.sources.dynamical_forecasts import make_dynamical_sources


def native_dataset():
    crs = CRS.from_proj4('+proj=lcc +lat_0=38.5 +lon_0=-97.5 +lat_1=38.5 +lat_2=38.5 +R=6371229 +units=m')
    values = np.arange(36, dtype='float32').reshape(1, 4, 3, 3)
    ds = xr.Dataset({'temperature_2m': (('init_time','lead_time','y','x'), values)}, coords={
        'init_time': [np.datetime64('2026-11-12')],
        'lead_time': np.array([15,30,45,60],dtype='timedelta64[m]'),
        'x': [-3000.,0.,3000.], 'y': [3000.,0.,-3000.]})
    for axis in ('x','y'): ds[axis].attrs['units'] = 'm'
    ds['spatial_ref'] = xr.DataArray(0, attrs=crs.to_cf())
    ds.temperature_2m.attrs['units'] = 'degree_Celsius'
    return ds


def config():
    c,_ = build_suite('rrfs_subhourly')
    c.update(cycle='2026-11-12T00:00:00Z',bbox=[-100,35,-95,40])
    c['variables'] = {'temperature_2m':c['variables']['temperature_2m']}
    return c


def test_fractional_leads_native_orientation_and_projection():
    remote = native_dataset(); c = resolve_lead_hours(remote,config())
    assert c['lead_hours'] == [.25,.5,.75,1]
    selected,cycle = select_forecast(remote,c)
    out = process_dataset(selected,cycle,c)
    np.testing.assert_array_equal(out.temperature_2m[0],remote.temperature_2m[0,0,::-1,:])
    assert out.lat.attrs['units'] == 'm'
    assert out.attrs['grid_type'] == 'lambert'
    grid = grid_definition(selected)
    assert grid['dx'] == grid['dy'] == 3
    assert grid['proj_params']['a'] == grid['proj_params']['b'] == 6371229
    inverse = Transformer.from_crs(CRS.from_wkt(grid['spatial_ref']), 'EPSG:4326',always_xy=True)
    assert (grid['lon_min'],grid['lat_min']) == pytest.approx(inverse.transform(-3000,-3000))
    assert grid['proj_params']['x_last'] - grid['proj_params']['x_first'] == 6000
    with pytest.raises(ValueError,match='unavailable'):
        select_forecast(remote,{**c,'lead_hours':[.1]})


def test_fractional_publish_reader_catalog_and_proxy(tmp_path):
    from backend.api.routers.zarr_proxy import _load_time_coord, _fhr_to_tindex
    from backend.api.routers.timematch import _list_times_with_fhrs
    from backend.api.routers.catalog import _infer_fhrs_for_cycle
    # Verify public source discovery and the same helpers used by HTTP endpoints.
    c = resolve_lead_hours(native_dataset(),config())
    selected,cycle = select_forecast(native_dataset(),c)
    path = publish(process_dataset(selected,cycle,c),c,tmp_path)
    reader = ZarrReader()
    assert asyncio.run(reader.list_forecast_hours(path)) == [.25,.5,.75,1]
    assert _load_time_coord(str(path))[0] == [.25,.5,.75,1]
    assert _fhr_to_tindex(str(path),.75) == 2
    src = make_dynamical_sources(tmp_path)['DYNAMICAL_RRFS']
    entries = asyncio.run(src.list_times())
    assert asyncio.run(_infer_fhrs_for_cycle(src,'2026111200',entries)) == [.25,.5,.75,1]
    expanded = asyncio.run(_list_times_with_fhrs(src))
    assert [t.fhr for t in expanded] == [.25,.5,.75,1]
    assert [t.valid_time.minute for t in expanded] == [15,30,45,0]
    assert len({t.key for t in expanded}) == 4
    grid = asyncio.run(reader.read_grid_info(path))
    assert grid.grid_type == 'lambert' and grid.proj_params['x_last'] == 3000
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from unittest.mock import patch
    from backend.api.routers import zarr_proxy
    app = FastAPI()
    app.include_router(zarr_proxy.router)
    with patch.object(zarr_proxy, 'get_source', return_value=src), TestClient(app) as client:
        prefix = zarr_proxy.router.prefix
        url = f'{prefix}/{src.source_id}/2026111200/fhr'
        first = client.get(url+'/0.25/temperature_2m/0.0')
        second = client.get(url+'/0.5/temperature_2m/0.0')
        assert first.status_code == second.status_code == 200
        assert first.content != second.content
    manifest=json.loads((path/'webnmap.json').read_text())
    assert manifest['lead_hours'] == [.25,.5,.75,1]


def test_catalog_preserves_parcels_species_and_unavailable_layers():
    for model in ('hrrr48','hrrr18','rrfs84','rrfs18'):
        c,_=build_suite(model)
        assert c['variables']['most_unstable_cape']['source'].endswith('255_0mb')
        assert c['variables']['mixed_layer_cape']['source'].endswith('90_0mb')
    hrrr,_=build_suite('hrrr48'); rrfs,_=build_suite('rrfs84'); sub,_=build_suite('rrfs_subhourly')
    assert 'minimum_updraft_helicity_0_2km' in hrrr['variables']
    for absent in ('shear_0_1km_u','shear_0_1km_v','maximum_updraft_helicity_0_2km','minimum_updraft_helicity_0_2km','smoke_mass_density_8m'):
        assert absent not in rrfs['variables'] and absent in rrfs['unavailable_products']
    assert rrfs['variables']['organic_matter_8m']['source'].endswith('particulate_organic_matter_dry_below_2p5um')
    assert sub['variables']['relative_humidity_2m']['derive'] == 'relative_humidity'
    assert 'surface_cape' not in sub['variables'] and 'surface_cape' in sub['unavailable_products']
    for model in MODELS:
        c,displays=build_suite(model)
        assert {field for d in displays for field in d['fields']} == set(c['variables'])
        assert all(not d['ensemble_tags'] for d in displays)
        checked=Path(__file__).resolve().parents[3]/'settings/field_recipes/dynamical_org/operational'/f'{model}_conus.yaml'
        assert load_config(checked) == c


def test_rrfs_18_hour_configuration_uses_native_dataset_and_shared_catalog():
    short, displays = build_suite('rrfs18')
    long, _ = build_suite('rrfs84')
    assert short['dataset_id'] == 'noaa-rrfs-forecast-18-hour-virtual'
    assert short['source_id'] == 'DYNAMICAL_RRFS18'
    assert short['lead_hours'] == 'all'
    assert short['variables'] == long['variables']
    assert all(item['available_for'] == ['DYNAMICAL_RRFS18'] for item in displays)
    preview = Path(__file__).resolve().parents[3] / 'settings/field_recipes/dynamical_org/previews/full_suites/rrfs18_conus.yaml'
    assert load_config(preview)['lead_hours'] == [0, 1, 2]


def test_historical_smoke_encoding_is_corrected_before_display_scaling():
    remote=native_dataset().rename({'temperature_2m':'mass_density_8m'})
    remote.mass_density_8m.attrs['units']='kg m-3'
    c=config(); c=resolve_lead_hours(remote,c)
    descriptor=build_suite('hrrr48')[0]['variables']['smoke_mass_density_8m']
    for date, factor in [('2021-12-21T13',1e-9),('2021-12-21T14',1)]:
        remote=remote.assign_coords(init_time=[np.datetime64(date)])
        resolver=ForecastResolver(remote,c,np.datetime64(date),None,select_forecast)
        actual=resolver.source(descriptor).compute()
        np.testing.assert_allclose(actual,remote.mass_density_8m[0, :, ::-1, :]*factor)


@pytest.mark.parametrize('model', ['hrrr18', 'hrrr48'])
@pytest.mark.parametrize('missing', [[0], [1], [0, 1], [0, 1, 2]])
def test_hrrr_aerosol_preview_allows_only_initialization_gap(tmp_path, model, missing):
    c, _ = build_suite(model)
    c.update(cycle='2026-11-12T00:00:00Z', bbox=[-100,35,-95,40], lead_hours=[0,1,2])
    c['variables'] = {name: c['variables'][name]
                      for name in ('temperature_2m', 'aerosol_optical_thickness')}
    remote = native_dataset().isel(lead_time=slice(0,3)).assign_coords(
        lead_time=np.array([0,1,2], dtype='timedelta64[h]'))
    aerosol = xr.ones_like(remote.temperature_2m) * .25
    aerosol.attrs['units'] = '1'
    aerosol.values[:, missing, :, :] = np.nan
    remote['aerosol_optical_thickness_atmosphere'] = aerosol
    selected, cycle = select_forecast(remote,c)
    resolver = ForecastResolver(remote,c,cycle,None,select_forecast)
    resolved, effective, _ = resolver.prepare(selected)
    output = process_dataset(resolved,cycle,effective)
    if missing != [0]:
        with pytest.raises(IncompleteCycleError, match='aerosol_optical_thickness'):
            publish(output,c,tmp_path)
        assert not list(tmp_path.glob('*/*.zarr'))
        return
    path = publish(output,c,tmp_path)
    manifest = json.loads((path/'webnmap.json').read_text())
    assert manifest['unavailable_lead_hours'] == {'aerosol_optical_thickness':[0]}
    with xr.open_zarr(path, chunks=None, decode_times=False) as stored:
        assert stored.time.values.tolist() == [0,1,2]
        assert np.isnan(stored.aerosol_optical_thickness[0]).all()
        np.testing.assert_allclose(stored.aerosol_optical_thickness[1:], .25)
        assert np.isfinite(stored.temperature_2m[0]).all()
    assert not c['variables']['temperature_2m'].get('allow_missing_initialization')


@pytest.mark.parametrize('model', ['hrrr18','rrfs84'])
def test_pressure_level_composites_resolve_native_grid_inputs(model):
    c, displays = build_suite(model)
    composites = [d for d in displays if d['style']=='upper_air']
    required = {field for d in composites for field in d['fields']}
    c['variables'] = {name:c['variables'][name] for name in required}
    c.update(cycle='2026-11-12T00:00:00Z',bbox=[-100,35,-95,40],lead_hours=[.25,.5])
    root = native_dataset()
    pressure = xr.Dataset(coords={**root.coords,'pressure_level':[850,700,500,300]})
    pressure['spatial_ref'] = root.spatial_ref
    template = xr.ones_like(root.temperature_2m).expand_dims(pressure_level=[850,700,500,300])
    for name, units, value in [('geopotential_height','m',5400),('temperature','degree_Celsius',-10),
                              ('relative_humidity','percent',75),('wind_u','m s-1',3),('wind_v','m s-1',4)]:
        pressure[name] = template * value
        pressure[name].attrs['units'] = units
    selected,cycle = select_forecast(root,c)
    resolver = ForecastResolver(root,c,cycle,lambda cfg:pressure,select_forecast)
    resolved,effective,missing = resolver.prepare(selected)
    assert missing == c.get('unavailable_products', {})
    output = process_dataset(resolved,cycle,effective)
    for level in (850,700,500):
        np.testing.assert_allclose(output[f'temperature_{level}hpa'], -10)
        np.testing.assert_allclose(output[f'relative_humidity_{level}hpa'], 75)
    assert {d['height_interval'] for d in composites if d['pressure_level'] in (850,700)} == {30}
    assert next(d for d in composites if d['pressure_level']==500)['height_interval'] == 60
    assert all(d['wind_relative_to']=='grid' for d in composites)
    assert all(d['temperature_interval']==5 for d in composites)
    for recipe in c['variables'].values():
        assert recipe['group']=='pressure_level'
        assert recipe['selectors']['pressure_level'] in (850,700,500,300)


def test_subhourly_rrfs_does_not_advertise_unpublished_pressure_inputs():
    c, displays = build_suite('rrfs_subhourly')
    assert not any(d['style']=='upper_air' for d in displays)
    assert not any(v.get('group')=='pressure_level' for v in c['variables'].values())
