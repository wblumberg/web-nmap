"""Native SPC ingest through the same catalog and forecast-chunk routes as RRFS."""
import asyncio
from collections import Counter
from datetime import datetime, timezone
import json
import shutil
import threading
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
import numcodecs
import numpy as np
import pytest
import requests

from backend.ingest_pipelines.forecasts import spc_refs as ingest
from backend.api.sources.spc_refs import SpcRefsSource


def native_store(tmp_path, hours=(1, 2, 3), extra_fields=()):
    # Intentionally wrong directory date: initialization must come from scalar time.
    path = tmp_path / 'refs-spc_19990101_0000.zarr'
    path.mkdir()
    attrs = dict(GRIB_gridType='lambert', GRIB_Nx=3, GRIB_Ny=2,
        GRIB_DxInMetres=3000., GRIB_DyInMetres=3000., GRIB_LaDInDegrees=38.5,
        GRIB_LoVInDegrees=262.5, GRIB_Latin1InDegrees=38.5, GRIB_Latin2InDegrees=38.5,
        GRIB_latitudeOfFirstGridPointInDegrees=21.138123,
        GRIB_longitudeOfFirstGridPointInDegrees=237.280472)
    metadata = {'.zgroup': {'zarr_format': 2}, '.zattrs': attrs}
    timestamp = datetime(2026, 11, 17, 6, tzinfo=timezone.utc).timestamp()
    arrays = {name: np.full((len(hours), 2, 3), 20 if name != 'z500_mean' else 5400,
        dtype='<f4' if name == 'z500_mean' else '<f2') for name in ingest.FIELDS}
    arrays.update({name: np.ones((len(hours), 2, 3), dtype='<f4') for name in extra_fields})
    arrays.update(time=np.array(timestamp, dtype='<i8'), step=np.array(hours, dtype='<f8'),
        valid_time=timestamp + np.array(hours, dtype='<f8') * 3600)
    for name, data in arrays.items():
        field = name in ingest.FIELDS or name in extra_fields
        compressor = numcodecs.Blosc(cname='zstd', clevel=9, shuffle=1) if field else None
        filters = [dict(id='quantize', dtype=data.dtype.str, astype=data.dtype.str, digits=1)] if field else None
        ameta = dict(zarr_format=2, shape=list(data.shape), chunks=[1, 2, 3] if field else list(data.shape),
            dtype=data.dtype.str, compressor=compressor.get_config() if compressor else None,
            filters=filters, fill_value='NaN' if field else None, order='C')
        aattrs = dict(_ARRAY_DIMENSIONS=['valid_time', 'y', 'x'] if field else ['valid_time'] if data.ndim else [],
            units=ingest.FIELDS.get(name, ('', '1'))[1] if field else 'hours' if name == 'step' else 'seconds since 1970-01-01')
        metadata[name + '/.zarray'] = ameta
        metadata[name + '/.zattrs'] = aattrs
        for key, value in (('.zarray', ameta), ('.zattrs', aattrs)):
            ingest.write_json(path / name / key, value)
        if field:
            for index in range(len(hours)):
                (path / name / f'{index}.0.0').write_bytes(compressor.encode(data[index]))
        else:
            (path / name / '0').write_bytes(data.tobytes())
    ingest.write_json(path / '.zmetadata', dict(zarr_consolidated_format=1, metadata=metadata))
    return path


def test_native_import_and_catalog_proxy_preserve_exact_chunks(tmp_path):
    from backend.api.sources import registry
    from backend.api.routers import catalog, zarr_proxy
    origin = native_store(tmp_path)
    root = tmp_path / 'published'
    result = ingest.publish(origin, root)
    assert result.name == '2026111706.zarr'
    source = SpcRefsSource(root)
    assert source.forecast_hours('2026111706') == [1, 2, 3]
    assert asyncio.run(source.resolve_forecast('2026111706', 0, 'wind_u_500hpa')) is None
    assert {v[0] for v in ingest.FIELDS.values()} <= set(source.variable_map)
    app = FastAPI()
    app.include_router(catalog.router, prefix='/catalog')
    app.include_router(zarr_proxy.router, prefix='/zarr')
    with patch.dict(registry.SOURCES, {'SPC_REFS': source}, clear=True), TestClient(app) as client:
        entry = client.get('/catalog/sources').json()['sources'][0]
        assert entry['source_type'] == 'MODEL_ENS'
        assert entry['zarr_preserve_native_dtype'] and not entry['zarr_cache_decoded']
        assert client.get('/catalog/SPC_REFS/cycles/2026111706/fhrs').json()['fhrs'] == [1, 2, 3]
        base = '/zarr/SPC_REFS/2026111706/fhr/'
        for native, (canonical, units) in ingest.FIELDS.items():
            for index, hour in enumerate((1, 2, 3)):
                chunk = client.get(f'{base}{hour}/{canonical}/0.0')
                assert chunk.status_code == 200
                assert chunk.content == (origin / native / f'{index}.0.0').read_bytes()
            meta = client.get(f'{base}1/{canonical}/.zarray').json()
            assert meta['shape'] == [2, 3] and meta['filters'] is None
            attrs = client.get(f'{base}1/{canonical}/.zattrs').json()
            assert attrs['_ARRAY_DIMENSIONS'] == ['y', 'x'] and attrs['units'] == units
            assert json.loads((result / canonical / '.zarray').read_text())['filters'][0]['id'] == 'quantize'
        assert client.get(f'{base}0/wind_u_500hpa/0.0').status_code == 404
        assert client.get(f'{base}1.5/wind_u_500hpa/0.0').status_code == 404
        grid = client.get('/catalog/SPC_REFS/grid_info?cycle=2026111706&fhr=1').json()['grid']
        assert grid['ni'] == 3 and grid['proj_params']['a'] == 6371229.
    import zarr
    group = zarr.open_group(str(result), mode='r')
    np.testing.assert_array_equal(group['wind_u_500hpa'][:], 20)
    assert ingest.publish(origin, root) == result


