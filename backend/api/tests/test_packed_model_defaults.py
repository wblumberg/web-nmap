"""Production model packing: precision, metadata, atomic failure and opt-outs."""
import json
from unittest.mock import patch
import numpy as np
import pytest
import xarray as xr
import zarr
from numcodecs import get_codec
from backend.ingest_pipelines.display_encoding import default_model_storage_policy, default_display_policy
from backend.ingest_pipelines.forecasts.dynamical.dynamical_forecasts import publish
from backend.ingest_pipelines.forecasts.dynamical import run as runner
from backend.ingest_pipelines.forecasts.dynamical.storage_encoding import normalize_storage_policy


def sample():
    fields = {
        'geopotential_height_500hpa': ('m', [5400.5,5501.7,np.nan,5600]),
        'temperature_500hpa': ('degree_Celsius', [-40.04,-15.16,np.nan,10.25]),
        'dewpoint_2m': ('degree_Celsius', [-10.03,1.15,np.nan,-5.07]),
        'wind_u_500hpa': ('m s-1', [-55.13,0.04,np.nan,12.36]),
        'wind_v_500hpa': ('m s-1', [-12.11,25.56,np.nan,0.26]),
        'relative_humidity_500hpa': ('percent', [0,70.3,np.nan,105]),
        'temperature_500hpa_spread': ('degree_Celsius', [.03125,.0625,np.nan,.125]),
        'temperature_500hpa_prob_gt_0': ('percent', [100/31,100/51,np.nan,100]),
        'maximum_upward_velocity': ('m s-1', [.0123,.0234,np.nan,.0345]),
        'pressure_msl': ('Pa', [100000,101325,np.nan,95000]),
        'mixing_ratio': ('kg kg-1', [1e-5,2e-5,np.nan,3e-5]),
    }
    variables = {}
    for name, (units, values) in fields.items():
        a = np.asarray(values, dtype='float32').reshape(1,2,2)
        variables[name] = xr.DataArray(a, dims=['time','lat','lon'], attrs={'units':units})
        variables[name+'_member_count'] = xr.DataArray(np.isfinite(a).astype('float32'), dims=['time','lat','lon'])
    config = {'source_id':'DYNAMICAL_RRFS84','dataset_id':'test','mode':'deterministic','lead_hours':[0],
              'variables':{name:{'source':name} for name in fields}}
    ds = xr.Dataset(variables, coords={'time':[0],'lat':[30,31],'lon':[-100,-99]},
        attrs={'cycle':'2026111406','selected_member_count':0,'grid_definition':{},
               'products':{name:{'units':u} for name,(u,_) in fields.items()},'input_variables':list(fields)})
    return ds, config


def test_default_roundtrip_and_actual_compressed_chunks(tmp_path):
    ds, config = sample()
    original = ds.copy(deep=True)
    path = publish(ds, config, tmp_path)
    store = zarr.open_group(str(path), mode='r')
    assert store.attrs['display_encoding'] == 'packed-v1'
    packed = ['temperature_500hpa','dewpoint_2m','wind_u_500hpa','wind_v_500hpa','relative_humidity_500hpa']
    with xr.open_zarr(path, consolidated=True, decode_times=False) as decoded:
        for name in packed:
            step = 1 if name.startswith('relative_humidity') else .1
            np.testing.assert_allclose(decoded[name].values, ds[name].values, atol=step/2+1e-5, rtol=0, equal_nan=True)
            assert decoded[name].attrs['units'] == ds[name].attrs['units']
            meta = json.loads((path/name/'.zarray').read_text())
            attrs = json.loads((path/name/'.zattrs').read_text())
            assert meta['chunks'] == [1,2,2] and meta['filters'] is None
            assert meta['dtype'] == ('|u1' if step == 1 else '<i2')
            assert meta['compressor']['cname'] == 'zstd' and meta['compressor']['shuffle'] == 1
            raw = np.frombuffer(get_codec(meta['compressor']).decode((path/name/'0.0.0').read_bytes()), dtype=meta['dtype'])
            assert raw[2] == meta['fill_value']
            actual = np.where(raw == meta['fill_value'], np.nan, raw.astype('float64')*attrs['scale_factor']+attrs['add_offset'])
            np.testing.assert_allclose(actual, ds[name].values.ravel(), atol=step/2+1e-5, rtol=0, equal_nan=True)
    for name in ['geopotential_height_500hpa','temperature_500hpa_spread','temperature_500hpa_prob_gt_0','maximum_upward_velocity']:
        assert store[name].dtype == np.dtype('float16')
    assert store['mixing_ratio'].dtype == np.dtype('float32')
    assert store['temperature_500hpa_member_count'].dtype == np.dtype('float32')
    assert store['pressure_msl'].attrs['scale_factor'] == 100
    xr.testing.assert_identical(ds, original)
    assert publish(ds, config, tmp_path) == path


