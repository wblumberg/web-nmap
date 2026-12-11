"""SPC analysis validation, atomic publication, revision inventory and transport."""
import asyncio
from datetime import datetime, timezone
import json
from pathlib import Path
from unittest.mock import patch

from netCDF4 import Dataset
import numpy as np
import pytest
import zarr

from backend.weather_definitions.sfcoa_hrrr import FIELDS, SURFACE_FIELDS, ISOBARIC_FIELDS, ISOBARIC_LEVELS_PA, ISOBARIC_VARIABLES, WIND_FIELDS, DIAGNOSTIC_FIELDS
from backend.ingest_pipelines.analyses.sfcoa_hrrr.run import ingest, fetch_recent, SCHEMA_VERSION
from backend.api.sources.sfcoa_hrrr import SfcoaHrrrSource
from backend.api.readers.zarr_reader import ZarrReader


def sample(root, revision='firstguess', hour=13, shape=(3, 4), field_specs=None):
    ny, nx = shape
    values = np.arange(ny * nx, dtype='float32').reshape(ny, nx)
    path = root / f'spc_post.t{hour:02d}z.sfcoa_hrrr.{revision}.nc'
    with Dataset(path, 'w') as ds:
        for name, size in [('valid_time', 1), ('y', ny), ('x', nx)]:
            ds.createDimension(name, size)
        time = ds.createVariable('valid_time', 'f8', ('valid_time',))
        time.units = 'hours since 2026-11-14 00:00:00 UTC'
        time[:] = [hour]
        for name, coordinates in [('x', np.arange(nx) * 3000 - 3000), ('y', np.arange(ny) * 3000 - 3000)]:
            axis = ds.createVariable(name, 'f4', (name,)); axis.units='m'; axis[:]=coordinates
        projection = ds.createVariable('Lambert_Conformal', 'i4')
        projection.setncatts({'grid_mapping_name':'lambert_conformal_conic',
            'standard_parallel':[38.5,38.5], 'longitude_of_central_meridian':-97.5,
            'latitude_of_projection_origin':38.5, 'earth_radius':6371229.})
        ds.createDimension('isobaric', 5)
        pressure = ds.createVariable('isobaric', 'f8', ('isobaric',))
        pressure.units = 'Pa'
        pressure[:] = list(reversed(ISOBARIC_LEVELS_PA))
        for name, (units, label) in ISOBARIC_VARIABLES.items():
            field = ds.createVariable(name, 'f4', ('valid_time', 'isobaric', 'y', 'x'), fill_value=np.nan)
            field.units = units
            field.grid_mapping = 'Lambert_Conformal'
            for i, level in enumerate(pressure[:]):
                field[0, i] = level / 100 + values
        ds['uwin'][0, 0, 0, 0] = np.nan
        for name, spec in (field_specs or {**SURFACE_FIELDS, **WIND_FIELDS, **DIAGNOSTIC_FIELDS}).items():
            field=ds.createVariable(name,'f4',('valid_time','y','x'),fill_value=np.nan)
            field.units=spec['units']; field.grid_mapping='Lambert_Conformal'
            if spec.get('standard_name'): field.standard_name = spec['standard_name']
            field[:]=values[None, :, :]
        ds['ml_cinh'][:]=-values[None, :, :]
        ds['ml_cape'][0,0,0]=np.nan
    return path


def test_native_values_units_grid_and_idempotence(tmp_path):
    source = sample(tmp_path)
    output = tmp_path/'output'
    plan = ingest(source, output, dry_run=True)
    assert plan['revision']=='firstguess' and not output.exists()
    published = ingest(source, output)
    assert ingest(source,output)==published
    store=zarr.open_group(str(published), mode='r')
    assert store.attrs['proj_params']['a']==6371229
    assert store.attrs['ni']==4 and store.attrs['nj']==3
    assert store['ml_cape'].dtype==np.dtype('float16')
    assert all(store[name].chunks == store[name].shape for name in FIELDS)
    assert np.isnan(store['ml_cape'][0,0])
    np.testing.assert_array_equal(store['ml_cinh'][:], -np.arange(12).reshape(3,4))
    assert store['ml_cinh'].attrs['units']=='J kg-1'
    assert store.attrs['valid_time']=='2026-11-14T13:00:00Z'
    grid=asyncio.run(ZarrReader().read_grid_info(published))
    assert grid.grid_type=='lambert' and grid.proj_params['x_last']==6000
    assert len(list(output.glob('*.zarr')))==1