def test_incomplete_download_never_publishes_and_can_resume(tmp_path):
    origin = native_store(tmp_path)
    missing = origin / 'v500_mean/2.0.0'
    payload = missing.read_bytes()
    missing.unlink()
    root = tmp_path / 'output'
    with pytest.raises(FileNotFoundError):
        ingest.publish(origin, root)
    assert not list(root.rglob('*.zarr'))
    assert SpcRefsSource(root).forecast_hours('2026111706') == []
    missing.write_bytes(payload)
    assert ingest.publish(origin, root).is_dir()


def test_incremental_forecast_hours_are_immutable_and_resume(tmp_path):
    origin = native_store(tmp_path)
    missing = origin / 'v500_mean/1.0.0'
    payload = missing.read_bytes()
    missing.unlink()
    root = tmp_path / 'output'
    ingest.publish(origin, root, incremental=True)
    source = SpcRefsSource(root)
    assert source.forecast_hours('2026111706', ['wind_u_500hpa', 'wind_v_500hpa']) == [1, 3]
    assert source.cycle_inventory('2026111706')['local_progress'] == {'available': 2, 'expected': 3}
    assert ingest.incomplete_recent_cycles(root, datetime(2026, 11, 17, 12, tzinfo=timezone.utc)) == ['2026111706']
    old = asyncio.run(source.resolve_forecast('2026111706', 1, 'wind_u_500hpa'))
    assert (old / 'wind_u_500hpa/0.0.0').read_bytes() == (origin / 'u500_mean/0.0.0').read_bytes()
    missing.write_bytes(payload)
    ingest.publish(origin, root, incremental=True)
    assert source.forecast_hours('2026111706') == [1, 2, 3]
    assert source.cycle_inventory('2026111706')['local_progress'] == {'available': 3, 'expected': 3}
    assert not ingest.incomplete_recent_cycles(root, datetime(2026, 11, 17, 12, tzinfo=timezone.utc))
    with pytest.raises(ValueError, match='incremental stores'):
        ingest.publish(origin, root)


def test_cycle_mismatch_and_dry_run(tmp_path):
    origin = native_store(tmp_path)
    root = tmp_path / 'output'
    plan = ingest.publish(origin, root, dry_run=True)
    assert plan['chunks'] == 15 and not root.exists()
    with pytest.raises(ValueError, match='metadata says'):
        ingest.publish(origin, root, expected_cycle='2026110300')
    assert not list(root.rglob('*.zarr'))


def test_native_archive_keeps_extra_dimensions_names_and_resumes(tmp_path):
    origin = native_store(tmp_path)
    consolidated = json.loads((origin / '.zmetadata').read_text())
    metadata = consolidated['metadata']
    name = 'prob_t>040'
    array = dict(zarr_format=2, shape=[2, 2, 2, 3], chunks=[1, 1, 2, 3],
                 dtype='<i4', compressor=None, filters=None, fill_value=0,
                 order='C', dimension_separator='/')
    attrs = {'_ARRAY_DIMENSIONS': ['member', 'valid_time_3h', 'y', 'x']}
    metadata[name + '/.zarray'] = array
    metadata[name + '/.zattrs'] = attrs
    ingest.write_json(origin / '.zmetadata', consolidated)
    keys = ingest.chunk_keys(name, array)
    for index, key in enumerate(keys[:-1]):
        path = origin / key
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(np.full((2, 3), index + 1, dtype='<i4').tobytes())
    root = tmp_path / 'output'
    plan = ingest.publish(origin, root, dry_run=True)
    assert name in plan['native_arrays'] and plan['native_chunks'] == 19
    ingest.publish(origin, root, incremental=True)
    partial = root / 'native_spc_refs/.2026111706.partial'
    assert json.loads((partial / 'webnmap-archive.json').read_text())['missing_chunks'] == 1
    assert not (root / 'native_spc_refs/2026111706.zarr').exists()
    assert ingest.incomplete_recent_cycles(root, datetime(2026, 11, 17, 12, tzinfo=timezone.utc)) == ['2026111706']
    last = origin / keys[-1]
    last.parent.mkdir(parents=True, exist_ok=True)
    last.write_bytes(np.full((2, 3), 4, dtype='<i4').tobytes())
    ingest.publish(origin, root, incremental=True)
    archive = root / 'native_spc_refs/2026111706.zarr'
    assert (archive / '.zmetadata').read_bytes() == (origin / '.zmetadata').read_bytes()
    assert json.loads((archive / name / '.zarray').read_text()) == array
    assert all((archive / key).read_bytes() == (origin / key).read_bytes() for key in keys)
    import zarr
    data = zarr.open_group(str(archive), mode='r')[name][:]
    np.testing.assert_array_equal(data[:, :, 0, 0], [[1, 2], [3, 4]])
    assert not ingest.incomplete_recent_cycles(root, datetime(2026, 11, 17, 12, tzinfo=timezone.utc))


