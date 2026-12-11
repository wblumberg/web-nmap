"""Forecast normalization/statistics and ordinary WebNMAP Zarr v2 compatibility."""
import asyncio
import contextlib
import copy
import io
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
import xarray as xr
import zarr

from backend.ingest_pipelines.common import ensemble as ens
from backend.ingest_pipelines.forecasts.dynamical.dynamical_forecasts import (
    grid_definition, load_config, process_dataset, publish, select_forecast, run,
)
from backend.api.readers.zarr_reader import ZarrReader
from backend.api.sources.dynamical_forecasts import make_dynamical_sources


def config():
    return {'dataset_id':'test-forecast','source_id':'DYNAMICAL_GEFS025',
            'mode':'ensemble','cycle':'2026-11-10T00:00:00Z','bbox':[-100,30,-99,31],
            'lead_hours':[0,6,12],'minimum_members':2,'minimum_valid_fraction':0.5,
            'variables':{'temperature_2m':{'source':'temperature_2m','input_units':'degree_Celsius',
                'statistics':['mean','spread',{'type':'percentile','q':.9,'name':'p90'},
                    {'type':'probability_exceedance','threshold':2,'name':'prob_gt_2'}]}}}


def dataset():
    values=np.broadcast_to(np.array([1,3,5],dtype='float32')[None,:,None,None,None],(1,3,3,3,3)).copy()
    ds=xr.Dataset({'temperature_2m':(('init_time','ensemble_member','lead_time','latitude','longitude'),values)},
         coords={'init_time':[np.datetime64('2026-11-10')],'ensemble_member':[0,1,2],
                 'lead_time':np.array([0,6,12],dtype='timedelta64[h]'),
                 'latitude':[31.,30.5,30.],'longitude':[260.,260.5,261.]})
    ds.temperature_2m.attrs['units']='degree_Celsius'
    return ds


def processed(cfg=None, ds=None):
    cfg=cfg or config()
    selected, cycle=select_forecast(ds if ds is not None else dataset(),cfg)
    return process_dataset(selected,cycle,cfg)


class EnsembleStatisticsTests(unittest.TestCase):
    def test_missing_members_are_excluded_from_probability(self):
        da=xr.DataArray([np.nan,3.,5.],dims='ensemble_member')
        self.assertEqual(float(ens.probability_exceedance(da,2,'ensemble_member')),1)
        self.assertEqual(float(ens.probability_in_range(da,3,6,'ensemble_member')),1)
        self.assertTrue(np.isnan(ens.probability_exceedance(da*float('nan'),2,'ensemble_member')))

    def test_scalar_percentile_and_dask_dimension_inference(self):
        da=dataset().temperature_2m.isel(init_time=0).chunk({'ensemble_member':-1})
        self.assertEqual(ens.infer_ensemble_dims(da).member_dim,'ensemble_member')
        self.assertAlmostEqual(float(ens._ordered_quantile(da,.9,'ensemble_member').isel(lead_time=0,latitude=0,longitude=0).compute()),4.6,places=5)

    def test_neighborhood_missing_is_not_a_non_event(self):
        da=xr.DataArray(np.array([[[np.nan,np.nan],[np.nan,np.nan]],[[5,5],[5,5]]]),dims=('member','y','x'))
        probability=ens.neighborhood_probability_exceedance(da,2,1,1)
        np.testing.assert_allclose(probability,1)


