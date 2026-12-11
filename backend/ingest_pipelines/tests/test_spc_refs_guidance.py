"""Native probability units, periods, grids, immutable publication and retries."""
from datetime import datetime, timezone
import json
from pathlib import Path
from collections import Counter

import numcodecs
import numpy as np
import pytest
import zarr

from backend.weather_definitions.spc_refs_guidance import GUIDANCE, expected_leads
from backend.ingest_pipelines.forecasts import spc_refs as ingest
from backend.ingest_pipelines.forecasts import spc_refs_guidance as guidance


def native_guidance(root, family, cycle='2026120306', *, units='percent', leads=None, init=None):
    date = datetime.strptime(cycle, '%Y%m%d%H').replace(tzinfo=timezone.utc)
    path = root / f'{family}_{date:%Y%m%d_%H}00.zarr'
    store = zarr.open_group(str(path), mode='w', zarr_version=2)
    store.attrs.update(GRIB_gridType='lambert', GRIB_Nx=3, GRIB_Ny=2,
        GRIB_DxInMetres=40635., GRIB_DyInMetres=40635., GRIB_LaDInDegrees=25.,
        GRIB_LoVInDegrees=265., GRIB_Latin1InDegrees=25., GRIB_Latin2InDegrees=25.,
        GRIB_latitudeOfFirstGridPointInDegrees=12.19, GRIB_longitudeOfFirstGridPointInDegrees=226.541)
    leads = np.asarray(expected_leads(family, cycle) if leads is None else leads, dtype='<f8')
    for name, data in [('time', np.asarray(date.timestamp() if init is None else init, dtype='<i8')),
                       ('step', leads), ('valid_time', date.timestamp() + leads * 3600)]:
        array = store.create_dataset(name, data=data, shape=data.shape, chunks=(1,) if data.ndim else (), compressor=None)
        array.attrs.update(_ARRAY_DIMENSIONS=['valid_time'] if data.ndim else [],
            units='hours' if name == 'step' else 'seconds since 1970-01-01')
    for index, name in enumerate(GUIDANCE[family]['fields']):
        values = np.full((len(leads), 2, 3), 13.125 + index, dtype='<f4')
        values[:, 0, 0] = 0
        values[:, 0, 1] = np.nan
        array = store.create_dataset(name, data=values, shape=values.shape, chunks=(1, 2, 3),
            fill_value=np.nan, compressor=numcodecs.Blosc(cname='zstd', clevel=1, shuffle=1),
            filters=[numcodecs.Quantize(digits=1, dtype='<f4')], write_empty_chunks=True)
        array.attrs.update(_ARRAY_DIMENSIONS=['valid_time', 'y', 'x'], units=units)
    zarr.consolidate_metadata(str(path))
    return path


@pytest.mark.parametrize('family', GUIDANCE)
def test_native_probability_publication_preserves_bytes_percent_and_times(tmp_path, family):
    origin = native_guidance(tmp_path / 'inputs', family)
    root = tmp_path / 'output'
    archive = guidance.publish(family, '2026120306', root, origin=origin, workers=2)
    view = root / 'guidance' / family / 'native_views/valid_time/spc_refs/2026120306.zarr'
    assert archive == root / 'guidance' / family / 'native_spc_refs/2026120306.zarr'
    saved = json.loads((archive / 'webnmap-archive.json').read_text())
    assert saved['views_complete'] and saved['missing_chunks'] == 0
    source, display = zarr.open_group(str(origin)), zarr.open_group(str(view))
    np.testing.assert_equal(display['time'][:], expected_leads(family, '2026120306'))
    for name in GUIDANCE[family]['fields']:
        alias = ingest.native_field_name(family + '_' + name)
        assert (view / alias / '0.0.0').read_bytes() == (origin / name / '0.0.0').read_bytes()
        assert display[alias].attrs['units'] == 'percent'
        assert display[alias].attrs['forecast_window_hours'] == GUIDANCE[family]['hours']
        assert display[alias].filters is None
        np.testing.assert_equal(display[alias][:], source[name][:])
        assert display[alias][0, 0, 0] == 0 and np.isnan(display[alias][0, 0, 1])
        assert display[alias][0, 1, 1] == 13.125 + list(GUIDANCE[family]['fields']).index(name)
    assert display.attrs['ni'] == 3 and display.attrs['nj'] == 2 and display.attrs['dx'] == 40.635
    before = (view / '.zmetadata').stat().st_mtime_ns
    assert guidance.publish(family, '2026120306', root, origin=origin) == archive
    assert (view / '.zmetadata').stat().st_mtime_ns == before


