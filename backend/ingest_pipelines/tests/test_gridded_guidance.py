from datetime import datetime,timezone
import gzip
import io
import tarfile
import json
from pathlib import Path
import numpy as np
import pytest
from backend.ingest_pipelines.gridded_guidance import feeds,snodas,storage,grib,snowfall

HEADER='''Data type: integer
Data bytes per pixel: 2
Projected: no
Number of columns: 3
Number of rows: 2
X-axis resolution: 0.01
Y-axis resolution: 0.01
Benchmark x-axis coordinate: -100
Benchmark y-axis coordinate: 40
Benchmark column: 0
Benchmark row: 0
No data value: -9999
Data slope: 1
Data intercept: 0
Data units: Meters / 1000
Description: Snow depth
Horizontal datum: WGS84
Data file pathname: us_ssmv11036tS__T0001TTNATS2026120205HP001.dat
Start year: 2026
Start month: 12
Start day: 1
Start hour: 6
Start minute: 0
Start second: 0
Stop year: 2026
Stop month: 12
Stop day: 2
Stop hour: 6
Stop minute: 0
Stop second: 0
'''

def test_snodas_units_mask_orientation_and_header_time():
    raw=np.array([1000,-9999,2000,3000,4000,5000],dtype='>i2').tobytes()
    grid,meta,data=snodas.decode(HEADER,raw,'us_ssmv11036tS__T0001TTNATS2026120205HP001.dat')
    np.testing.assert_equal(data,[[3,4,5],[1,np.nan,2]])
    assert meta['units']=='Meters' and meta['valid_time'].endswith('06:00:00+00:00')
    assert grid['lat_min']==39.99
    with pytest.raises(ValueError):snodas.decode(HEADER,raw[:-2],'ssmv11036')

def test_snodas_archive_rejects_traversal(tmp_path):
    path=tmp_path/'unsafe.tar'
    with tarfile.open(path,'w') as archive:
        member=tarfile.TarInfo('../evil');member.size=1;archive.addfile(member,io.BytesIO(b'x'))
    with pytest.raises(ValueError,match='Unsafe'):list(snodas.fields(path))

class Response:
    status_code=200
    def __init__(self,names):self.text=''.join(f'<a href="{n}">{n}</a>' for n in names)
    def raise_for_status(self):pass
class Session:
    def __init__(self,names):self.names=names
    def get(self,url,**kwargs):return Response(self.names)

def test_latest_cycle_filter_and_ifi_identity():
    names=['dafs.t00z.ifi.3km.conus.f001.grib2','dafs.t01z.ifi.3km.conus.f001.grib2',
           'dafs.t01z.ifi.3km.conus.f002.grib2','dafs.t01z.ifi.3km.ak.f001.grib2',
           'dafs.t01z.ifi.3km.conus.f001.grib2.idx','https://evil.invalid/file.grib2']
    result=feeds.discover(Session(names),'icing',day=datetime(2026,12,2),hours={1},icing_kind='forecast')
    assert len(result)==1 and result[0][0].endswith(names[1]) and result[0][1]=='IFI_CONUS'

def test_stage_iv_only_native_precipitation_files():
    names=['st4_conus.2026120200.01h.grb2','st4_conus.2026120200.06h.gif','st4_ak.2026120200.06h.grb2']
    result=feeds.discover(Session(names),'stage-iv',day=datetime(2026,12,2))
    assert len(result)==1 and result[0][1]=='STAGE_IV_CONUS_01H'

def field():
    return ({'grid_type':'plate_carree','ni':3,'nj':2,'lat_min':39.99},
            {'key':'snow','valid_time':'2026-12-02T06:00:00+00:00','cycle':'2026-12-02T06:00:00+00:00','units':'m'},
            np.arange(6,dtype='float32').reshape(2,3))

def test_atomic_publication_and_precision_equivalent_grids(tmp_path):
    source=tmp_path/'input';source.write_bytes(b'provider data')
    grid,meta,data=field()
    second={**grid,'lat_min':39.9900000000001}
    out=storage.publish(source,tmp_path/'out','SNODAS',iter([(grid,meta,data),(second,{**meta,'key':'other'},data)]))
    assert len(out)==1 and len(out[0]['fields'])==2
    assert Path(out[0]['path'],'.zmetadata').is_file()
    assert storage.publish(source,tmp_path/'out','SNODAS',iter([(grid,meta,data)]))[0]['existing']
    root=tmp_path/'fail'
    def fail():
        yield field()
        raise ValueError('bad second field')
    with pytest.raises(ValueError):storage.publish(source,root,'SNODAS',fail())
    assert not list(root.rglob('*.zarr')) and not list(root.rglob('.guidance-*'))

def test_byte_accounting_counts_new_publications_but_not_replays(tmp_path,monkeypatch):
    from backend.ingest_pipelines.common import telemetry
    metrics=tmp_path/'metrics.json'
    monkeypatch.setenv('WEBNMAP_INGEST_METRICS',str(metrics))
    source=tmp_path/'input';source.write_bytes(b'provider data')
    out=storage.publish(source,tmp_path/'out','SNODAS',iter([field()]))
    store=Path(out[0]['path'])
    expected=sum(p.stat().st_size for p in store.rglob('*') if p.is_file())
    assert telemetry.metrics(metrics)=={'input_bytes':13,'output_bytes':expected,'new_data_units':1}
    assert storage.publish(source,tmp_path/'out','SNODAS',iter([field()]))[0]['existing']
    assert telemetry.metrics(metrics)=={'input_bytes':26,'output_bytes':expected,'new_data_units':1}

