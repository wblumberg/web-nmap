"""Automatic Float16 defaults preserve recipes, legacy stores and display values."""
import asyncio
import json
from pathlib import Path
from datetime import datetime, timezone
from unittest.mock import patch
import numpy as np
import pytest
import xarray as xr
import zarr
from backend.api.tests.test_forecast_storage_encoding import fixture
from backend.api.tests.test_sfcoa_hrrr import sample
from backend.ingest_pipelines.display_encoding import display_policy
from backend.ingest_pipelines.forecasts.dynamical.storage_encoding import normalize_storage_policy
from backend.ingest_pipelines.forecasts.dynamical.dynamical_forecasts import publish
from backend.ingest_pipelines.forecasts.dynamical import run as model_runner
from backend.ingest_pipelines.analyses.sfcoa_hrrr.run import ingest, _current_frame_exists


def test_checked_profiles_are_conservative_and_unit_guarded():
    for feed in ['rrfs84', 'hrrr48', 'hrrr18', 'gefs', 'ifs', 'gfs', 'sfcoa']:
        profile = normalize_storage_policy(display_policy(feed, 'display-v1'))
        assert profile['fields']
        for spec in profile['fields'].values():
            assert spec['dtype'] == 'float16' and spec['preserve_display'] is True
    sf = display_policy('sfcoa', 'display-v1')['fields']
    assert 'relh_2m' not in sf and not any(name.startswith('mixr_') for name in sf)
    assert sf['pres_msl']['scale_factor'] == 100
    assert display_policy('gfs', 'legacy') is None
    assert display_policy('rrfs_subhourly', 'display-v1') is None


@pytest.mark.parametrize('model', ['gfs', 'gefs050', 'ifs_ens'])
def test_runner_opt_in_uses_separate_root_and_keeps_full_product_recipe(tmp_path, monkeypatch, model):
    monkeypatch.setenv('WEBNMAP_DYNAMICAL_PRODUCTS_ROOT', str(tmp_path / 'models'))
    with patch.object(model_runner, 'run', return_value=None) as run:
        model_runner.main(['--model', model, '--encoding', 'display-v1', '--dry-run'])
    cfg, root, dry = run.call_args.args
    assert root == tmp_path / 'models-display-v1' and dry is True
    assert len(cfg['variables']) > len(cfg['storage_encoding']['fields'])
    assert cfg['display_encoding'] == 'display-v1'
    with patch.object(model_runner, 'run', return_value=None) as run:
        model_runner.main(['--model', model, '--encoding', 'legacy', '--dry-run'])
    assert run.call_args.args[1] == tmp_path / 'models'
    assert 'storage_encoding' not in run.call_args.args[0]
    with patch.object(model_runner, 'run', return_value=None) as run:
        model_runner.main(['--model', model, '--dry-run'])
    assert run.call_args.args[1] == tmp_path / 'models'
    assert 'storage_encoding' not in run.call_args.args[0]  # resolved from final output units at publish
    assert run.call_args.args[0]['display_encoding'] == 'packed-v1'


def test_model_publication_supports_scaled_half_pa_and_per_field_compression(tmp_path):
    ds, cfg = fixture()
    ds['temperature'].values[:] = np.array([100000, 101325, np.nan, 95000], dtype='float32').reshape(1, 2, 2)
    ds['temperature'].attrs['units'] = 'Pa'
    cfg['storage_encoding']['fields']['temperature'] = {'dtype': 'float16', 'units': 'Pa',
        'scale_factor': 100, 'preserve_display': True, 'compressor': {'clevel': 6, 'shuffle': 'bit'}}
    path = publish(ds, cfg, tmp_path)
    meta = json.loads((path / 'temperature/.zarray').read_text())
    assert meta['dtype'] == '<f2' and meta['compressor']['shuffle'] == 2
    raw = zarr.open_group(str(path), mode='r')['temperature'][:]
    np.testing.assert_array_equal(raw, np.array([1000, 1013, -65504, 950], dtype='float16').reshape(1, 2, 2))
    with xr.open_zarr(path, consolidated=True, decode_times=False) as restored:
        np.testing.assert_allclose(restored.temperature.values, np.where(raw == -65504, np.nan, raw.astype('float64') * 100), equal_nan=True)
        assert restored.temperature.attrs['units'] == 'Pa'


