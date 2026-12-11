"""Logical model inventories and exact per-field routing across native feeds."""
import asyncio
import json
from pathlib import Path
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
import numpy as np
import pytest
import xarray as xr

from backend.api.sources.dynamical_forecasts import make_dynamical_sources
from backend.ingest_pipelines.forecast_models import SOURCE_ALIASES

GRID={'grid_type':'plate_carree','ni':2,'nj':2,'lat_min':30,'lat_max':31,'lon_min':-100,'lon_max':-99,'dx':1,'dy':1,'proj_params':{}}


def store(root,source,cycle,hours,fields,missing=None,grid=None):
    path=root/source.lower()/(cycle+'.zarr')
    path.parent.mkdir(parents=True,exist_ok=True)
    coords={'time':hours,'lat':[30.,31.],'lon':[-100.,-99.]}
    ds=xr.Dataset({name:(('time','lat','lon'),np.full((len(hours),2,2),value,dtype='float32')) for name,value in fields.items()},coords=coords)
    ds.time.attrs['units']='hours since 2026-11-13 00:00:00'
    ds.attrs.update(grid or GRID,cycle=cycle,init_time=cycle)
    ds.to_zarr(path,zarr_format=2,consolidated=True)
    manifest={'cycle':cycle,'lead_hours':hours,'products':{name:{'units':'1'} for name in fields},
        'config':{'source_id':source,'mode':'deterministic','label':source,'dataset_id':source},
        'grid':grid or GRID,'unavailable_lead_hours':missing or {}}
    (path/'webnmap.json').write_text(json.dumps(manifest))
    return path


def test_hrrr_one_entry_extends_same_cycle_and_keeps_newer_short_cycle(tmp_path):
    long=store(tmp_path,'DYNAMICAL_HRRR48','2026111300',[0,1,2,24,48],{'temperature_2m':48})
    short=store(tmp_path,'DYNAMICAL_HRRR18','2026111300',[0,1,2],{'temperature_2m':18,'cape':100})
    latest=store(tmp_path,'DYNAMICAL_HRRR18','2026111301',[0,1,2],{'temperature_2m':19})
    sources=make_dynamical_sources(tmp_path)
    assert set(sources)=={'DYNAMICAL_HRRR'}
    source=sources['DYNAMICAL_HRRR']
    assert source.forecast_hours('2026111300')==[0,1,2,24,48]
    assert source.forecast_hours('2026111301')==[0,1,2]
    assert asyncio.run(source.resolve_forecast('2026111300',24,'temperature_2m'))==long
    assert asyncio.run(source.resolve_forecast('2026111300',1,'cape'))==short
    assert asyncio.run(source.resolve_forecast('2026111301',24,'temperature_2m')) is None
    assert asyncio.run(source.resolve_forecast('2026111300',1.5,'temperature_2m')) is None
    assert asyncio.run(source.get_path('2026111301'))==latest
    assert [t.cycle for t in asyncio.run(source.list_times())]==['2026111301','2026111300']
    assert source.forecast_hours('2026111300',['cape','temperature_2m'])==[0,1,2]


def test_rrfs_preserves_15_minute_surface_fields_and_hourly_diagnostics(tmp_path):
    hourly=store(tmp_path,'DYNAMICAL_RRFS84','2026111300',[0,1,2,84],{'temperature_2m':84,'cape':1500})
    sub=store(tmp_path,'DYNAMICAL_RRFS_SUBHOURLY','2026111300',[.25,.5,.75,1,18],{'temperature_2m':18})
    source=make_dynamical_sources(tmp_path)['DYNAMICAL_RRFS']
    assert source.forecast_hours('2026111300')==[0,.25,.5,.75,1,2,18,84]
    assert source.forecast_hours('2026111300',['cape'])==[0,1,2,84]
    assert asyncio.run(source.resolve_forecast('2026111300',.5,'temperature_2m'))==sub
    assert asyncio.run(source.resolve_forecast('2026111300',1,'temperature_2m'))==hourly
    assert asyncio.run(source.resolve_forecast('2026111300',.5,'cape')) is None
    assert source.cycle_inventory('2026111300')['field_hours']['cape']==[0,1,2,84]