def test_grib_native_orientation_and_missing_mask(tmp_path):
    ec=pytest.importorskip('eccodes')
    h=ec.codes_grib_new_from_samples('regular_ll_sfc_grib2')
    try:
        ec.codes_set(h,'Ni',3);ec.codes_set(h,'Nj',2)
        for key,value in {'latitudeOfFirstGridPointInDegrees':40,'latitudeOfLastGridPointInDegrees':39,
                'longitudeOfFirstGridPointInDegrees':260,'longitudeOfLastGridPointInDegrees':262,
                'iDirectionIncrementInDegrees':1,'jDirectionIncrementInDegrees':1,'bitmapPresent':1,'missingValue':9999}.items():ec.codes_set(h,key,value)
        ec.codes_set_values(h,np.array([1,9999,3,4,5,6]))
        path=tmp_path/'grid.grb2'
        with path.open('wb') as stream:ec.codes_write(h,stream)
    finally:ec.codes_release(h)
    grid,meta,data=next(grib.fields(path))
    assert grid['lon_min']==-100 and grid['lat_min']==39
    np.testing.assert_equal(data,[[4,5,6],[1,np.nan,3]])
    assert meta['edition']==2 and meta['valid_time'] and meta['typeOfLevel']

def test_snowfall_netcdf_coordinates_and_interval(tmp_path):
    nc=pytest.importorskip('netCDF4');path=tmp_path/'snow.nc'
    with nc.Dataset(path,'w') as d:
        d.createDimension('lat',2);d.createDimension('lon',3)
        d.createVariable('lat','f8',('lat',))[:]=[40,39]
        d.createVariable('lon','f8',('lon',))[:]=[-100,-99,-98]
        crs=d.createVariable('crs','i4');crs.grid_mapping_name='latitude_longitude'
        v=d.createVariable('Data','f4',('lat','lon'),fill_value=-9999)
        v[:]=[[1,-9999,2],[3,4,5]];v.units='m';v.long_name='snowfall accumulation';v.grid_mapping='crs'
        v.start_date='2026-12-01 00:00:00 UTC';v.stop_date='2026-12-02 00:00:00 UTC'
    grid,meta,data=next(snowfall.fields(path))
    assert meta['accumulation_hours']==24 and meta['units']=='m'
    np.testing.assert_equal(data,[[3,4,5],[1,np.nan,2]])


def test_grib_field_keys_are_stable_across_forecast_hours(tmp_path):
    ec=pytest.importorskip('eccodes');path=tmp_path/'leads.grib2'
    h=ec.codes_grib_new_from_samples('regular_ll_sfc_grib2')
    try:
        ec.codes_set_values(h,np.zeros(ec.codes_get(h,'numberOfDataPoints')))
        with path.open('wb') as output:
            for lead in (1,2):
                ec.codes_set(h,'forecastTime',lead);ec.codes_write(h,output)
    finally:ec.codes_release(h)
    result=list(grib.fields(path))
    assert result[0][1]['key']==result[1][1]['key']
    assert result[0][1]['valid_time']!=result[1][1]['valid_time']


def test_fetch_retains_previous_input_on_truncated_response(tmp_path):
    from backend.ingest_pipelines.gridded_guidance.run import fetch
    class Download:
        status_code=200
        def __init__(self,body,length):self.body=body;self.headers={'Content-Length':str(length),'ETag':'revision'}
        def __enter__(self):return self
        def __exit__(self,*args):pass
        def raise_for_status(self):pass
        def iter_content(self,size):yield self.body
    class HTTP:
        response=Download(b'old',3)
        def get(self,*args,**kwargs):return self.response
    http=HTTP()
    path,changed=fetch(http,'https://example.test/grid.grb2',tmp_path,100)
    assert path.read_bytes()==b'old' and changed
    http.response=Download(b'partial',100)
    with pytest.raises(ValueError,match='Truncated'):fetch(http,'https://example.test/grid.grb2',tmp_path,100)
    assert path.read_bytes()==b'old' and not list(tmp_path.rglob('.download-*'))


def test_new_profiles_do_not_enable_retention_or_timers():
    from backend.ingest_pipelines.configuration import load_configuration
    jobs={'snodas','snowfall','stage-iv','gtg','icing'}
    services=load_configuration('services',{})['profiles']
    retention=load_configuration('retention',{})['pipelines']
    for job in jobs:
        assert 'interval' not in services[job]
        assert not retention[job]['processed']['enabled']
        assert not retention[job]['inputs']['enabled']


def test_changed_input_is_not_published_under_an_old_digest(tmp_path):
    path=tmp_path/'changing.grb2';path.write_bytes(b'old')
    def changing():
        yield field()
        path.write_bytes(b'new')
    with pytest.raises(ValueError,match='changed while decoding'):
        storage.publish(path,tmp_path/'out','GTG_CONUS',changing())
    assert not list((tmp_path/'out').rglob('*.zarr'))
