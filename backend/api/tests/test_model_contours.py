"""Member/mean extraction, immutable input archives and DB-backed API contracts."""
import asyncio
import copy
import json
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch
import numpy as np
import pytest
import xarray as xr
from backend.ingest_pipelines.forecasts.model_contours import extract_frame, publish_store
from backend.ingest_pipelines.forecasts.dynamical.dynamical_forecasts import process_dataset, _publish_grid, fingerprint


def sample(ensemble=True):
    y, x = np.meshgrid([30., 31., 32.], [-101., -100., -99., -98., -97.], indexing='ij')
    values = 5400 + (x + 101) * 150 + y * 0
    ds = xr.Dataset({'height': (('ensemble_member','lead_time','latitude','longitude'),
        np.stack([values[None], (values + 80)[None]]))},
        coords={'ensemble_member': [0, 1], 'lead_time': [np.timedelta64(6, 'h')],
                'latitude': y[:, 0], 'longitude': x[0]})
    ds.height.attrs['units'] = 'm'
    if not ensemble:
        ds = ds.isel(ensemble_member=0, drop=True)
    cfg = {'source_id': 'DYNAMICAL_GEFS050' if ensemble else 'DYNAMICAL_GFS',
        'dataset_id': 'test', 'mode': 'ensemble' if ensemble else 'deterministic',
        'lead_hours': [6], 'bbox': [-101,30,-97,32], 'minimum_valid_fraction': 1,
        'stored_contours': ['height_500hpa'], 'display_encoding': 'legacy',
        'variables': {'geopotential_height_500hpa': {'source':'height', 'units':'m',
            'statistics': ['mean'] if ensemble else ['identity']}}}
    return process_dataset(ds, np.datetime64('2026-12-03T00'), cfg), cfg


@pytest.mark.parametrize('ensemble', [True, False])
def test_members_mean_geometry_and_labels_metadata(ensemble):
    ds, cfg = sample(ensemble)
    frame = extract_frame(ds, cfg['source_id'], 'height_500hpa', 0)
    assert frame['lead_seconds'] == 21600
    assert frame['valid_time'].hour == 6
    assert len(frame['contours']) == (9 if ensemble else 3)
    for row in frame['contours']:
        assert row['level'] in (5880,5760,5520)
        assert row['coordinates']
        for line in row['coordinates']:
            assert np.isfinite(line).all()
            assert all(-101 <= lon <= -97 and 30 <= lat <= 32 for lon, lat in line)
    if ensemble:
        member = next(r for r in frame['contours'] if r['member_id'] == '0' and r['level'] == 5760)
        mean = next(r for r in frame['contours'] if r['statistic'] == 'mean' and r['level'] == 5760)
        assert mean['coordinates'][0][0][0] == pytest.approx(-101 + (5760 - 5440) / 150)
        assert member['coordinates'][0][0][0] != mean['coordinates'][0][0][0]


def test_missing_data_is_a_hole_and_does_not_get_contoured_as_zero():
    ds, cfg = sample()
    ds['_contour_height_500hpa'][:] = np.nan
    frame = extract_frame(ds, cfg['source_id'], 'height_500hpa', 0)
    assert all(not row['coordinates'] for row in frame['contours'])
    assert frame['metadata']['missing_members'] == ['0', '1']


def test_raw_member_archive_round_trip_and_idempotent_grid_configuration():
    ds, cfg = sample()
    assert '_contour_height_500hpa' not in ds.attrs['products']
    assert ds['_contour_height_500hpa'].dims == ('time','ensemble_member','lat','lon')
    original = copy.deepcopy(cfg); original.pop('stored_contours')
    assert fingerprint(cfg) == fingerprint(original)
    with tempfile.TemporaryDirectory() as root:
        cfg.pop('display_encoding')
        path = _publish_grid(ds, cfg, root)
        with xr.open_zarr(path, decode_times=False) as stored:
            np.testing.assert_equal(stored['_contour_height_500hpa'].values, ds['_contour_height_500hpa'].values)
            assert stored['_contour_height_500hpa'].dtype == np.float32
        with patch('backend.ingest_pipelines.forecasts.model_contours.write_frame', return_value=True) as write:
            assert publish_store(path, cfg, connection=object()) == 1
            assert len(write.call_args.args[1]['contours']) == 9


def test_restricts_models_and_invalid_coordinates():
    ds, _ = sample()
    with pytest.raises(ValueError, match='not supported'):
        extract_frame(ds, 'DYNAMICAL_HRRR', 'height_500hpa', 0)
    ds = ds.assign_coords(lon=ds.lon + 360)
    with pytest.raises(ValueError, match='coordinates'):
        extract_frame(ds, 'DYNAMICAL_GEFS050', 'height_500hpa', 0)


def test_contour_api_is_exact_and_rejects_other_sources(monkeypatch):
    import httpx
    from fastapi import FastAPI
    from backend.api.routers import geometries
    from backend.data_access.postgres import model_contours
    from unittest.mock import AsyncMock
    read = AsyncMock(return_value={'type':'FeatureCollection','features':[]})
    monkeypatch.setattr(model_contours, 'read_frame', read)
    monkeypatch.setattr(geometries, 'get_source', lambda _: object())
    app = FastAPI(); app.include_router(geometries.router, prefix='/geometries')
    async def check():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url='http://test') as client:
            response = await client.get('/geometries/DYNAMICAL_GEFS050/contours?cycle=2026120300&fhr=6')
            assert response.status_code == 200 and response.json()['features'] == []
            read.assert_awaited_once_with('DYNAMICAL_GEFS050', 'height_500hpa', '2026120300', 6, geometry_text=True)
            assert (await client.get('/geometries/DYNAMICAL_HRRR/contours?cycle=2026120300&fhr=6')).status_code == 400
            assert (await client.get('/geometries/DYNAMICAL_GEFS050/contours?cycle=bad&fhr=6')).status_code == 400
            read.return_value = None
            assert (await client.get('/geometries/DYNAMICAL_GEFS050/contours?cycle=2026120300&fhr=9')).status_code == 404
    asyncio.run(check())