def test_native_views_route_exact_time_axes_and_preserve_chunks(tmp_path):
    from backend.api.routers import zarr_proxy, zarr_frame_bundle
    from backend.api.sources import registry
    origin = native_store(tmp_path, hours=(1, 2, 3, 4))
    consolidated = json.loads((origin / '.zmetadata').read_text())
    metadata = consolidated['metadata']
    stamp = datetime(2026, 11, 17, 6, tzinfo=timezone.utc).timestamp()
    extra = {
        'valid_time_3h': (np.array([stamp + 3 * 3600], dtype='<f8'), ['valid_time_3h'], [1]),
        'qpf_prob_t>001': (np.full((1, 2, 3), 0.3, dtype='<f4'), ['valid_time_3h', 'y', 'x'], [1, 2, 3]),
    }
    for name, (data, dims, chunks) in extra.items():
        array = dict(zarr_format=2, shape=list(data.shape), chunks=chunks, dtype=data.dtype.str,
                     compressor=None, filters=None, fill_value=None, order='C')
        if name == 'qpf_prob_t>001':
            array['dimension_separator'] = '/'
        attrs = {'_ARRAY_DIMENSIONS': dims}
        if name == 'valid_time_3h':
            attrs['units'] = 'seconds since 1970-01-01'
        metadata[name + '/.zarray'] = array
        metadata[name + '/.zattrs'] = attrs
        ingest.write_json(origin / name / '.zarray', array)
        ingest.write_json(origin / name / '.zattrs', attrs)
        key = origin / name / ('0' if data.ndim == 1 else '0/0/0')
        key.parent.mkdir(parents=True, exist_ok=True)
        key.write_bytes(data.tobytes())
    ingest.write_json(origin / '.zmetadata', consolidated)
    root = tmp_path / 'output'
    ingest.publish(origin, root, incremental=True)
    source = SpcRefsSource(root)
    alias = ingest.native_field_name('qpf_prob_t>001')
    assert source.forecast_hours('2026111706', [alias]) == [3]
    assert 'local_progress' not in source.cycle_inventory('2026111706', [alias])
    view = root / 'native_views/valid_time_3h/spc_refs/2026111706.zarr'
    assert (view / alias / '0.0.0').stat().st_ino == (root / 'native_spc_refs/2026111706.zarr/qpf_prob_t>001/0/0/0').stat().st_ino
    app = FastAPI()
    app.include_router(zarr_frame_bundle.router, prefix='/zarr')
    app.include_router(zarr_proxy.router, prefix='/zarr')
    with patch.dict(registry.SOURCES, {'SPC_REFS': source}, clear=True), TestClient(app) as client:
        base = f'/zarr/SPC_REFS/2026111706/fhr'
        assert client.get(f'{base}/2/{alias}/0.0').status_code == 404
        response = client.get(f'{base}/3/{alias}/0.0')
        assert response.status_code == 200 and response.content == (origin / 'qpf_prob_t>001/0/0/0').read_bytes()
        assert client.get(f'{base}/3/{alias}/.zarray').json()['shape'] == [2, 3]
        assert client.get(f'/zarr/SPC_REFS/2026111706/frame/3', params={'variables': alias}).status_code == 200