def test_ingest_byte_counts_include_only_new_published_output(tmp_path, monkeypatch):
    from backend.ingest_pipelines.common import telemetry
    metrics = tmp_path / 'metrics.json'
    monkeypatch.setenv('WEBNMAP_INGEST_METRICS', str(metrics))
    source = sample(tmp_path)
    published = ingest(source, tmp_path / 'output')
    expected = sum(p.stat().st_size for p in published.rglob('*') if p.is_file())
    value = telemetry.metrics(metrics)
    assert value['input_bytes'] == source.stat().st_size and value['output_bytes'] == expected
    assert value['new_data_units'] == 1 and value['work_seconds'] > 0
    assert ingest(source, tmp_path / 'output') == published
    after = telemetry.metrics(metrics)
    assert after['input_bytes'] == 2 * source.stat().st_size and after['output_bytes'] == expected
    assert after['new_data_units'] == 1 and after['work_seconds'] == value['work_seconds']


def test_final_wins_one_slot_and_old_urls_stay_readable(tmp_path):
    output=tmp_path/'output'; src=SfcoaHrrrSource(output)
    first=ingest(sample(tmp_path),output)
    initial=asyncio.run(src.list_times()); assert len(initial)==1
    firstkey=initial[0].key
    final=ingest(sample(tmp_path,'final'),output)
    # Even a later firstguess correction cannot supersede final.
    path=sample(tmp_path)
    with Dataset(path,'a') as ds: ds['ml_cape'][0,1,1]=1234
    ingest(path,output)
    frames=asyncio.run(src.list_times())
    assert len(frames)==1 and '_final_' in frames[0].key
    assert asyncio.run(src.get_path(firstkey))==first
    assert asyncio.run(src.get_path('20261114_1300'))==final
    assert asyncio.run(src.get_path('../../outside')) is None
    assert src.key_for_path(first) is None
    assert asyncio.run(src.list_times(after=datetime(2026,11,14,14,tzinfo=timezone.utc)))==[]


@pytest.mark.parametrize('failure',['units','hour','grid','infinite'])
def test_invalid_inputs_never_publish(tmp_path,failure):
    path=sample(tmp_path)
    with Dataset(path,'a') as ds:
        if failure=='units': ds['ml_cape'].units='K'
        elif failure=='hour': ds['valid_time'][:]=[12]
        elif failure=='grid': ds['x'][1]=500
        elif failure=='infinite': ds['ml_cape'][0,1,1]=np.inf
    with pytest.raises(ValueError): ingest(path,tmp_path/'output')
    assert not list((tmp_path/'output').glob('*.zarr'))
    assert not list((tmp_path/'output').glob('.sfcoa-*'))


def test_failed_consolidation_is_invisible(tmp_path):
    path=sample(tmp_path); output=tmp_path/'output'
    with patch('backend.ingest_pipelines.analyses.sfcoa_hrrr.run.zarr.consolidate_metadata',side_effect=RuntimeError('disk failure')):
        with pytest.raises(RuntimeError): ingest(path,output)
    assert asyncio.run(SfcoaHrrrSource(output).list_times())==[]
    assert not list(output.glob('.sfcoa-*'))


