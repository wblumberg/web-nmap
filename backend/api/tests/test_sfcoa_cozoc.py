"""Merged frames share the SPC source without losing revision/forecast precedence."""
import asyncio
from datetime import datetime, timezone
import json
from pathlib import Path

from backend.api.sources.sfcoa_hrrr import SfcoaHrrrSource
from backend.api.sources.types.inventory_snapshot import invalidate_inventory

VALID = '2026-12-07T00:00:00Z'


def frame(root, revision, digest, *, base=None, lead=0, complete=True):
    path = root/f'sfcoa_hrrr_20261207_0000_{revision}_{digest}.zarr'
    path.mkdir(parents=True)
    (path/'.zmetadata').write_text('{}')
    attrs = dict(valid_time=VALID, analysis_revision=revision)
    if base:
        attrs.update(cozoc_merge=dict(schema='sfcoa-cozoc-2d-v1', spc_store_name=base.name,
            spc_store_mtime_ns=base.stat().st_mtime_ns, forecast_hour=lead),
            cozoc_fields={'cozoc_omega_total_500mb': {'units':'Pa s-1'}})
        if complete: (path/'_SUCCESS').write_text('{}')
    (path/'.zattrs').write_text(json.dumps(attrs))
    return path


def frames(source):
    invalidate_inventory(source)
    return asyncio.run(source.list_times())


def test_native_and_merged_slots_revision_updates_and_immutable_urls(tmp_path):
    original, merged = tmp_path/'native', tmp_path/'merged'
    first = frame(original, 'firstguess', '0'*16)
    source = SfcoaHrrrSource(original, merged)
    assert frames(source)[0].path == first
    combined = frame(merged, 'firstguess', '1'*16, base=first)
    assert frames(source)[0].path == combined
    assert source.key_for_path(first) is None
    assert source.key_for_path(combined) == source._key(combined)
    assert source.variable_map['cozoc_omega_total_500mb'] == 'cozoc_omega_total_500mb'
    final = frame(original, 'final', '2'*16)
    assert frames(source)[0].path == final
    assert source.key_for_path(combined) is None
    final_combined = frame(merged, 'final', '3'*16, base=final)
    assert frames(source)[0].path == final_combined
    for path in (first, combined, final, final_combined):
        assert asyncio.run(source.get_path(source._key(path))) == path
    assert asyncio.run(source.get_path('20261207_0000')) == final_combined
    assert asyncio.run(source.get_path('../../outside')) is None
    assert tuple(source.watch_directories) == (original, merged)
    assert source.zarr_preserve_native_dtype is True


def test_shortest_lead_wins_and_incomplete_publications_stay_hidden(tmp_path):
    original, merged = tmp_path/'native', tmp_path/'merged'
    native = frame(original, 'final', '0'*16)
    forecast = frame(merged, 'final', '1'*16, base=native, lead=2)
    source = SfcoaHrrrSource(original, merged)
    assert frames(source)[0].path == forecast
    analysis = frame(merged, 'final', '2'*16, base=native, lead=0)
    later_forecast = frame(merged, 'final', '3'*16, base=native, lead=1)
    assert frames(source)[0].path == analysis
    assert source.key_for_path(later_forecast) is None
    incomplete = frame(merged, 'final', '4'*16, base=native, complete=False)
    assert asyncio.run(source.get_path(source._key(incomplete))) is None
    assert frames(source)[0].path == analysis
    assert asyncio.run(source.list_times(after=datetime(2026, 12, 7, 1, tzinfo=timezone.utc))) == []


def test_catalog_opt_in_and_retained_merged_frames(tmp_path, monkeypatch):
    original, merged = tmp_path/'native', tmp_path/'merged'
    native = frame(original, 'final', '0'*16)
    combined = frame(merged, 'final', '1'*16, base=native)
    (merged/'cozoc-catalog.json').write_text(json.dumps({'fields':{'cozoc_omega_total_500mb':{}, '../escape':{}}}))
    source = SfcoaHrrrSource(original)
    assert 'cozoc_omega_total_500mb' not in source.variable_map
    monkeypatch.setenv('WEBNMAP_SFCOA_HRRR_COZOC_ROOT', str(merged))
    source = SfcoaHrrrSource(original)
    assert 'cozoc_omega_total_500mb' in source.variable_map
    assert '../escape' not in source.variable_map
    # Original SPC retention must not invalidate a self-contained merged frame.
    import shutil
    shutil.rmtree(native)
    assert frames(source)[0].path == combined


def test_merged_native_and_cozoc_chunks_use_the_same_2d_transport(tmp_path):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from numcodecs import Blosc
    import numpy as np
    import zarr
    from unittest.mock import patch
    from backend.api.routers import zarr_proxy
    original, merged = tmp_path/'native', tmp_path/'merged'
    native = frame(original, 'final', '0'*16)
    combined = frame(merged, 'final', '1'*16, base=native)
    group = zarr.open_group(str(combined), mode='a')
    expected = np.array([[0., -.25, np.nan], [.125, .5, 1.]], dtype='<f4')
    q = zarr.open_group(str(combined), mode='a').create_dataset('cozoc_omega_total_500mb',
        data=expected, chunks=(2, 3), compressor=Blosc(cname='zstd'))
    q.attrs.update(_ARRAY_DIMENSIONS=['y','x'], units='Pa s-1', pressure_pa=50000.)
    group.create_dataset('ml_cape', data=np.ones((2,3), dtype='<f2'), chunks=(2,3))
    zarr.consolidate_metadata(str(combined))
    source = SfcoaHrrrSource(original, merged)
    selected = frames(source)[0]
    app = FastAPI(); app.include_router(zarr_proxy.router, prefix='/zarr')
    with patch.object(zarr_proxy, 'get_source', return_value=source), TestClient(app) as client:
        base = f'/zarr/SPC_SFCOA_HRRR/{selected.key}'
        index = client.get(base+'/.zmetadata').json()['metadata']
        for name in ('cozoc_omega_total_500mb','ml_cape'):
            meta = client.get(base+'/'+name+'/.zarray').json()
            assert meta['shape'] == meta['chunks'] == [2,3]
            assert index[name+'/.zarray'] == meta
            response = client.get(base+'/'+name+'/0.0')
            assert response.status_code == 200
            assert response.content == (combined/name/'0.0').read_bytes()
        raw = client.get(base+'/cozoc_omega_total_500mb/0.0').content
        decoded = np.frombuffer(Blosc().decode(raw), dtype='<f4').reshape(2,3)
        np.testing.assert_array_equal(decoded, expected)