@pytest.mark.parametrize('hour,leads', [('00', [36, 60]), ('06', [30, 54]), ('12', [24, 48]), ('18', [18, 42])])
def test_24_hour_periods_follow_native_12z_valid_times(tmp_path, hour, leads):
    cycle = '20261203' + hour
    assert expected_leads('grefs-24hr', cycle) == leads
    origin = native_guidance(tmp_path / 'inputs', 'grefs-24hr', cycle)
    guidance.publish('grefs-24hr', cycle, tmp_path / 'output', origin=origin)


def test_missing_chunk_is_hidden_and_resume_reads_only_missing_data(tmp_path, monkeypatch):
    family, cycle = 'grefs-4hr', '2026120306'
    origin = native_guidance(tmp_path / 'input', family)
    key = 'wind_prob/56.0.0'
    payload = (origin / key).read_bytes()
    (origin / key).unlink()
    root = tmp_path / 'output'
    with pytest.raises(guidance.NotReady, match='missing chunks'):
        guidance.publish(family, cycle, root, origin=origin)
    directory = root / 'guidance' / family
    assert (directory / 'native_spc_refs/.2026120306.partial').exists()
    assert not list((directory / 'native_views').rglob('*.zarr'))
    (origin / key).write_bytes(payload)
    reads = Counter()
    original = ingest.read_bytes
    def read(path, key):
        reads[key] += 1
        return original(path, key)
    monkeypatch.setattr(ingest, 'read_bytes', read)
    guidance.publish(family, cycle, root, origin=origin)
    assert reads == {'.zmetadata': 1, key: 1}


@pytest.mark.parametrize('problem', ['units', 'cycle', 'valid_time', 'range', 'infinity'])
def test_bad_probability_metadata_and_values_never_enter_catalog(tmp_path, problem):
    family, cycle = 'refsct-1hr', '2026120306'
    origin = native_guidance(tmp_path / 'input', family, units='1' if problem == 'units' else 'percent')
    store = zarr.open_group(str(origin), mode='a')
    if problem == 'cycle':
        store['time'][()] += 6 * 3600
    if problem == 'valid_time':
        store['valid_time'][0] += 3600
    if problem in ('range', 'infinity'):
        store['thunder_prob'][0, 1, 1] = 101 if problem == 'range' else np.inf
    root = tmp_path / 'output'
    with pytest.raises(ValueError):
        guidance.publish(family, cycle, root, origin=origin)
    assert not list((root / 'guidance' / family / 'native_views').rglob('*.zarr'))


def test_growing_metadata_stays_pending_and_dry_run_does_no_io(tmp_path, monkeypatch):
    origin = native_guidance(tmp_path / 'input', 'refsct-1hr', leads=[1, 2])
    with pytest.raises(guidance.NotReady, match='60 periods'):
        guidance.publish('refsct-1hr', '2026120306', tmp_path / 'out', origin=origin)
    monkeypatch.setattr(guidance, 'publish', lambda *args, **kwargs: pytest.fail('dry run touched data'))
    out = tmp_path / 'dry-run'
    result = guidance.sync_cycle('2026120306', out, dry_run=True)
    assert len(result) == 4 and all(item['status'] == 'planned' for item in result)
    assert not out.exists()