def test_fetch_uses_utc_date_final_first_and_retries_final(tmp_path):
    from backend.ingest_pipelines.analyses.sfcoa_hrrr import run
    output=tmp_path/'output'
    requests=[]
    class Response:
        def __init__(self,url): self.status_code=404 if '.final.' in url else 200
        def __enter__(self): return self
        def __exit__(self,*args): pass
        def raise_for_status(self): pass
        def iter_content(self,**kw): yield b'netcdf'
    class Session:
        def __enter__(self): return self
        def __exit__(self,*args): pass
        def get(self,url,**kw): requests.append(url); return Response(url)
    now=datetime(2026,11,14,0,tzinfo=timezone.utc)
    with patch.object(run.requests,'Session',Session), patch.object(run,'ingest',return_value=Path('published')) as publish:
        result=fetch_recent(output,2,now=now)
        assert len(result)==2
        assert requests[0].endswith('spc_post.20261114/sfcoa-hrrr/spc_post.t00z.sfcoa_hrrr.final.nc')
        assert requests[1].endswith('.firstguess.nc')
        assert '/spc_post.20261113/' in requests[2]
        assert publish.call_args_list[1].kwargs['expected_time'].day==13
    existing = output/'sfcoa_hrrr_20261114_0000_firstguess_0123456789abcdef.zarr'
    existing.mkdir()
    (existing/'.zmetadata').write_text('{}')
    (existing/'.zattrs').write_text(json.dumps({'schema_version': SCHEMA_VERSION, 'display_encoding': 'float16'}))
    requests.clear()
    with patch.object(run.requests,'Session',Session): fetch_recent(output,1,now=now)
    assert len(requests)==1 and '.final.' in requests[0]


def test_revision_keys_parse_for_time_matching():
    from backend.api.routers.timematch import _parse_key
    assert _parse_key('20261114_1300_final_0123456789abcdef')==datetime(2026,11,14,13,tzinfo=timezone.utc)
    assert _parse_key('20261114_1300_firstguess_0123456789abcdef')==datetime(2026,11,14,13,tzinfo=timezone.utc)
    assert _parse_key('20261114_130000_mrms2')==datetime(2026,11,14,13,tzinfo=timezone.utc)


def test_undefined_parcel_field_is_preserved_as_missing(tmp_path):
    path=sample(tmp_path)
    with Dataset(path,'a') as ds: ds['ml_lfc_hght_agl'][:]=np.nan
    published=ingest(path,tmp_path/'output')
    store=zarr.open_group(str(published),mode='r')
    assert np.isnan(store['ml_lfc_hght_agl'][:]).all()


def test_revision_metadata_and_compressed_chunks_use_analysis_api(tmp_path):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from numcodecs import Blosc
    from backend.api.routers import zarr_proxy
    output=tmp_path/'output'; ingest(sample(tmp_path,'final'),output)
    source=SfcoaHrrrSource(output); frame=asyncio.run(source.list_times())[0]
    app=FastAPI(); app.include_router(zarr_proxy.router,prefix='/zarr')
    with patch.object(zarr_proxy,'get_source',return_value=source), TestClient(app) as client:
        base=f'/zarr/SPC_SFCOA_HRRR/{frame.key}'
        metadata=client.get(base+'/.zattrs')
        assert metadata.status_code==200
        assert metadata.json()['analysis_revision']=='final'
        assert client.get(base+'/ml_cinh/.zarray').json()['shape']==[3,4]
        response=client.get(base+'/ml_cinh/0.0')
        assert response.status_code==200
        data=np.frombuffer(Blosc().decode(response.content),dtype='<f2').reshape(3,4)
        np.testing.assert_array_equal(data,-np.arange(12).reshape(3,4))


def test_watcher_emits_revision_key_and_ignores_late_firstguess(tmp_path):
    from types import SimpleNamespace
    from backend.api import watcher
    output=tmp_path/'output'; first=ingest(sample(tmp_path),output)
    source=SfcoaHrrrSource(output); handler=watcher.NewFileHandler(source.source_id,source)
    final=ingest(sample(tmp_path,'final'),output)
    queue=asyncio.Queue()
    loop=SimpleNamespace(call_soon_threadsafe=lambda callback,*args:callback(*args))
    with patch.object(watcher,'_loop',loop), patch.object(watcher,'_client_queues',[queue]):
        valid=source._extract_time(final.name)
        handler._emit(final,valid)
        assert queue.get_nowait()['key']==source.key_for_path(final)
        handler._emit(first,valid)
        assert queue.empty()