def test_native_fields_publish_and_resume_independently_of_archive(tmp_path):
    from backend.api.routers import zarr_proxy, zarr_frame_bundle
    from backend.api.sources import registry
    origin = native_store(tmp_path, hours=(1, 2, 3))
    consolidated = json.loads((origin / '.zmetadata').read_text())
    metadata = consolidated['metadata']
    stamp = datetime(2026, 11, 17, 6, tzinfo=timezone.utc).timestamp()
    extra = {
        'valid_time_3h': (np.array([stamp + 3 * 3600], dtype='<f8'), ['valid_time_3h'], [1]),
        'qpf_prob_t>001': (np.full((1, 2, 3), 0.3, dtype='<f4'), ['valid_time_3h', 'y', 'x'], [1, 2, 3]),
        'qpf_03h_acc_mean': (np.full((1, 2, 3), 0.7, dtype='<f4'), ['valid_time_3h', 'y', 'x'], [1, 2, 3]),
    }
    for name, (data, dims, chunks) in extra.items():
        array = dict(zarr_format=2, shape=list(data.shape), chunks=chunks, dtype=data.dtype.str,
                     compressor=None, filters=None, fill_value=None, order='C')
        attrs = {'_ARRAY_DIMENSIONS': dims}
        if name == 'valid_time_3h':
            attrs['units'] = 'seconds since 1970-01-01'
        metadata[name + '/.zarray'] = array
        metadata[name + '/.zattrs'] = attrs
        ingest.write_json(origin / name / '.zarray', array)
        ingest.write_json(origin / name / '.zattrs', attrs)
        (origin / name / ('0' if data.ndim == 1 else '0.0.0')).write_bytes(data.tobytes())
    metadata['archival_only/.zarray'] = dict(zarr_format=2, shape=[2, 3], chunks=[2, 3],
        dtype='<f4', compressor=None, filters=None, fill_value=None, order='C')
    metadata['archival_only/.zattrs'] = {'_ARRAY_DIMENSIONS': ['y', 'x']}
    ingest.write_json(origin / '.zmetadata', consolidated)
    delayed = origin / 'qpf_prob_t>001/0.0.0'
    saved = delayed.read_bytes()
    delayed.unlink()
    root = tmp_path / 'output'
    ingest.publish(origin, root, incremental=True)
    source = SpcRefsSource(root)
    mean = ingest.native_field_name('qpf_03h_acc_mean')
    probability = ingest.native_field_name('qpf_prob_t>001')
    assert source.forecast_hours('2026111706', [mean]) == [3]
    assert source.forecast_hours('2026111706', [probability]) == []
    assert not (root / 'native_spc_refs/2026111706.zarr').exists()
    old = asyncio.run(source.resolve_forecast('2026111706', 3, mean))
    old_payload = (old / mean / '0.0.0').read_bytes()
    app = FastAPI()
    app.include_router(zarr_frame_bundle.router, prefix='/zarr')
    app.include_router(zarr_proxy.router, prefix='/zarr')
    with patch.dict(registry.SOURCES, {'SPC_REFS': source}, clear=True), TestClient(app) as client:
        assert client.get(f'/zarr/SPC_REFS/2026111706/fhr/3/{mean}/0.0').content == old_payload
        assert client.get(f'/zarr/SPC_REFS/2026111706/fhr/2/{mean}/0.0').status_code == 404
        delayed.write_bytes(saved)
        ingest.publish(origin, root, incremental=True)
        assert source.forecast_hours('2026111706', [mean, probability]) == [3]
        assert asyncio.run(source.resolve_forecast('2026111706', 3, mean)) == old
        assert (old / mean / '0.0.0').read_bytes() == old_payload
        assert client.get(f'/zarr/SPC_REFS/2026111706/fhr/3/{probability}/0.0').content == saved
        assert client.get('/zarr/SPC_REFS/2026111706/frame/3',
                          params={'variables': f'{mean},{probability}'}).status_code == 200
        assert not (root / 'native_spc_refs/2026111706.zarr').exists()


def test_native_fields_can_publish_without_any_complete_500mb_hour(tmp_path):
    origin = native_store(tmp_path, hours=(1, 2))
    for path in (origin / 'v500_mean').glob('*.0.0'):
        path.unlink()
    root = tmp_path / 'output'
    result = ingest.publish(origin, root, incremental=True)
    assert result.parent == root / 'native_fragments/spc_refs'
    source = SpcRefsSource(root)
    assert source.forecast_hours('2026111706', [ingest.native_field_name('u500_mean')]) == [1, 2]
    assert source.forecast_hours('2026111706', ['wind_v_500hpa']) == []


def test_incremental_reports_when_no_fields_are_available(tmp_path):
    origin = native_store(tmp_path, hours=(1,))
    for field in ingest.FIELDS:
        (origin / field / '0.0.0').unlink()
    with pytest.raises(ValueError, match='no forecast fields are available yet'):
        ingest.publish(origin, tmp_path / 'output', incremental=True)


def test_native_fragments_reject_subsecond_forecast_leads(tmp_path):
    origin = native_store(tmp_path, hours=(1,))
    (origin / 'valid_time/0').write_bytes(np.array(
        [datetime(2026, 11, 17, 7, tzinfo=timezone.utc).timestamp() + 0.5], dtype='<f8').tobytes())
    with pytest.raises(ValueError, match='whole-second leads'):
        ingest.publish(origin, tmp_path / 'output', incremental=True)


def test_native_http_failure_preserves_successful_fields_and_resumes(tmp_path, monkeypatch, caplog):
    # Fail a genuinely new native field, not a duplicate fetch of 500-mb data.
    local = native_store(tmp_path, hours=(1, 2), extra_fields=('u_extra_mean',))
    origin = 'https://example.test/refs.zarr/'
    root = tmp_path / 'output'
    attempts = 0

    def read(source, key):
        nonlocal attempts
        if key == 'u_extra_mean/0.0.0':
            attempts += 1
            if attempts == 1:
                response = requests.Response()
                response.status_code = 502
                response.url = origin + key
                raise requests.HTTPError('502 Bad Gateway', response=response)
        return (local / key).read_bytes()

    monkeypatch.setattr(ingest, 'read_bytes', read)
    with pytest.raises(requests.HTTPError, match='502 Bad Gateway'):
        ingest.publish(origin, root, incremental=True)
    source = SpcRefsSource(root)
    available = ingest.native_field_name('v500_mean')
    failed = ingest.native_field_name('u_extra_mean')
    old = asyncio.run(source.resolve_forecast('2026111706', 1, available))
    assert old is not None
    assert source.forecast_hours('2026111706', [failed]) == []
    assert 'u_extra_mean/0.0.0' in caplog.text
    assert 'rerun to resume' in caplog.text

    ingest.publish(origin, root, incremental=True)
    assert source.forecast_hours('2026111706', [failed]) == [1, 2]
    assert asyncio.run(source.resolve_forecast('2026111706', 1, available)) == old