def test_missing_initialization_is_per_field_and_new_cycles_refresh(tmp_path):
    store(tmp_path,'DYNAMICAL_HRRR18','2026111300',[0,1,2],{'temperature_2m':1,'aot':.1},{'aot':[0]})
    source=make_dynamical_sources(tmp_path)['DYNAMICAL_HRRR']
    assert source.forecast_hours('2026111300',['aot'])==[1,2]
    assert asyncio.run(source.resolve_forecast('2026111300',0,'aot')) is None
    assert asyncio.run(source.resolve_forecast('2026111300',0,'temperature_2m')) is not None
    store(tmp_path,'DYNAMICAL_HRRR18','2026111301',[0,1],{'new_field':2})
    assert [t.cycle for t in asyncio.run(source.list_times())]==['2026111301','2026111300']
    assert 'new_field' in source.variable_map


def test_incompatible_native_grids_are_not_combined(tmp_path):
    store(tmp_path,'DYNAMICAL_HRRR48','2026111300',[0,1,48],{'temperature_2m':1,'cape':2})
    store(tmp_path,'DYNAMICAL_HRRR18','2026111300',[0,.5,1],{'temperature_2m':2},grid={**GRID,'dx':2})
    source=make_dynamical_sources(tmp_path)['DYNAMICAL_HRRR']
    assert .5 not in source.forecast_hours('2026111300')
    assert asyncio.run(source.resolve_forecast('2026111300',.5,'temperature_2m')) is None


def test_public_catalog_aliases_cycle_filtering_and_exact_chunk_routing(tmp_path):
    from backend.api.sources import registry
    from backend.api.routers import catalog,zarr_proxy,timematch
    store(tmp_path,'DYNAMICAL_RRFS84','2026111300',[0,1,84],{'temperature_2m':84,'cape':2000})
    store(tmp_path,'DYNAMICAL_RRFS_SUBHOURLY','2026111300',[.25,.5,1],{'temperature_2m':18})
    store(tmp_path,'DYNAMICAL_RRFS_SUBHOURLY','2026111301',[.25,.5,1],{'temperature_2m':19})
    sources=make_dynamical_sources(tmp_path)
    app=FastAPI()
    app.include_router(catalog.router,prefix='/api/v1/catalog');app.include_router(zarr_proxy.router,prefix='/api/v1/zarr')
    with patch.dict(registry.SOURCES,sources,clear=True),TestClient(app) as client:
        entries=client.get('/api/v1/catalog/sources').json()['sources']
        assert [entry['source_id'] for entry in entries]==['DYNAMICAL_RRFS']
        assert entries[0]['zarr_decode_worker'] is True
        for alias,canonical in SOURCE_ALIASES.items():
            if canonical=='DYNAMICAL_RRFS':assert registry.get_source(alias) is sources[canonical]
        url='/api/v1/catalog/DYNAMICAL_RRFS'
        response=client.get(url+'/cycles/latest?variables=cape')
        assert response.status_code==200
        assert response.json()['cycle']=='2026111300'
        hours=client.get(url+'/cycles/2026111300/fhrs?variables=cape').json()['fhrs']
        assert hours==[0,1,84]
        alias=client.get('/api/v1/catalog/DYNAMICAL_RRFS84/cycles/2026111300/fhrs')
        assert alias.status_code==200 and .25 in alias.json()['fhrs']
        proxy='/api/v1/zarr/DYNAMICAL_RRFS/2026111300/fhr/'
        assert client.get(proxy+'0.5/temperature_2m/0.0').status_code==200
        assert client.get(proxy+'0.5/cape/0.0').status_code==404
        assert client.get(proxy+'0.6/temperature_2m/0.0').status_code==404
        assert client.get(proxy+'84/cape/0.0').status_code==200
        assert client.get('/api/v1/zarr/DYNAMICAL_RRFS/2026111301/fhr/84/cape/0.0').status_code==404
        expanded=asyncio.run(timematch._list_times_with_fhrs(sources['DYNAMICAL_RRFS']))
        assert any(t.cycle=='2026111300' and t.fhr==84 for t in expanded)
        assert any(t.cycle=='2026111300' and t.fhr==.25 for t in expanded)


def test_staging_and_invalid_stores_are_not_discovered(tmp_path):
    path=tmp_path/'dynamical_hrrr18'/'.processing-incomplete'
    path.mkdir(parents=True)
    (path/'webnmap.json').write_text('{}')
    assert make_dynamical_sources(tmp_path)=={}