def test_local_collection_is_discoverable_on_separate_grids_without_fraction_scaling(tmp_path):
    from backend.api.sources.spc_refs import SpcRefsSource
    inputs, root, cycle = tmp_path / 'inputs', tmp_path / 'out', '2026120306'
    for family in GUIDANCE:
        native_guidance(inputs, family, cycle)
    now = datetime(2026, 12, 4, tzinfo=timezone.utc)
    result = guidance.sync_cycle(cycle, root, input_root=inputs, now=now)
    assert len(result) == 4 and all(item['status'] == 'complete' for item in result)
    assert guidance.sync_cycle(cycle, root, input_root=inputs, now=now) == []
    assert not guidance.due(root, cycle, now)
    main = root / 'spc_refs' / (cycle + '.zarr')
    grid = ingest.native_grid(json.loads((inputs / 'grefs-4hr_20261203_0600.zarr/.zattrs').read_text()))
    grid.update(ni=9, nj=7, dx=3, dy=3)
    ingest.write_json(main / 'webnmap.json', {'cycle': cycle, 'lead_hours': [1, 4, 30, 54], 'grid': grid,
        'config': {'source_id': 'SPC_REFS', 'dataset_id': 'spc-refs-valid_time'},
        'products': {'geopotential_height_500hpa': {'units': 'meter'}}})
    source = SpcRefsSource(root)
    assert len(source.variable_map) == 9
    hail = ingest.native_field_name('grefs-24hr_hail_prob')
    wind = ingest.native_field_name('grefs-24hr_wind_prob')
    assert source.forecast_hours(cycle, [hail]) == [30, 54]
    assert source.forecast_hours(cycle, [hail, wind]) == [30, 54]
    assert source.forecast_hours(cycle, [hail, 'geopotential_height_500hpa']) == []
    assert source.forecast_grid(cycle, hail)['ni'] == 3
    assert source.forecast_grid(cycle, 'geopotential_height_500hpa')['ni'] == 9
    path = source._resolve_forecast_sync(cycle, 30, hail)
    assert '/guidance/grefs-24hr/' in str(path)
    assert source._resolve_forecast_sync(cycle, 31, hail) is None
    assert 'local_progress' not in source.cycle_inventory(cycle, [hail])


def test_changed_snapshot_does_not_replace_published_guidance(tmp_path):
    origin = native_guidance(tmp_path / 'input', 'grefs-24hr')
    root = tmp_path / 'out'
    archive = guidance.publish('grefs-24hr', '2026120306', root, origin=origin)
    before = (archive / '.zmetadata').read_bytes()
    value = json.loads((origin / '.zmetadata').read_text())
    value['metadata']['.zattrs']['revision'] = 2
    ingest.write_json(origin / '.zmetadata', value)
    with pytest.raises(ValueError, match='immutable archive preserved'):
        guidance.publish('grefs-24hr', '2026120306', root, origin=origin)
    assert (archive / '.zmetadata').read_bytes() == before


def test_catalog_grid_and_forecast_proxy_select_probability_field_without_decoding(tmp_path, monkeypatch):
    import asyncio
    from types import SimpleNamespace
    from starlette.requests import Request
    from fastapi import HTTPException
    from backend.api.sources.spc_refs import SpcRefsSource
    from backend.api.sources.types import forecast_model
    from backend.api.routers import catalog, zarr_proxy
    from backend.api import readers
    family, cycle = 'grefs-24hr', '2026120306'
    origin = native_guidance(tmp_path / 'inputs', family)
    root = tmp_path / 'out'
    guidance.publish(family, cycle, root, origin=origin)
    source = SpcRefsSource(root)
    alias = ingest.native_field_name(family + '_hail_prob')
    async def inline(owner, function, *args, **kwargs):
        return function(*args, **kwargs)
    async def latest(owner, params):
        assert params['variables'] == alias
        return SimpleNamespace(cycle=cycle)
    monkeypatch.setattr(catalog, 'get_source', lambda key: source)
    monkeypatch.setattr(zarr_proxy, 'get_source', lambda key: source)
    monkeypatch.setattr(catalog, 'run_inventory_io', inline)
    monkeypatch.setattr(forecast_model, 'run_inventory_io', inline)
    monkeypatch.setattr(catalog, 'most_recent_cached', latest)
    monkeypatch.setattr(catalog, 'get_reader', lambda *args: pytest.fail('grid lookup decoded a data array'))
    monkeypatch.setattr(readers, 'get_reader', lambda *args: pytest.fail('grid lookup decoded a data array'))
    request = Request({'type': 'http', 'query_string': b'', 'headers': []})
    async def check():
        result = await catalog.get_grid_info(request, 'SPC_REFS', key=None, cycle=None, fhr=None, variable=alias)
        assert result['grid']['ni'] == 3 and result['grid']['dx'] == 40.635
        result = await catalog.get_grid_info(request, 'SPC_REFS', key=cycle + '_f030', cycle=None, fhr=None, variable=alias)
        assert result['grid']['ni'] == 3
        with pytest.raises(HTTPException) as error:
            await catalog.get_grid_info(request, 'SPC_REFS', key=cycle + '_f031', cycle=None, fhr=None, variable=alias)
        assert error.value.status_code == 404
        chunk = await zarr_proxy.zarr_forecast_chunk('SPC_REFS', cycle, 30, alias + '/0.0')
        assert chunk.body == (origin / 'hail_prob/0.0.0').read_bytes()
        metadata = await zarr_proxy.zarr_forecast_chunk('SPC_REFS', cycle, 30, alias + '/.zarray')
        assert json.loads(metadata.body)['shape'] == [2, 3]
        attrs = await zarr_proxy.zarr_forecast_chunk('SPC_REFS', cycle, 30, alias + '/.zattrs')
        assert json.loads(attrs.body)['units'] == 'percent'
        with pytest.raises(HTTPException):
            await zarr_proxy.zarr_forecast_chunk('SPC_REFS', cycle, 31, alias + '/0.0')
    asyncio.run(check())


