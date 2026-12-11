"""Scientific semantics and complete requested-product catalog regression tests."""
from backend.configuration_io import load_document
import copy
import json
import unittest
from pathlib import Path

import numpy as np
import xarray as xr

from backend.ingest_pipelines.forecasts.dynamical.forecast_diagnostics import (
    relative_humidity, snow_depth, ptype_from_flags, ptype_from_ecmwf,
    category_probability, dominant_ptype, ncep_run_total, ForecastResolver,
)
from backend.ingest_pipelines.forecasts.dynamical.model_product_catalog import MODELS, build_suite
from backend.ingest_pipelines.forecasts.dynamical.dynamical_forecasts import select_forecast, process_dataset


def grid(ensemble=True):
    dims=('init_time','ensemble_member','lead_time','latitude','longitude') if ensemble else ('init_time','lead_time','latitude','longitude')
    shape=(1,3,5,2,2) if ensemble else (1,5,2,2)
    coords={'init_time':[np.datetime64('2026-11-12')], 'lead_time':np.array([0,3,6,9,12],dtype='timedelta64[h]'),
            'latitude':[30.,31.], 'longitude':[-100.,-99.]}
    if ensemble:coords['ensemble_member']=[0,1,2]
    ds=xr.Dataset({'template':(dims,np.ones(shape,dtype='float32'))},coords=coords)
    return ds


def cfg(ensemble=True):
    return {'dataset_id':'synthetic', 'source_id':'DYNAMICAL_TEST','mode':'ensemble' if ensemble else 'deterministic',
            'cycle':'2026-11-12T00:00:00Z','bbox':[-100,30,-99,31], 'lead_hours':[6,12],
            'minimum_members':2,'minimum_valid_fraction':1,'variables':{}}


def field(ds,name,values,units):
    da=xr.ones_like(ds.template)*values
    da.attrs={'units':units}
    ds[name]=da