class ForecastProcessingTests(unittest.TestCase):
    def test_conus_order_orientation_units_and_grid(self):
        out=processed()
        self.assertEqual(out.temperature_2m_mean.dims,('time','lat','lon'))
        np.testing.assert_array_equal(out.lat,[30,30.5,31])
        np.testing.assert_array_equal(out.lon,[-100,-99.5,-99])
        self.assertEqual(out.attrs['ni'],3)
        self.assertEqual(out.attrs['nj'],3)
        self.assertEqual(out.attrs['init_time'],'2026111000')
        self.assertEqual(out.time.attrs['units'],'hours since 2026-11-10 00:00:00')
        self.assertAlmostEqual(float(out.temperature_2m_mean.isel(time=0,lat=0,lon=0).compute()),3)
        self.assertAlmostEqual(float(out.temperature_2m_p90.isel(time=0,lat=0,lon=0).compute()),4.6,places=5)
        self.assertAlmostEqual(float(out.temperature_2m_prob_gt_2.isel(time=0,lat=0,lon=0).compute()),200/3,places=4)
        self.assertEqual(out.temperature_2m_prob_gt_2.attrs['units'],'percent')
        self.assertTrue(hasattr(out.temperature_2m_mean.data,'dask'))

    def test_all_native_leads_include_initialization_and_long_range(self):
        cfg = config()
        cfg['lead_hours'] = 'all'
        ds = dataset().assign_coords(lead_time=np.array([0, 3, 384], dtype='timedelta64[h]'))
        out = processed(cfg, ds)
        np.testing.assert_array_equal(out.time, [0, 3, 384])
        self.assertEqual(float(out.temperature_2m_mean.isel(time=0, lat=0, lon=0)), 3)

    def test_all_leads_are_published_and_source_timeline_spans_horizon(self):
        cfg = config(); cfg['lead_hours'] = 'all'
        remote = dataset().assign_coords(lead_time=np.array([0, 3, 384], dtype='timedelta64[h]'))
        with tempfile.TemporaryDirectory() as name, patch(
                'backend.ingest_pipelines.forecasts.dynamical.dynamical_forecasts.open_remote', return_value=remote), contextlib.redirect_stdout(io.StringIO()):
            path = run(cfg, name)
            manifest = json.loads((path / 'webnmap.json').read_text())
            self.assertEqual(manifest['lead_hours'], [0, 3, 384])
            self.assertEqual(make_dynamical_sources(name)[cfg['source_id']].timeline_hours, 384)

    def test_declared_missing_initialization_is_recorded_without_hiding_other_missing_frames(self):
        for missing_step, allowed in [(0, False), (0, True), (1, True)]:
            cfg = config()
            cfg['variables']['temperature_2m']['allow_missing_initialization'] = allowed
            ds = dataset(); ds.temperature_2m.values[:, :, missing_step, :, :] = np.nan
            with tempfile.TemporaryDirectory() as name:
                if missing_step == 0 and allowed:
                    path = publish(processed(cfg, ds), cfg, name)
                    manifest = json.loads((path / 'webnmap.json').read_text())
                    self.assertEqual(manifest['unavailable_lead_hours'], {'temperature_2m': [0]})
                    with xr.open_zarr(path, chunks=None, decode_timedelta=False) as stored:
                        self.assertTrue(np.isnan(stored.temperature_2m_mean.isel(time=0)).all())
                        self.assertEqual(stored.sizes['time'], 3)
                else:
                    with self.assertRaisesRegex(ValueError, 'entire lead frame'):
                        publish(processed(cfg, ds), cfg, name)

    def test_data_order_moves_with_coordinates(self):
        ds=dataset()
        ds.temperature_2m.values[:,:,:,0,:]=11
        out=processed(ds=ds)
        self.assertAlmostEqual(float(out.temperature_2m_mean.isel(time=0,lat=-1,lon=0).compute()),11)

    def test_deterministic_identity_without_fake_members(self):
        cfg=config();cfg['mode']='deterministic'
        cfg['variables']['temperature_2m']['statistics']=['identity']
        out=processed(cfg,dataset().isel(ensemble_member=0,drop=True))
        self.assertIn('temperature_2m',out)
        self.assertNotIn('ensemble_member',out.dims)
        self.assertEqual(out.attrs['selected_member_count'],0)
        self.assertEqual(float(out.temperature_2m.isel(time=0,lat=0,lon=0)),1)

    def test_members_coverage_mask_and_threshold_units(self):
        ds=dataset();ds.temperature_2m.values[:,0:2,:,0,0]=np.nan
        cfg=config();cfg['minimum_valid_fraction']=1
        out=processed(cfg,ds)
        self.assertTrue(np.isnan(out.temperature_2m_mean.isel(time=0,lat=-1,lon=0)))
        cfg['variables']['temperature_2m']['input_units']='K'
        with self.assertRaisesRegex(ValueError,'expected K'):
            processed(cfg,ds)

    def test_unavailable_leads_and_mismatched_mode_fail(self):
        cfg=config();cfg['lead_hours']=[5]
        with self.assertRaisesRegex(ValueError,'unavailable'):
            select_forecast(dataset(),cfg)
        cfg=config();cfg['mode']='deterministic'
        with self.assertRaisesRegex(ValueError,'collapse'):
            select_forecast(dataset(),cfg)

    def test_vertical_selectors_and_irregular_grid(self):
        ds=dataset().expand_dims(pressure_level=[500,850])
        cfg=config()
        with self.assertRaisesRegex(ValueError,'unresolved'):
            processed(cfg,ds)
        cfg['selectors']={'pressure_level':500}
        self.assertIn('temperature_2m_mean',processed(cfg,ds))
        with self.assertRaisesRegex(ValueError,'uniformly'):
            grid_definition(dataset().assign_coords(longitude=[0,1,3]))

    def test_pmm_range_and_member_statistics(self):
        cfg=config();cfg['variables']['temperature_2m']['statistics']=[
            'pmm',{'type':'probability_in_range','lower':2,'upper':6,'name':'range'},
            {'type':'member','value':0,'name':'control'}]
        out=processed(cfg)
        self.assertTrue(np.isfinite(out.temperature_2m_pmm.compute()).all())
        self.assertEqual(float(out.temperature_2m_control.isel(time=0,lat=0,lon=0)),1)
        self.assertAlmostEqual(float(out.temperature_2m_range.isel(time=0,lat=0,lon=0)),200/3,places=4)

    def test_neighborhood_coverage_uses_neighbors_and_complete_windows(self):
        ds=dataset();ds.temperature_2m.values[:,:,:,1,1]=np.nan
        cfg=config();cfg['minimum_valid_fraction']=1
        cfg['variables']['temperature_2m']['statistics']=[{
            'type':'neighborhood_probability','threshold':2,'radius_x':1,'radius_y':1,
            'time_window_steps':2,'name':'neighborhood'}]
        out=processed(cfg,ds)
        self.assertTrue(np.isnan(out.temperature_2m_neighborhood.isel(time=0,lat=1,lon=1)))
        self.assertAlmostEqual(float(out.temperature_2m_neighborhood.isel(time=1,lat=1,lon=1)),200/3,places=4)
        cfg['lead_hours']=[0,6,15]
        with self.assertRaisesRegex(ValueError,'uniformly spaced lead_hours'):
            processed(cfg,ds.assign_coords(lead_time=np.array([0,6,15],dtype='timedelta64[h]')))

    def test_latest_falls_back_only_when_input_coverage_is_incomplete(self):
        previous=dataset().assign_coords(init_time=[np.datetime64('2026-11-09')])
        latest=dataset();latest.temperature_2m.values[:]=np.nan
        remote=xr.concat([previous,latest],dim='init_time')
        cfg=config();cfg['cycle']='latest'
        with tempfile.TemporaryDirectory() as name, patch(
                'backend.ingest_pipelines.forecasts.dynamical.dynamical_forecasts.open_remote', return_value=remote), contextlib.redirect_stdout(io.StringIO()):
            path=run(cfg,name)
            self.assertEqual(path.name,'2026110900.zarr')
            self.assertFalse((path.parent/'2026111000.zarr').exists())

    def test_config_presets_are_loadable(self):
        root=Path(__file__).resolve().parents[3]/'settings/field_recipes/dynamical_org/basic_fields'
        for path in root.glob('*_conus.yaml'):
            cfg=load_config(path)
            self.assertEqual(cfg['bbox'],[-130,20,-60,55])
            self.assertIn('dataset_id',cfg)

    def test_zarr2_publish_reader_forecast_hours_and_source_discovery(self):
        cfg=config();out=processed(cfg)
        with tempfile.TemporaryDirectory() as name:
            path=publish(out,cfg,name)
            self.assertTrue((path/'.zmetadata').is_file())
            group=zarr.open_group(str(path),mode='r')
            self.assertEqual(group['temperature_2m_mean'].chunks,(1,3,3))
            self.assertEqual(publish(out,cfg,name),path)
            changed=copy.deepcopy(cfg);changed['minimum_valid_fraction']=1
            with self.assertRaisesRegex(ValueError,'another configuration'):
                publish(out,changed,name)
            reader=ZarrReader()
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(asyncio.run(reader.list_forecast_hours(path)),[0,6,12])
                grid=asyncio.run(reader.read_grid_info(path))
                result=asyncio.run(reader.read_gridded(path,{'temperature':'temperature_2m_mean'},fhr=6))[0]
                sources=make_dynamical_sources(name)
                times=asyncio.run(sources[cfg['source_id']].list_times())
            self.assertEqual((grid.ni,grid.nj),(3,3))
            self.assertEqual(result.fhr,6)
            self.assertEqual(result.valid_time,'2026-11-10T06:00:00Z')
            self.assertEqual(result.data.size,9)
            self.assertEqual(times[0].cycle,'2026111000')
            physical=result.data*result.scale_factor+result.add_offset
            np.testing.assert_allclose(physical,3,atol=0.001)

    def test_forecast_http_chunk_proxy_uses_backend_zarr_version(self):
        # Some source modules allocate DB engines at import time; provide
        # a syntactically valid DSN without making any database connection.
        with patch.dict(os.environ, {'TIMESCALE_CONN': 'postgresql+asyncpg://unused:unused@localhost/unused'}):
            from backend.api.routers.zarr_proxy import zarr_forecast_chunk, _serve_slow_path
        from numcodecs import Blosc
        cfg=config()
        with tempfile.TemporaryDirectory() as name:
            path=publish(processed(cfg),cfg,name)
            with contextlib.redirect_stdout(io.StringIO()):
                source=make_dynamical_sources(name)[cfg['source_id']]
            with patch('backend.api.routers.zarr_proxy.get_source',return_value=source):
                metadata=asyncio.run(zarr_forecast_chunk(cfg['source_id'],'2026111000',6,'temperature_2m_mean/.zarray'))
                meta=json.loads(metadata.body)
                self.assertEqual(meta['shape'],[3,3])
                self.assertEqual(meta['dtype'],'<i2')
                attributes=asyncio.run(zarr_forecast_chunk(cfg['source_id'],'2026111000',6,'temperature_2m_mean/.zattrs'))
                attrs=json.loads(attributes.body)
                chunk=asyncio.run(zarr_forecast_chunk(cfg['source_id'],'2026111000',6,'temperature_2m_mean/0.0'))
                raw=np.frombuffer(Blosc().decode(chunk.body),dtype=meta['dtype'])
                values=raw.astype('float64')*attrs['scale_factor']+attrs['add_offset']
                np.testing.assert_allclose(values,3)
            # Explicitly exercise the slower multi-time chunk path too.
            slow=Path(name)/'slow.zarr'
            xr.Dataset({'field':(('time','lat','lon'),np.arange(8,dtype='float32').reshape(2,2,2))}).to_zarr(
                slow,zarr_format=2,encoding={'field':{'chunks':(2,2,2)}})
            packed=_serve_slow_path(str(slow),'field','0.0',1)
            np.testing.assert_allclose(np.frombuffer(Blosc().decode(packed),dtype='float32'),[4,5,6,7])

    def test_incomplete_cycles_are_not_published(self):
        ds=dataset();ds.temperature_2m.values[:,:,1,:,:]=np.nan
        cfg=config();out=processed(cfg,ds)
        with tempfile.TemporaryDirectory() as name:
            with self.assertRaisesRegex(ValueError,'entire lead frame'):
                publish(out,cfg,name)
            self.assertFalse(list(Path(name).rglob('*.zarr')))
            self.assertFalse(list(Path(name).rglob('.processing-*')))

    def test_output_size_guard(self):
        cfg=config();cfg['max_output_gib']=1e-12
        with tempfile.TemporaryDirectory() as name:
            with self.assertRaisesRegex(ValueError,'max_output_gib'):
                publish(processed(cfg),cfg,name)
