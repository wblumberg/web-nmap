"""Geographic NOHRSC snowfall_v2 netCDF files, separate from SNODAS."""
from datetime import datetime, timezone
import numpy as np

def fields(path):
    from netCDF4 import Dataset
    with Dataset(path) as dataset:
        lat=np.asarray(dataset['lat'][:],dtype='float64');lon=np.asarray(dataset['lon'][:],dtype='float64')
        if lat.ndim!=1 or lon.ndim!=1 or min(len(lat),len(lon))<2:raise ValueError('Expected geographic NOHRSC axes; projected netCDF is not supported by this decoder')
        for axis in (lat,lon):
            if not np.isfinite(axis).all() or not np.allclose(np.diff(axis),axis[1]-axis[0],rtol=0,atol=1e-6) or axis[1]==axis[0]:raise ValueError('Expected regular NOHRSC coordinates')
        v=dataset['Data']
        if v.dimensions!=('lat','lon') or v.grid_mapping!='crs' or dataset['crs'].grid_mapping_name!='latitude_longitude':raise ValueError('Unexpected NOHRSC grid mapping')
        data=np.ma.asarray(v[:],dtype='float32').filled(np.nan)
        # netCDF4 applies CF scale_factor/add_offset and masks _FillValue.
        if lat[-1]<lat[0]:lat=lat[::-1];data=data[::-1]
        if lon[-1]<lon[0]:lon=lon[::-1];data=data[:,::-1]
        stamp=lambda s:datetime.strptime(s,'%Y-%m-%d %H:%M:%S UTC').replace(tzinfo=timezone.utc).isoformat()
        valid=stamp(v.stop_date);start=stamp(v.start_date)
        duration=(datetime.fromisoformat(valid)-datetime.fromisoformat(start)).total_seconds()/3600
        if duration<=0:raise ValueError('Invalid snowfall accumulation period')
        grid={'grid_type':'plate_carree','ni':len(lon),'nj':len(lat),'lon_min':float(lon[0]),'lon_max':float(lon[-1]),
              'lat_min':float(lat[0]),'lat_max':float(lat[-1]),'dx':float(lon[1]-lon[0]),'dy':float(lat[1]-lat[0]),'axis_order':'y,x'}
        meta={'key':'snowfall','long_name':v.long_name,'units':v.units,'valid_time':valid,'cycle':valid,
              'interval_start':start,'accumulation_hours':duration,'standard_name':getattr(v,'standard_name',''),
              'provider_title':getattr(dataset,'title','')}
        yield grid,meta,data