class DiagnosticTests(unittest.TestCase):
    def test_rh_and_snow_depth_units_and_missing(self):
        t=xr.DataArray([10.,20.,np.nan],dims='x');td=xr.DataArray([10.,10.,0.],dims='x')
        rh=relative_humidity(t,td)
        self.assertAlmostEqual(float(rh[0]),100)
        self.assertAlmostEqual(float(rh[1]),52.51165,places=4)
        self.assertTrue(np.isnan(rh[2]))
        depth=snow_depth(xr.DataArray([0,.1,.1,-1],dims='x'),xr.DataArray([0,200,0,200],dims='x'))
        np.testing.assert_allclose(depth[:2],[0,.5])
        self.assertTrue(np.isnan(depth[2:]).all())

    def test_native_and_ecmwf_ptype_mappings(self):
        f=lambda values:xr.DataArray(values,dims='x')
        mapped=ptype_from_flags(f([0,1,1,np.nan]),f([0,0,.5,0]),f([0,0,0,0]),f([0,0,0,0]))
        np.testing.assert_allclose(mapped[:3],[0,1,5]);self.assertTrue(np.isnan(mapped[3]))
        codes=ptype_from_ecmwf(f([0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,255,99]))
        np.testing.assert_allclose(codes[:15],[0,1,1,3,5,2,2,5,4,5,5,1,3,5,5])
        self.assertTrue(np.isnan(codes[-2:]).all())

    def test_ptype_probability_includes_dry_members_and_excludes_missing(self):
        values=xr.DataArray([0,0,2,2,np.nan],dims='ensemble_member')
        self.assertEqual(float(category_probability(values,2)),50)
        self.assertTrue(np.isnan(category_probability(values*np.nan,2)))
        self.assertEqual(float(dominant_ptype(xr.DataArray([0,0,0,1],dims='ensemble_member'))),1)
        self.assertEqual(float(dominant_ptype(xr.DataArray([0,0,1,2],dims='ensemble_member'))),5)
        self.assertEqual(float(dominant_ptype(values*0)),0)
        self.assertTrue(np.isnan(dominant_ptype(values*np.nan)))

    def test_ncep_total_does_not_double_count_overlapping_windows(self):
        amount=xr.DataArray([2.,4.,3.,10.],dims='lead_time',coords={'lead_time':np.array([3,6,9,12],dtype='timedelta64[h]')})
        np.testing.assert_allclose(ncep_run_total(amount,[0,3,6,9,12]),[0,2,4,7,14])
        amount[1]=np.nan
        result=ncep_run_total(amount,[6,9,12])
        self.assertTrue(np.isnan(result).all())

    def test_run_total_requires_every_six_hour_block(self):
        amount=xr.DataArray([1.,2.],dims='lead_time',coords={'lead_time':np.array([3,12],dtype='timedelta64[h]')})
        with self.assertRaises(ValueError):ncep_run_total(amount,[12])

    def test_native_interval_uses_preceding_source_step(self):
        root=grid(False)
        field(root,'amount',xr.DataArray([0,1,4,6,9],dims='lead_time',coords={'lead_time':root.lead_time}),'kg m-2')
        c=cfg(False)
        resolver=ForecastResolver(root,c,np.datetime64('2026-11-12'),None,select_forecast)
        result=resolver.resolve('interval',{'derive':'run_total_interval','inputs':{'amount':{'source':'amount','input_units':'kg m-2'}}})
        np.testing.assert_allclose(result.isel(latitude=0,longitude=0),[3,3])

    def test_cross_group_and_memberwise_bulk_wind_difference(self):
        root=grid();field(root,'wind_u_10m',0,'m s-1');field(root,'wind_v_10m',0,'m s-1')
        pressure=grid().expand_dims(pressure_level=[500])
        winds=xr.DataArray([10.,-10.,10.],dims='ensemble_member',coords={'ensemble_member':root.ensemble_member})
        field(pressure,'wind_u',winds,'m s-1');field(pressure,'wind_v',0,'m s-1')
        c=cfg();recipe={'derive':'bulk_wind_speed','units':'knots','scale':3600/1852,'statistics':[{'type':'probability_exceedance','threshold':15,'name':'prob'}],
            'inputs':{'u_lower':{'source':'wind_u_10m'},'v_lower':{'source':'wind_v_10m'},
            'u_upper':{'source':'wind_u','group':'pressure_level','selectors':{'pressure_level':500}},
            'v_upper':{'source':'wind_v','group':'pressure_level','selectors':{'pressure_level':500}}}}
        c['variables']={'shear':recipe}
        resolver=ForecastResolver(root,c,np.datetime64('2026-11-12'),lambda c:pressure,select_forecast)
        selected,cycle=select_forecast(root,c)
        resolved,effective,_=resolver.prepare(selected)
        out=process_dataset(resolved,cycle,effective)
        np.testing.assert_allclose(out.shear_prob.compute(),100)
        self.assertNotIn('pressure_level',out.dims)

    def test_missing_group_level_and_different_grids_fail_honestly(self):
        root=grid();field(root,'t',1,'K')
        pressure=grid().assign_coords(longitude=[-100.,-99.5]).expand_dims(pressure_level=[500])
        field(pressure,'t',1,'K')
        c=cfg();c['variables']={'temperature':{'source':'t','group':'pressure_level','selectors':{'pressure_level':700},'on_unavailable':'skip','statistics':['mean']},
            'surface':{'source':'t','statistics':['mean']}}
        resolver=ForecastResolver(root,c,np.datetime64('2026-11-12'),lambda c:pressure,select_forecast)
        selected,_=select_forecast(root,c)
        _,effective,missing=resolver.prepare(selected)
        self.assertNotIn('temperature',effective['variables']);self.assertIn('temperature',missing)
        c['variables']['temperature']['selectors']={'pressure_level':500}
        resolver=ForecastResolver(root,c,np.datetime64('2026-11-12'),lambda c:pressure,select_forecast)
        with self.assertRaisesRegex(ValueError,'exact longitude'):
            resolver.prepare(selected)