def test_isobaric_slices_select_pressure_values_and_transport(tmp_path):
    output = tmp_path/'output'
    published = ingest(sample(tmp_path), output)
    store = zarr.open_group(str(published), mode='r')
    assert store.attrs['schema_version'] == SCHEMA_VERSION
    np.testing.assert_array_equal(store['isobaric'][:], list(reversed(ISOBARIC_LEVELS_PA)))
    assert store['isobaric'].attrs['units'] == 'Pa'
    for name, spec in ISOBARIC_FIELDS.items():
        expected = spec['pressure_pa']/100 + np.arange(12).reshape(3, 4)
        if name == 'uwin_250mb': expected[0, 0] = np.nan
        np.testing.assert_allclose(store[name][:], expected, equal_nan=True)
        assert store[name].attrs['pressure_pa'] == spec['pressure_pa']
        assert store[name].attrs['source_variable'] == spec['source']
        assert SfcoaHrrrSource(output).variable_map[name] == name
    assert np.isnan(store['uwin_250mb'][0, 0])


@pytest.mark.parametrize('failure', ['pressure_units', 'duplicate', 'missing_level', 'field_units', 'infinite'])
def test_invalid_isobaric_inputs_never_publish(tmp_path, failure):
    path = sample(tmp_path)
    with Dataset(path, 'a') as ds:
        if failure == 'pressure_units': ds['isobaric'].units = 'hPa'
        elif failure == 'duplicate': ds['isobaric'][0] = ds['isobaric'][1]
        elif failure == 'missing_level': ds['isobaric'][0] = 30000
        elif failure == 'field_units': ds['tmpk'].units = 'C'
        else: ds['hght'][0, 2, 1, 1] = np.inf
    with pytest.raises(ValueError): ingest(path, tmp_path/'output')
    assert not list((tmp_path/'output').glob('*.zarr'))


@pytest.mark.parametrize('legacy_schema', [1, 2, 3, 4, 5])
def test_fetch_upgrades_legacy_frames(tmp_path, legacy_schema):
    from backend.ingest_pipelines.analyses.sfcoa_hrrr import run
    old = tmp_path/'sfcoa_hrrr_20261114_1300_final_0123456789abcdef.zarr'
    old.mkdir()
    (old/'.zmetadata').write_text('{}')
    (old/'.zattrs').write_text(json.dumps({'schema_version': legacy_schema}))
    valid = datetime(2026, 11, 14, 13, tzinfo=timezone.utc)
    assert not run._current_frame_exists(tmp_path, valid, 'final')
    (old/'.zattrs').write_text(json.dumps({'schema_version': SCHEMA_VERSION, 'display_encoding': 'float16'}))
    assert run._current_frame_exists(tmp_path, valid, 'final')


def test_native_wind_components_preserve_values_units_and_metadata(tmp_path):
    path = sample(tmp_path)
    expected = np.array([[-10, -5, 0, 5], [10, 20, 30, 40], [50, np.nan, -30, -20]], dtype='float32')
    with Dataset(path, 'a') as ds:
        for i, name in enumerate(WIND_FIELDS):
            ds[name][0] = expected + i
    output = tmp_path/'output'
    published = ingest(path, output)
    store = zarr.open_group(str(published), mode='r')
    source = SfcoaHrrrSource(output)
    for i, (name, spec) in enumerate(WIND_FIELDS.items()):
        np.testing.assert_allclose(store[name][:], expected + i, equal_nan=True, atol=0, rtol=0)
        assert store[name].attrs['units'] == 'm s-1'
        assert store[name].attrs['grid_mapping'] == 'Lambert_Conformal'
        assert source.variable_map[name] == name
        if spec.get('standard_name'):
            assert store[name].attrs['standard_name'] == spec['standard_name']
        else:
            assert 'standard_name' not in store[name].attrs
    assert {'uwin_10m', 'vwin_10m', 'shear_0_6km_u', 'shear_0_6km_v'} <= set(WIND_FIELDS)