def test_empty_native_chunk_does_not_block_later_hours_or_axes(tmp_path, monkeypatch, caplog):
    local = native_store(tmp_path, hours=(1, 2, 3), extra_fields=('u_extra_mean',))
    consolidated = json.loads((local / '.zmetadata').read_text())
    metadata = consolidated['metadata']
    stamp = datetime(2026, 11, 17, 9, tzinfo=timezone.utc).timestamp()
    extra = {
        'valid_time_3h': (np.array([stamp], dtype='<f8'), ['valid_time_3h'], [1]),
        'qpf_03h_acc_mean': (np.full((1, 2, 3), 0.7, dtype='<f4'), ['valid_time_3h', 'y', 'x'], [1, 2, 3]),
    }
    for name, (data, dims, chunks) in extra.items():
        metadata[name + '/.zarray'] = dict(zarr_format=2, shape=list(data.shape), chunks=chunks,
            dtype=data.dtype.str, compressor=None, filters=None, fill_value=None, order='C')
        metadata[name + '/.zattrs'] = {'_ARRAY_DIMENSIONS': dims}
        if name == 'valid_time_3h':
            metadata[name + '/.zattrs']['units'] = 'seconds since 1970-01-01'
        path = local / name / ('0' if data.ndim == 1 else '0.0.0')
        path.parent.mkdir(parents=True)
        path.write_bytes(data.tobytes())
    ingest.write_json(local / '.zmetadata', consolidated)
    origin = 'https://example.test/refs.zarr/'
    root = tmp_path / 'output'
    fail = [True]
    calls = []

    def read(source, key):
        calls.append(key)
        if key == 'u_extra_mean/1.0.0' and fail[0]:
            return b''
        return (local / key).read_bytes()

    monkeypatch.setattr(ingest, 'read_bytes', read)
    with pytest.raises(ValueError, match='1 empty native chunk'):
        ingest.publish(origin, root, incremental=True)
    source = SpcRefsSource(root)
    failed = ingest.native_field_name('u_extra_mean')
    other = ingest.native_field_name('v500_mean')
    later_axis = ingest.native_field_name('qpf_03h_acc_mean')
    assert source.forecast_hours('2026111706', [failed]) == [1, 3]
    assert source.forecast_hours('2026111706', [other]) == [1, 2, 3]
    assert source.forecast_hours('2026111706', [later_axis]) == [3]
    old = asyncio.run(source.resolve_forecast('2026111706', 2, other))
    assert 'empty native chunk u_extra_mean/1.0.0' in caplog.text
    fail[0] = False
    calls.clear()
    ingest.publish(origin, root, incremental=True)
    assert source.forecast_hours('2026111706', [failed]) == [1, 2, 3]
    assert asyncio.run(source.resolve_forecast('2026111706', 2, other)) == old
    assert calls.count('v500_mean/1.0.0') == 0


def test_empty_native_archive_chunk_remains_partial_and_resumes(tmp_path, caplog):
    origin = native_store(tmp_path, hours=(1,))
    raw, metadata = ingest.read_metadata(origin)
    key = 'u500_mean/0.0.0'
    chunk = origin / key
    data = chunk.read_bytes()
    chunk.write_bytes(b'')
    root = tmp_path / 'output'
    partial = ingest.archive_native(origin, root, '2026111706', raw, metadata, workers=2)
    assert partial.name == '.2026111706.partial'
    assert json.loads((partial / 'webnmap-archive.json').read_text())['missing_chunks'] == 1
    assert 'empty native archive chunk u500_mean/0.0.0' in caplog.text
    chunk.write_bytes(data)
    assert ingest.archive_native(origin, root, '2026111706', raw, metadata, workers=2).name == '2026111706.zarr'


def test_http_retry_returns_final_status_for_error_reporting():
    retry = ingest.session().get_adapter('https://').max_retries
    # Retries belong to the paced client, never the underlying adapter.
    assert retry.total == 0
    assert ingest.CLIENT.retries == 2