class RequestedCatalogTests(unittest.TestCase):
    def test_exact_dataset_ids_and_missing_ifs_fields(self):
        self.assertEqual(MODELS['ifs_ens'][0],'ecmwf-ifs-ens-forecast-6-day-0-25-degree-virtual')
        self.assertEqual(MODELS['gfs'][0],'noaa-gfs-forecast-virtual')
        c,_=build_suite('ifs_ens')
        self.assertEqual(len(c['unavailable_products']),4)
        self.assertEqual(c['variables']['most_unstable_cape']['source'],'most_unstable_convective_available_potential_energy_surface')
        self.assertNotIn('surface_cape',c['variables'])
        self.assertEqual(c['variables']['snow_depth']['derive'],'snow_depth')
        self.assertEqual(c['variables']['relative_humidity_2m']['derive'],'relative_humidity')

    def test_every_display_has_all_of_its_computed_fields(self):
        for model in MODELS:
            c,displays=build_suite(model)
            fields=set()
            for name,request in c['variables'].items():
                for stat in request['statistics']:
                    spec={'type':stat} if isinstance(stat,str) else stat
                    suffix=spec.get('name',spec['type'])
                    output=name if spec['type']=='identity' else name+'_'+suffix
                    self.assertNotIn(output,fields);fields.add(output)
            for item in displays:
                self.assertTrue(set(item['fields'])<=fields, (model,item))

    def test_full_horizon_categories_statistics_and_vector_only_winds(self):
        for model in MODELS:
            config, displays = build_suite(model)
            self.assertEqual(config['lead_hours'], 'all')
            self.assertFalse(any(item['style'] == 'wind_component' for item in displays))
            for item in displays:
                self.assertIn(item['group'], {'basic', 'moisture', 'instability', 'shear', 'winter', 'precipitation', 'composite', 'overlays'})
                if config['mode'] == 'ensemble':
                    self.assertTrue(item['ensemble_tags'], item['key'])
                else:
                    self.assertEqual(item['ensemble_tags'], [])
            by_key = {item['key']: item for item in displays}
            if model not in ('gefs050','ifs_ens','gfs'):
                continue
            self.assertEqual(by_key['dynamical_suite_precipitable_water' + ('_prob_gt_1in' if model != 'gfs' else '')]['group'], 'moisture')

    def test_requested_thresholds_and_pressure_levels(self):
        c,_=build_suite('gefs050')
        thresholds=lambda n:[s['threshold'] for s in c['variables'][n]['statistics']]
        self.assertEqual(thresholds('wind_gust'),[30,40,50])
        self.assertEqual(thresholds('surface_cape'),[1000,2000,3000,4000])
        self.assertEqual(thresholds('precipitable_water'),[1,2])
        self.assertEqual(thresholds('bulk_wind_difference_10m_500hpa'),[30,40,50])
        self.assertEqual(thresholds('srh_0_3km'),[100,200,300])
        self.assertFalse(any('threshold' in s for s in c['variables']['precipitation_type']['statistics']))
        gfs,_=build_suite('gfs')
        for level in (925,850,700,500,300,200):
            for stem in ('geopotential_height','wind_u','wind_v'):
                self.assertIn(f'{stem}_{level}hpa',gfs['variables'])
        self.assertIn('derived_radar_reflectivity_1000m',gfs['variables'])
        self.assertEqual(gfs['variables']['precipitation_type']['inputs']['snow']['source'],'instantaneous_categorical_snow_surface')

    def test_checked_in_configs_and_display_definitions_are_current(self):
        root=Path(__file__).resolve().parents[3]/'settings/field_recipes/dynamical_org/operational'
        for model in MODELS:
            self.assertEqual(load_document(root/(model+'_conus.yaml')),build_suite(model)[0])


class UpperAirCompositeTests(unittest.TestCase):
    def test_every_hourly_suite_has_matching_pressure_fields_and_wind_orientation(self):
        for model in MODELS:
            config, displays = build_suite(model)
            composites = [d for d in displays if d['style']=='upper_air']
            if model=='rrfs_subhourly':
                self.assertEqual(composites,[])
                continue
            self.assertEqual({d['pressure_level'] for d in composites},{300,500,700,850})
            suffix = '_mean' if config['mode']=='ensemble' else ''
            for item in composites:
                self.assertEqual(item['wind_relative_to'],'grid' if model in ('hrrr18','hrrr48','rrfs84','rrfs18') else 'earth')
                self.assertEqual(item['height_interval'],120 if item['pressure_level']==300 else 60 if item['pressure_level']==500 else 30)
                for output in item['fields']:
                    name=output.removesuffix(suffix) if suffix else output
                    recipe=config['variables'][name]
                    self.assertEqual(recipe['group'],'pressure_level')
                    self.assertEqual(recipe['selectors'],{'pressure_level':item['pressure_level']})


def test_catalog_generation_keeps_frontend_plots_hand_maintained(tmp_path, monkeypatch):
    import backend.paths
    from backend.ingest_pipelines.forecasts.dynamical.model_product_catalog import generate

    monkeypatch.setattr(backend.paths, 'PROJECT_ROOT', tmp_path)
    config = tmp_path / 'frontend/src/config'
    config.mkdir(parents=True)
    plots = tmp_path / 'frontend/src/domain/dataProducts'
    plots.mkdir(parents=True)
    sentinel = plots / 'dynamicalUpperAir.js'
    sentinel.write_text('export default {custom_plot: {}};\n')
    generate()
    inventory = json.loads((tmp_path / 'backend/weather_definitions/dynamical_products.generated.json').read_text())
    assert inventory
    assert len({item['key'] for item in inventory}) == len(inventory)
    assert not (config / 'dynamicalProducts.generated.json').exists()
    assert (config / 'modelSources.generated.json').exists()
    recipes = tmp_path / 'settings/field_recipes/dynamical_org'
    operational = load_document(recipes / 'operational/gefs050_conus.yaml')
    preview = load_document(recipes / 'previews/full_suites/gefs050_conus.yaml')
    assert preview['variables'] == operational['variables']
    assert preview['lead_hours'] == [0, 6, 12]
    assert sentinel.read_text() == 'export default {custom_plot: {}};\n'