def test_local_collection_uses_metadata_cycle_not_native_input_filename(tmp_path, monkeypatch):
    from unittest.mock import Mock
    source = tmp_path / 'refs-spc_19990101_0000.zarr'
    target = tmp_path / 'out/spc_refs/2026120306.zarr'
    monkeypatch.setattr(ingest, 'publish', lambda *args, **kwargs: target)
    sync = Mock(return_value=[])
    monkeypatch.setattr(guidance, 'sync_cycle', sync)
    assert ingest.main(['--input', str(source), '--guidance-input-root', str(tmp_path / 'inputs'),
                        '--root', str(tmp_path / 'out')]) == 0
    assert sync.call_args.args[0] == '2026120306'


def test_other_forecast_models_keep_their_single_grid_compatibility_check(tmp_path):
    from backend.api.sources.types.forecast_model import ForecastModelSource
    cycle = '2026120306'
    for name, dx, hours, fields in [('source_a', 3, [1, 4], ['temperature', 'cape']),
                                    ('source_b', 40.635, [1, 2], ['temperature'])]:
        path = tmp_path / name / (cycle + '.zarr')
        ingest.write_json(path / 'webnmap.json', {'cycle': cycle, 'lead_hours': hours,
            'grid': {'grid_type': 'lambert', 'ni': 3, 'nj': 2, 'dx': dx},
            'config': {'source_id': name.upper(), 'dataset_id': name},
            'products': {field: {'units': '1'} for field in fields}})
    source = ForecastModelSource('LOGICAL_TEST', 'Test', [tmp_path / 'source_a', tmp_path / 'source_b'])
    assert source.forecast_hours(cycle) == [1, 4]
    assert source.forecast_grid(cycle, 'temperature')['dx'] == 3
    assert source._resolve_forecast_sync(cycle, 2, 'temperature') is None


def test_companion_only_honors_global_cooldown_without_holding_a_sleeping_job(tmp_path, monkeypatch):
    import time
    from backend.ingest_pipelines.common import telemetry
    root = tmp_path / 'out'
    ingest.write_json(root / '.spc-http-cooldown.json', {'not_before': time.time() + 900, 'reason': 'HTTP 429'})
    metrics = tmp_path / 'metrics.json'
    monkeypatch.setenv('WEBNMAP_INGEST_METRICS', str(metrics))
    monkeypatch.setattr(guidance, 'sync_cycle', lambda *args, **kwargs: pytest.fail('requested data during cooldown'))
    assert ingest.main(['--guidance-only', '--cycle', '2026120306', '--root', str(root)]) == 75
    assert telemetry.metrics(metrics)['outcome'] == 'waiting'
    assert 'cooldown' in telemetry.metrics(metrics)['waiting_reason']
