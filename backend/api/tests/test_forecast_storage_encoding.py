"""Display encoding accuracy, raw proxy compatibility, and immutable publication."""
import copy
import json
import numpy as np
import pytest
import xarray as xr
from numcodecs import get_codec
from backend.ingest_pipelines.forecasts.dynamical.dynamical_forecasts import publish, fingerprint
from backend.ingest_pipelines.forecasts.dynamical.storage_encoding import normalize_storage_policy
from backend.ingest_pipelines.display_encoding import default_model_storage_policy


def fixture():
    fields = {'height': ('float16', 'm', [3000.3, 3001.7, np.nan, 3100.5]),
              'temperature': ('int16', 'degree_Celsius', [-10.13, 2.16, np.nan, 5.24]),
              'rh': ('uint8', 'percent', [0, 70, np.nan, 100])}
    variables, specs, products = {}, {}, {}
    for name, (dtype, units, values) in fields.items():
        values = np.asarray(values, dtype='float32').reshape(1, 2, 2)
        variables[name] = xr.DataArray(values, dims=['time', 'lat', 'lon'], attrs={'units': units})
        variables[name + '_member_count'] = xr.DataArray(np.isfinite(values).astype('float32'), dims=['time', 'lat', 'lon'])
        specs[name] = {'dtype': dtype, 'units': units}
        if dtype in ('int16', 'uint8'):
            specs[name]['scale_factor'] = 0.1 if dtype == 'int16' else 1
        products[name] = {'units': units}
    config = {'source_id': 'DYNAMICAL_RRFS84', 'dataset_id': 'test', 'mode': 'deterministic',
              'lead_hours': [0], 'variables': {name: {'source': name} for name in fields},
              'storage_encoding': {'version': 1, 'compressor': {'cname': 'zstd', 'clevel': 6, 'shuffle': 'byte'}, 'fields': specs}}
    ds = xr.Dataset(variables, coords={'time': [0], 'lat': [30, 31], 'lon': [-100, -99]},
        attrs={'cycle': '2026111406', 'selected_member_count': 0, 'grid_definition': {}, 'products': products,
               'input_variables': list(fields)})
    return ds, config


def test_encodings_preserve_units_missing_masks_and_chunk_layout(tmp_path):
    ds, config = fixture()
    path = publish(ds, config, tmp_path)
    with xr.open_zarr(path, consolidated=True, decode_times=False) as restored:
        for name, tolerance in [('height', 1), ('temperature', 0.051), ('rh', 0)]:
            np.testing.assert_allclose(restored[name].values, ds[name].values, atol=tolerance, rtol=0, equal_nan=True)
            assert restored[name].attrs['units'] == ds[name].attrs['units']
    for name, dtype in [('height', '<f2'), ('temperature', '<i2'), ('rh', '|u1')]:
        meta = json.loads((path / name / '.zarray').read_text())
        attrs = json.loads((path / name / '.zattrs').read_text())
        assert meta['dtype'] == dtype and meta['chunks'] == [1, 2, 2]
        decoded = np.frombuffer(get_codec(meta['compressor']).decode((path / name / '0.0.0').read_bytes()), dtype=dtype)
        if name != 'height':
            assert decoded[2] == meta['fill_value']
            physical = np.where(decoded == meta['fill_value'], np.nan, decoded * attrs['scale_factor'] + attrs['add_offset'])
            np.testing.assert_allclose(physical, ds[name].values.ravel(), atol=0.051, equal_nan=True)
    assert json.loads((path / 'webnmap.json').read_text())['storage_encoding']['version'] == 1
    # Unconfigured coverage arrays retain their legacy storage encoding.
    assert json.loads((path / 'height_member_count' / '.zarray').read_text())['dtype'] == '<f4'
    assert publish(ds, config, tmp_path) == path
    changed = copy.deepcopy(config)
    changed['storage_encoding']['compressor']['shuffle'] = 'bit'
    assert fingerprint(changed) != fingerprint(config)
    with pytest.raises(ValueError, match='another configuration'):
        publish(ds, changed, tmp_path)