@pytest.mark.parametrize('failure', ['units', 'infinite', 'dimensions'])
def test_invalid_native_wind_fields_never_publish(tmp_path, failure):
    path = sample(tmp_path)
    with Dataset(path, 'a') as ds:
        if failure == 'units': ds['shear_0_6km_u'].units = 'kt'
        elif failure == 'infinite': ds['vwin_10m'][0, 1, 1] = np.inf
        else:
            ds.renameVariable('uwin_10m', 'old_uwin_10m')
            field = ds.createVariable('uwin_10m', 'f4', ('y', 'x'))
            field.units = 'm s-1'
            field.grid_mapping = 'Lambert_Conformal'
    with pytest.raises(ValueError): ingest(path, tmp_path/'output')
    assert not list((tmp_path/'output').glob('*.zarr'))


def test_additional_native_diagnostics_preserve_values_missing_units_and_api_keys(tmp_path):
    path = sample(tmp_path)
    expected = np.array([[-20, -5, 0, 5], [10, 20, 30, 40], [50, np.nan, 75, 100]], dtype='float32')
    with Dataset(path, 'a') as ds:
        for i, name in enumerate(DIAGNOSTIC_FIELDS):
            ds[name][0] = expected + i
    output = tmp_path/'output'
    store = zarr.open_group(str(ingest(path, output)), mode='r')
    source = SfcoaHrrrSource(output)
    for i, (name, spec) in enumerate(DIAGNOSTIC_FIELDS.items()):
        if spec['units'] == 'Pa':
            array = store[name]
            raw = array[:].astype('float64')
            physical = np.where(raw == array.fill_value, np.nan, raw * array.attrs['scale_factor'])
            expected_pressure = ((expected + i).astype('float64') / 100).astype('float16').astype('float64') * 100
            np.testing.assert_allclose(physical, expected_pressure, equal_nan=True, rtol=0, atol=0)
        else:
            np.testing.assert_allclose(store[name][:], expected + i, equal_nan=True, rtol=0, atol=0)
        assert store[name].attrs['units'] == spec['units']
        assert store[name].attrs['long_name'] == spec['label']
        assert source.variable_map[name] == name
    assert {'fosberg_index', 'snow_squall', 'critical_angle', 'pyrocb_firepower_threshold'} <= set(DIAGNOSTIC_FIELDS)


@pytest.mark.parametrize('failure', ['units', 'infinite', 'dimensions'])
def test_invalid_additional_diagnostics_never_publish(tmp_path, failure):
    path = sample(tmp_path)
    with Dataset(path, 'a') as ds:
        if failure == 'units': ds['pyrocb_firepower_threshold'].units = 'W'
        elif failure == 'infinite': ds['critical_angle'][0, 1, 1] = np.inf
        else:
            ds.renameVariable('fosberg_index', 'old_fosberg_index')
            field = ds.createVariable('fosberg_index', 'f4', ('y', 'x'))
            field.units = '1'
            field.grid_mapping = 'Lambert_Conformal'
    with pytest.raises(ValueError): ingest(path, tmp_path/'output')
    assert not list((tmp_path/'output').glob('*.zarr'))


def test_grid_larger_than_old_tiles_has_exactly_one_chunk(tmp_path):
    from backend.ingest_pipelines.analyses.sfcoa_hrrr import run
    fields = {name: FIELDS[name] for name in ('ml_cape', 'ml_cinh')}
    path = sample(tmp_path, shape=(513, 517), field_specs=fields)
    with Dataset(path, 'a') as source:
        for name in fields:
            source[name][:] = np.asarray(source[name][:]) % 1000
    with patch.object(run, 'FIELDS', fields):
        published = ingest(path, tmp_path/'output')
    store = zarr.open_group(str(published), mode='r')
    for name in fields:
        assert store[name].chunks == (513, 517)
        assert store[name].nchunks == 1
        assert (published/name/'0.0').is_file()
        assert not (published/name/'0.1').exists()