def test_display_guard_refuses_new_integer_rounding(tmp_path):
    ds, cfg = fixture()
    cfg['storage_encoding']['fields']['temperature']['preserve_display'] = True
    with pytest.raises(ValueError, match='displayed values'):
        publish(ds, cfg, tmp_path)
    assert not list(tmp_path.glob('*/*.zarr'))


def test_sfcoa_opt_in_gets_distinct_keys_and_keeps_held_fields_float32(tmp_path):
    inputs = tmp_path / 'inputs'
    inputs.mkdir()
    path = sample(inputs)
    legacy = ingest(path, tmp_path / 'data', encoding='legacy')
    optimized = ingest(path, tmp_path / 'data', encoding='display-v1')
    assert legacy != optimized and legacy.exists()
    store = zarr.open_group(str(optimized), mode='r')
    assert store['tmpk_2m'].dtype == np.dtype('float16')
    assert store['pres_msl'].dtype == np.dtype('float16')
    assert store['pres_msl'].attrs['scale_factor'] == 100
    assert store['relh_2m'].dtype == np.dtype('float32')
    assert store['mixr_2m'].dtype == np.dtype('float32')
    assert store.attrs['display_encoding'] == 'display-v1'
    # Scientific CF reads and the protobuf backend both restore physical Pa.
    raw = store['pres_msl'][:].astype('float64')
    expected = np.where(raw == -65504, np.nan, raw * 100)
    with xr.open_zarr(optimized, consolidated=True, decode_times=False) as decoded:
        np.testing.assert_allclose(decoded.pres_msl.values, expected, equal_nan=True)
    from backend.api.readers.zarr_reader import ZarrReader
    result = asyncio.run(ZarrReader().read_gridded(optimized, {'pressure': 'pres_msl'}))[0]
    physical = np.where(result.data == result.fill_value, np.nan,
        result.data.astype('float64') * result.scale_factor + result.add_offset)
    np.testing.assert_allclose(physical.reshape(expected.shape), expected, atol=0.01, equal_nan=True)
    assert ingest(path, tmp_path / 'data', encoding='display-v1') == optimized
    # Check actual valid time from the fixture rather than assuming wall clock.
    valid = datetime.fromisoformat(store.attrs['valid_time'].replace('Z', '+00:00'))
    assert _current_frame_exists(tmp_path / 'data', valid, 'firstguess', 'display-v1')


def test_plain_publish_defaults_all_display_fields_and_preserves_old_cycles(tmp_path):
    ds, cfg = fixture()
    cfg.pop('storage_encoding')
    path = publish(ds, cfg, tmp_path / 'half')
    store = zarr.open_group(str(path), mode='r')
    assert store['height'].dtype == np.dtype('float16')
    assert store['temperature'].dtype == np.dtype('int16')
    assert store['rh'].dtype == np.dtype('uint8')
    assert store['height_member_count'].dtype == np.dtype('float32')
    assert store['lat'].dtype == ds.lat.dtype
    manifest = json.loads((path/'webnmap.json').read_text())
    assert manifest['config']['display_encoding'] == 'packed-v1'
    original = publish(ds, {**cfg, 'display_encoding': 'legacy'}, tmp_path/'existing')
    before = (original/'temperature/.zarray').read_bytes()
    assert publish(ds, cfg, tmp_path/'existing') == original
    assert (original/'temperature/.zarray').read_bytes() == before
    assert zarr.open_group(str(original), mode='r')['temperature'].dtype == np.dtype('float32')


def test_plain_sfcoa_ingest_defaults_all_display_fields_in_normal_root(tmp_path):
    path = sample(tmp_path)
    published = ingest(path, tmp_path/'output')
    store = zarr.open_group(str(published), mode='r')
    assert store.attrs['display_encoding'] == 'float16'
    assert store['shear_0_8km_u'].dtype == np.dtype('float16')  # outside initial benchmark profile
    assert store['pres_sfc'].dtype == np.dtype('float16')
    assert store['pres_sfc'].attrs['scale_factor'] == 100
    assert store['mixr_250mb'].dtype == np.dtype('float32')
    assert store['relh_2m'].dtype == np.dtype('float32')