def test_500mb_gateway_failure_resumes_without_refetching_published_hours(tmp_path, monkeypatch):
    local = native_store(tmp_path, hours=(51, 52, 53, 54))
    _, metadata = ingest.read_metadata(local)
    origin = 'https://example.test/refs.zarr/'
    root = tmp_path / 'output'
    directory = root / 'spc_refs'
    directory.mkdir(parents=True)
    date = datetime(2026, 11, 17, 6, tzinfo=timezone.utc)
    grid = ingest.validate_metadata(metadata)
    leads = np.array([51, 52, 53, 54], dtype=float)
    fail, calls = [True], []

    def read(source, key):
        calls.append(key)
        if fail[0] and key == 'v500_mean/2.0.0':
            response = requests.Response()
            response.status_code, response.url = 502, origin + key
            raise requests.HTTPError('502 Bad Gateway', response=response)
        return (local / key).read_bytes()

    monkeypatch.setattr(ingest, 'read_bytes', read)
    arguments = (origin, directory, metadata, grid, date, leads, 'test', 2, leads.tolist())
    with pytest.raises(requests.HTTPError, match='502 Bad Gateway'):
        ingest.publish_hours(*arguments)
    source = SpcRefsSource(root)
    assert source.forecast_hours('2026111706') == [51, 52]
    before = {path.name: (path / 'webnmap.json').read_bytes() for path in directory.glob('*.zarr')}
    fail[0] = False
    calls.clear()
    ingest.publish_hours(*arguments)
    assert source.forecast_hours('2026111706') == [51, 52, 53, 54]
    assert not any(key.endswith(('/0.0.0', '/1.0.0')) for key in calls)
    assert all((directory / name / 'webnmap.json').read_bytes() == content for name, content in before.items())


def test_chunks_are_fetched_once_across_display_native_and_archive(tmp_path, monkeypatch):
    local = native_store(tmp_path, extra_fields=('extra_mean',))
    counts, workers = Counter(), set()
    lock = threading.Lock()

    def read(origin, key):
        with lock:
            counts[key] += 1
            if key.split('/')[0] in (*ingest.FIELDS, 'extra_mean'):
                workers.add(threading.current_thread())
        return (origin / key).read_bytes()

    monkeypatch.setattr(ingest, 'read_bytes', read)
    root = tmp_path / 'output'
    ingest.publish(local, root, incremental=True)
    for name in (*ingest.FIELDS, 'extra_mean'):
        for index in range(3):
            assert counts[f'{name}/{index}.0.0'] == 1
    assert len(workers) <= 4
    archive = root / 'native_spc_refs/2026111706.zarr'
    display = root / 'spc_refs/2026111706_f3600.zarr/geopotential_height_500hpa/0.0.0'
    assert display.read_bytes() == (local / 'z500_mean/0.0.0').read_bytes()
    assert display.stat().st_ino == (archive / 'z500_mean/0.0.0').stat().st_ino
    assert not list((root / 'spc_refs').glob('.*.partial'))


def test_existing_published_chunks_seed_a_lost_cache_without_redownload(tmp_path, monkeypatch):
    local = native_store(tmp_path, extra_fields=('extra_mean',))
    origin = 'https://example.test/refs.zarr/'
    counts = Counter()

    def read(_origin, key):
        counts[key] += 1
        return (local / key).read_bytes()

    monkeypatch.setattr(ingest, 'read_bytes', read)
    root = tmp_path / 'output'
    ingest.publish(origin, root, incremental=True)
    # Simulate a run that predates the shared cache, retaining its publications.
    for path in (root / 'spc_refs').glob('.*.partial'):
        shutil.rmtree(path)
    counts.clear()
    monkeypatch.setattr(ingest, 'remote_archive_ready', lambda *args: True)
    ingest.publish(origin, root, incremental=True)
    assert all(counts[key] == 0 for key in counts if key.split('/')[0] in (*ingest.FIELDS, 'extra_mean'))
    assert (root / 'native_spc_refs/2026111706.zarr').exists()
    for name in (*ingest.FIELDS, 'extra_mean'):
        for index in range(3):
            assert counts[f'{name}/{index}.0.0'] == 0


def test_native_view_failure_is_retried_after_archive_publication(tmp_path):
    origin = native_store(tmp_path)
    root = tmp_path / 'output'
    now = datetime(2026, 11, 17, 12, tzinfo=timezone.utc)
    with patch.object(ingest, 'publish_native_views', side_effect=OSError('link failed')):
        with pytest.raises(OSError, match='link failed'):
            ingest.publish(origin, root, incremental=True)
    archive = root / 'native_spc_refs/2026111706.zarr'
    assert archive.exists()
    assert ingest.incomplete_recent_cycles(root, now) == ['2026111706']
    ingest.publish(origin, root, incremental=True)
    assert json.loads((archive / 'webnmap-archive.json').read_text())['views_complete']
    assert not ingest.incomplete_recent_cycles(root, now)


