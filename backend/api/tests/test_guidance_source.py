import asyncio
from datetime import datetime,timezone
import json
from pathlib import Path
from backend.api.sources.gridded_guidance import GuidanceSource,field_aliases

def frame(root,source,valid,cycle,fields,suffix='aaaa',ready=True):
    directory=root/source.lower();directory.mkdir(exist_ok=True)
    path=directory/f'{source.lower()}_{valid:%Y%m%d_%H%M}_c{cycle:%Y%m%d_%H%M}_{suffix}.zarr';path.mkdir()
    (path/'.zattrs').write_text(json.dumps({'source_id':source,'schema_version':2,'valid_time':valid.isoformat(),'cycle':cycle.isoformat(),'fields':fields}))
    if ready:(path/'.zmetadata').write_text('{}')
    return path

def test_analysis_revisions_and_ready_publication(tmp_path):
    t=datetime(2026,12,2,12,tzinfo=timezone.utc)
    first=frame(tmp_path,'NOHRSC_SNOWFALL_24H',t,t,{'snowfall':{'units':'m'}})
    latest=frame(tmp_path,'NOHRSC_SNOWFALL_24H',t,t,{'snowfall':{'units':'m'}},'bbbb')
    frame(tmp_path,'NOHRSC_SNOWFALL_24H',t,t,{'snowfall':{'units':'m'}},'cccc',False)
    source=GuidanceSource('NOHRSC_SNOWFALL_24H','Snow','NOHRSC',tmp_path)
    times=asyncio.run(source.list_times())
    assert len(times)==1 and times[0].path==latest
    assert source.variable_map=={'snowfall':'snowfall'}
    assert asyncio.run(source.get_path(times[0].key))==latest
    immutable=first.name.removeprefix('nohrsc_snowfall_24h_').removesuffix('.zarr')
    assert asyncio.run(source.get_path(immutable))==first
    assert asyncio.run(source.get_path('../escape')) is None

def test_gtg_cycles_and_field_filtered_forecast_hours(tmp_path):
    t=datetime(2026,12,2,12,tzinfo=timezone.utc)
    maxedr={'discipline':0,'parameterCategory':19,'parameterNumber':31,'typeOfLevel':'atmosphere'}
    level={'discipline':0,'parameterCategory':19,'parameterNumber':30,'typeOfLevel':'heightAboveSea',
           'scaledValueOfFirstFixedSurface':5486,'scaleFactorOfFirstFixedSurface':0}
    one=frame(tmp_path,'GTG_CONUS',t.replace(hour=13),t,{'max_raw':maxedr,'level_raw':level})
    frame(tmp_path,'GTG_CONUS',t.replace(hour=14),t,{'max_raw':maxedr})
    other=frame(tmp_path,'GTG_CONUS',t.replace(hour=13),t.replace(hour=11),{'max_raw':maxedr})
    source=GuidanceSource('GTG_CONUS','GTG','GTG',tmp_path)
    assert {t.cycle for t in asyncio.run(source.list_times())}=={'2026120211','2026120212'}
    assert source.forecast_hours('2026120212')==[1,2]
    assert source.forecast_hours('2026120212',['edr_18000ft'])==[1]
    assert asyncio.run(source.resolve_forecast('2026120212',1,'edr_18000ft'))==one
    assert asyncio.run(source.resolve_forecast('2026120212',2,'edr_18000ft')) is None
    assert asyncio.run(source.get_path('2026120211_f002'))==other
    assert asyncio.run(source.get_path('2026120210_f002')) is None

def test_stage_iv_alias_requires_correct_parameter_and_units():
    assert field_aliases('STAGE_IV_CONUS_01H',{'tp':{'shortName':'tp','units':'kg m**-2'}})=={'precipitation':'tp'}
    assert field_aliases('STAGE_IV_CONUS_01H',{'tp':{'shortName':'tp','units':'m'}})=={}
    assert field_aliases('NOHRSC_SNOWFALL_6H',{'snowfall':{'units':'mm'}})=={}