@pytest.mark.parametrize('field,value', [('height', 70000), ('temperature', 4000), ('rh', 255), ('rh', -1), ('height', np.inf)])
def test_out_of_range_data_never_publishes(tmp_path, field, value):
    ds, config = fixture()
    ds[field].values[0, 0, 0] = value
    with pytest.raises(ValueError, match='overflow|range|infinite'):
        publish(ds, config, tmp_path)
    assert not list(tmp_path.glob('*/*.zarr'))
    assert not list(tmp_path.glob('*/.processing-*'))


def test_policy_rejects_unknown_outputs_units_and_versions(tmp_path):
    ds, config = fixture()
    config['storage_encoding']['fields']['height']['units'] = 'km'
    with pytest.raises(ValueError, match='units'):
        publish(ds, config, tmp_path)
    config['storage_encoding']['fields']['height']['units'] = 'm'
    config['storage_encoding']['fields']['unknown'] = {'dtype': 'float16', 'units': 'm'}
    with pytest.raises(ValueError, match='unknown outputs'):
        publish(ds, config, tmp_path)
    with pytest.raises(ValueError, match='version'):
        normalize_storage_policy({'version': 2})


def test_ifs_humidity_signed_storage_preserves_negative_provider_values(tmp_path):
    ds, config = fixture()
    ds = ds.rename({'rh': 'relative_humidity_500hpa_mean', 'rh_member_count': 'relative_humidity_500hpa_member_count'})
    values = ds['relative_humidity_500hpa_mean'].values
    values[:] = [[[-1.9233248, 118.11589], [0, np.nan]]]
    ds.attrs['input_variables'] = ['relative_humidity_500hpa']
    ds.attrs['products'] = {'relative_humidity_500hpa_mean': {'units': 'percent'}}
    config.update(source_id='DYNAMICAL_IFS_ENS', variables={'relative_humidity_500hpa': {'source': 'relative_humidity_500hpa'}})
    config.pop('storage_encoding')
    policy = default_model_storage_policy(
        {'relative_humidity_500hpa_mean': {'units': 'percent', 'statistic': 'mean'}},
        source_id='DYNAMICAL_IFS_ENS')
    assert policy['fields']['relative_humidity_500hpa_mean']['dtype'] == 'int16'
    path = publish(ds, config, tmp_path)
    with xr.open_zarr(path, consolidated=True, decode_times=False) as restored:
        np.testing.assert_allclose(restored['relative_humidity_500hpa_mean'].values, values,
                                   atol=0.5, rtol=0, equal_nan=True)


def test_virtual_proxy_serves_encoded_chunks_without_losing_packing(tmp_path):
    from unittest.mock import patch
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from backend.api.sources import registry
    from backend.api.sources.dynamical_forecasts import make_dynamical_sources
    from backend.api.routers import zarr_proxy
    ds, config = fixture()
    publish(ds, config, tmp_path)
    sources = make_dynamical_sources(tmp_path)
    app = FastAPI()
    app.include_router(zarr_proxy.router, prefix='/api/v1/zarr')
    with patch.dict(registry.SOURCES, sources, clear=True), TestClient(app) as client:
        base = '/api/v1/zarr/DYNAMICAL_RRFS/2026111406/fhr/0/temperature/'
        meta = client.get(base + '.zarray').json()
        attrs = client.get(base + '.zattrs').json()
        chunk = client.get(base + '0.0')
        assert chunk.status_code == 200
        assert meta['dtype'] == '<i2' and meta['shape'] == [2, 2]
        assert attrs['units'] == 'degree_Celsius' and attrs['scale_factor'] == 0.1
        values = np.frombuffer(get_codec(meta['compressor']).decode(chunk.content), dtype='<i2')
        assert values.tolist() == [-101, 22, -32768, 52]