def test_growing_remote_cycle_preserves_old_hours_and_updates_inventory(tmp_path, monkeypatch):
    first_dir = tmp_path / 'first'
    second_dir = tmp_path / 'second'
    first_dir.mkdir()
    second_dir.mkdir()
    first = native_store(first_dir, hours=(1, 2))
    second = native_store(second_dir, hours=(1, 2, 3))
    active = [first]
    origin = 'https://example.test/refs.zarr/'
    monkeypatch.setattr(ingest, 'read_bytes', lambda source, key: (active[0] / key).read_bytes())
    root = tmp_path / 'output'
    ingest.publish(origin, root, incremental=True)
    old = root / 'spc_refs/2026111706_f3600.zarr'
    payload = (old / 'wind_u_500hpa/0.0.0').read_bytes()
    manifest_path = old / 'webnmap.json'
    manifest = json.loads(manifest_path.read_text())
    manifest['expected_lead_hours'] = [1.0, 2.0]
    ingest.write_json(manifest_path, manifest)
    active[0] = second
    ingest.publish(origin, root, incremental=True)
    assert (old / 'wind_u_500hpa/0.0.0').read_bytes() == payload
    source = SpcRefsSource(root)
    assert source.forecast_hours('2026111706') == [1, 2, 3]
    assert source.cycle_inventory('2026111706')['local_progress'] == {'available': 3, 'expected': 60}
    assert ingest.incomplete_recent_cycles(root, datetime(2026, 11, 17, 12, tzinfo=timezone.utc)) == ['2026111706']
    assert not (root / 'native_spc_refs/2026111706.zarr').exists()

    metadata = json.loads((second / '.zmetadata').read_text())
    metadata['metadata']['u500_mean/.zarray']['compressor']['clevel'] = 1
    ingest.write_json(second / '.zmetadata', metadata)
    with pytest.raises(ValueError, match='incompatible u500_mean metadata'):
        ingest.publish(origin, root, incremental=True)


def test_remote_metadata_retries_truncated_json(monkeypatch, tmp_path):
    origin = native_store(tmp_path)
    raw = (origin / '.zmetadata').read_bytes()
    monkeypatch.setattr(ingest, 'read_bytes', lambda origin, key: raw[:100])
    monkeypatch.setattr(ingest.time, 'sleep', lambda delay: None)
    class Response:
        content = raw
        def raise_for_status(self):
            pass
    class Session:
        def get(self, url, **kwargs):
            assert kwargs['headers']['Cache-Control'] == 'no-cache'
            assert 'webnmap_metadata_retry' in kwargs['params']
            return Response()
    monkeypatch.setattr(ingest, 'session', lambda: Session())
    result, metadata = ingest.read_metadata('https://example.test/store/')
    assert result == raw and 'step/.zarray' in metadata


def test_archive_preserves_partial_when_provider_metadata_changes(tmp_path, monkeypatch):
    source = native_store(tmp_path)
    origin = 'https://example.test/refs.zarr/'
    raw = (source / '.zmetadata').read_bytes()
    initial = json.loads(raw)
    updated = json.loads(raw)
    updated['metadata']['.zattrs']['revision'] = 2
    later = json.dumps(updated).encode()
    monkeypatch.setattr(ingest, 'read_bytes', lambda origin, key: (source / key).read_bytes())
    monkeypatch.setattr(ingest, 'read_metadata', lambda origin: (later, updated['metadata']))
    root = tmp_path / 'output'
    ingest.prepare_native_archive(origin, root, '2026111706', raw)
    stage = ingest.archive_native(origin, root, '2026111706', raw, initial['metadata'], 2)
    assert stage.name == '.2026111706.partial'
    assert not (root / 'native_spc_refs/2026111706.zarr').exists()
    ingest.prepare_native_archive(origin, root, '2026111706', later)
    assert len(list((root / 'native_spc_refs').glob('.2026111706.*.previous'))) == 1
    archive = ingest.archive_native(origin, root, '2026111706', later, updated['metadata'], 2)
    assert archive.name == '2026111706.zarr'
    assert (archive / '.zmetadata').read_bytes() == later


@pytest.mark.parametrize(('init_hour', 'counts'), [
    (0, (5, 4, 2)), (6, (4, 3, 1)), (12, (5, 4, 2)), (18, (4, 3, 1)),
])
def test_remote_archive_waits_for_all_complete_time_axes(init_hour, counts):
    shapes = dict(valid_time=60, valid_time_3h=20, valid_time_4h_overlap=57,
                  valid_time_6h=10, valid_time_12h=counts[0],
                  valid_time_24h_overlap_12h=counts[1], valid_time_48h_overlap_12h=counts[2])
    metadata = {f'{axis}/.zarray': {'shape': [count]} for axis, count in shapes.items()}
    date = datetime(2026, 11, 17, init_hour, tzinfo=timezone.utc)
    leads = np.arange(1, 61, dtype=float)
    assert ingest.remote_archive_ready(metadata, date, leads)
    metadata['valid_time_4h_overlap/.zarray']['shape'] = [56]
    assert not ingest.remote_archive_ready(metadata, date, leads)


def test_existing_legacy_cycle_is_not_backfilled(tmp_path):
    origin = native_store(tmp_path)
    root = tmp_path / 'output'
    ingest.publish(origin, root, incremental=True)
    (root / 'native_spc_refs').rename(root / 'saved_archive')
    ingest.publish(origin, root, incremental=True)
    assert not (root / 'native_spc_refs').exists()
    # Scheduled full-fidelity ingestion explicitly backfills the native archive
    # even when older display-only hours already exist.
    ingest.publish(origin, root, incremental=True, archive_all=True)
    archive = root / 'native_spc_refs/2026111706.zarr'
    assert (archive / '.zmetadata').read_bytes() == (origin / '.zmetadata').read_bytes()
    assert json.loads((archive / 'webnmap-archive.json').read_text())['views_complete']