@pytest.mark.parametrize('name,value', [('wind_u_500hpa',3276.8),('temperature_500hpa',-3276.8),
                                       ('relative_humidity_500hpa',254.6),('relative_humidity_500hpa',-.6)])
def test_packed_default_rejects_overflow_and_reserved_codes_atomically(tmp_path,name,value):
    ds,config=sample();ds[name].values[0,0,0]=value
    with pytest.raises(ValueError,match='range|collision'):publish(ds,config,tmp_path)
    assert not list(tmp_path.glob('*/*.zarr'))
    assert not list(tmp_path.glob('*/.processing-*'))


def test_float16_opt_out_and_existing_cycles_are_immutable(tmp_path):
    ds,config=sample()
    old=publish(ds,{**config,'display_encoding':'float16'},tmp_path/'old')
    before=(old/'temperature_500hpa/0.0.0').read_bytes()
    assert publish(ds,config,tmp_path/'old') == old
    assert (old/'temperature_500hpa/0.0.0').read_bytes() == before
    assert zarr.open_group(str(old),mode='r')['temperature_500hpa'].dtype == np.dtype('float16')
    new=publish(ds,config,tmp_path/'new')
    assert zarr.open_group(str(new),mode='r')['temperature_500hpa'].dtype == np.dtype('int16')


@pytest.mark.parametrize('model',['rrfs','hrrr','gefs050','ifs_ens','gfs'])
def test_normal_model_command_selects_packed_and_explicit_float16_stays_available(tmp_path,model):
    with patch.object(runner,'run',return_value=None) as run, patch.object(runner,'latest_cycle',return_value='2026-11-18T18:00:00Z'):
        runner.main(['--model',model,'--dry-run','--output-root',str(tmp_path)])
    assert all(call.args[0]['display_encoding']=='packed-v1' for call in run.call_args_list)
    with patch.object(runner,'run',return_value=None) as run, patch.object(runner,'latest_cycle',return_value='2026-11-18T18:00:00Z'):
        runner.main(['--model',model,'--dry-run','--encoding','float16','--output-root',str(tmp_path)])
    assert all(call.args[0]['display_encoding']=='float16' for call in run.call_args_list)


def test_policy_covers_all_model_recipes_and_protects_probability_and_spread():
    from backend.paths import FIELD_RECIPES_ROOT
    for path in (FIELD_RECIPES_ROOT/'dynamical_org/operational').glob('*_conus.yaml'):
        from backend.configuration_io import load_document
        recipe=load_document(path)
        fields={name:{'units':spec.get('units',spec.get('input_units','1'))} for name,spec in recipe['variables'].items()}
        fields.update({'temperature_prob_gt_0':{'units':'percent','statistic':'probability_exceedance'},
                       'temperature_spread':{'units':'degree_Celsius','statistic':'spread'}})
        policy=normalize_storage_policy(default_model_storage_policy(fields,source_id=recipe['source_id']))
        assert policy['fields']['temperature_spread']['dtype']=='float16'
        assert policy['fields']['temperature_prob_gt_0']['dtype']=='float16'
        for name,attrs in fields.items():
            if attrs['units']=='degree_Celsius' and name!='temperature_spread':
                assert policy['fields'][name]['dtype']=='int16'
        assert default_display_policy(fields)['fields']['temperature_spread']['dtype']=='float16'