def test_scheduled_full_archive_resumes_members_and_never_downloads_completed_chunks_twice(tmp_path, monkeypatch):
    from datetime import timedelta
    from types import SimpleNamespace
    from backend.ingest_pipelines.forecasts import spc_refs_schedule as schedule
    from backend.ingest_pipelines.forecasts.spc_http import RequestGate

    origin = native_store(tmp_path, hours=tuple(range(1, 61)), extra_fields=('extra_native_field',))
    consolidated = json.loads((origin / '.zmetadata').read_text())
    metadata = consolidated['metadata']
    stamp = datetime(2026, 11, 17, 6, tzinfo=timezone.utc).timestamp()
    axes = {'valid_time_3h': range(3, 61, 3), 'valid_time_4h_overlap': range(4, 61),
            'valid_time_6h': range(6, 61, 6), 'valid_time_12h': range(18, 61, 12),
            'valid_time_24h_overlap_12h': range(30, 61, 12), 'valid_time_48h_overlap_12h': [54]}
    for name, hours in axes.items():
        values = stamp + np.asarray(hours, dtype='<f8') * 3600
        metadata[name + '/.zarray'] = dict(zarr_format=2, shape=[len(values)], chunks=[len(values)],
            dtype='<f8', compressor=None, filters=None, fill_value=None, order='C')
        metadata[name + '/.zattrs'] = dict(_ARRAY_DIMENSIONS=[name], units='seconds since 1970-01-01')
        (origin / name).mkdir()
        (origin / name / '0').write_bytes(values.tobytes())
    name = 'member_field'
    array = dict(zarr_format=2, shape=[2, 60, 2, 3], chunks=[1, 1, 2, 3], dtype='<i4',
                 compressor=None, filters=None, fill_value=0, order='C')
    metadata[name + '/.zarray'] = array
    metadata[name + '/.zattrs'] = dict(_ARRAY_DIMENSIONS=['member', 'valid_time', 'y', 'x'])
    keys = ingest.chunk_keys(name, array)
    (origin / name).mkdir()
    for index, key in enumerate(keys[:-1]):
        (origin / key).write_bytes(np.full((2, 3), index + 1, dtype='<i4').tobytes())
    ingest.write_json(origin / '.zmetadata', consolidated)
    reads = Counter()

    def read_bytes(url, key):
        reads[key] += 1
        return (origin / key).read_bytes()

    monkeypatch.setattr(ingest, 'read_bytes', read_bytes)
    monkeypatch.setattr(schedule.CLIENT, 'gate', RequestGate())
    heads = []

    def head(*args, **kwargs):
        heads.append(args)
        return 200, {'Last-Modified': 'Tue, 17 Nov 2026 09:45:00 GMT'}

    monkeypatch.setattr(schedule.CLIENT, 'head', head)
    now = [datetime(2026, 11, 17, 10, tzinfo=timezone.utc)]
    args = SimpleNamespace(root=tmp_path / 'published', schedule_state_dir=None,
                           workers=2, incremental=True, dry_run=False)
    run = lambda: schedule.run_scheduled(args, clock=lambda: now[0])
    assert run() == [{'cycle': '2026111706', 'status': 'incomplete'}]
    assert not (args.root / 'native_spc_refs/2026111706.zarr').exists()
    (origin / keys[-1]).write_bytes(np.full((2, 3), len(keys), dtype='<i4').tobytes())
    now[0] += timedelta(minutes=15)
    assert run() == [{'cycle': '2026111706', 'status': 'complete'}]
    archive = args.root / 'native_spc_refs/2026111706.zarr'
    for field in ingest.native_arrays(metadata):
        for key in ingest.chunk_keys(field, metadata[field + '/.zarray']):
            assert (archive / key).read_bytes() == (origin / key).read_bytes()
            assert reads[key] == (2 if key == keys[-1] else 1), key
    before = reads.copy()
    now[0] += timedelta(minutes=15)
    assert run() == []
    assert reads == before and len(heads) == 2


def test_filters_only_drop_verified_identity_quantize():
    from backend.api.routers.zarr_proxy import _delivery_filters
    identity = dict(id='quantize', digits=1, dtype='<f2', astype='<f2')
    assert _delivery_filters(dict(dtype='<f2', filters=[identity])) is None
    changed = {**identity, 'astype': '<f4'}
    assert _delivery_filters(dict(dtype='<f2', filters=[changed])) == [changed]
    unknown = dict(id='delta', dtype='<f2')
    assert _delivery_filters(dict(dtype='<f2', filters=[unknown, identity])) == [unknown]


def test_url_encoding_and_chunk_separators():
    assert ingest.chunk_keys('bliz_prob_t<0p250_t>035', dict(shape=[2, 3], chunks=[1, 3], dimension_separator='/')) == [
        'bliz_prob_t<0p250_t>035/0/0', 'bliz_prob_t<0p250_t>035/1/0']
    with patch.object(ingest, 'session') as session:
        ingest.read_bytes('https://example.test/store/', 'bliz_prob_t<0p250_t>035/0.0')
        assert session.return_value.get.call_args.args[0].endswith('/bliz_prob_t%3C0p250_t%3E035/0.0')
    with pytest.raises(ValueError, match='Unsafe'):
        ingest.read_bytes('https://example.test/store/', '../escape')
