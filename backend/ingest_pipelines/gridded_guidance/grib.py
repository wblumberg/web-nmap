"""Decode GRIB1/2 without discarding altitude, time-range or parameter identity."""
from datetime import datetime, timezone
import re
import numpy as np
from pyproj import CRS, Transformer


def messages(path):
    import eccodes as ec
    with open(path,'rb') as stream:
        while True:
            handle=ec.codes_grib_new_from_file(stream)
            if handle is None:break
            try:yield handle
            finally:ec.codes_release(handle)

def get(handle,key,default=None):
    import eccodes as ec
    try:
        if ec.codes_is_missing(handle,key):return default
        return ec.codes_get(handle,key)
    except ec.CodesInternalError:return default

def grid_info(handle):
    ni=int(get(handle,'Nx',get(handle,'Ni',0)));nj=int(get(handle,'Ny',get(handle,'Nj',0)))
    if min(ni,nj)<2:raise ValueError('Only rectangular structured grids are supported')
    kind=get(handle,'gridType');lon=float(get(handle,'longitudeOfFirstGridPointInDegrees'));lat=float(get(handle,'latitudeOfFirstGridPointInDegrees'))
    lon=(lon+180)%360-180
    sx=-1 if get(handle,'iScansNegatively',0) else 1
    sy=1 if get(handle,'jScansPositively',0) else -1
    params={}
    if kind=='regular_ll':
        x=lon+sx*float(get(handle,'iDirectionIncrementInDegrees'))*np.arange(ni)
        y=lat+sy*float(get(handle,'jDirectionIncrementInDegrees'))*np.arange(nj)
        native='plate_carree';crs=CRS.from_epsg(4326)
    elif kind in ('lambert','polar_stereographic'):
        radius=get(handle,'radius')
        a=float(radius if radius is not None else get(handle,'earthMajorAxis',0))
        b=float(radius if radius is not None else get(handle,'earthMinorAxis',0))
        if not 6e6<a<7e6 or not 6e6<b<7e6:raise ValueError('Unsupported/missing Earth axes')
        common={'a':a,'b':b,'units':'m'}
        if kind=='lambert':
            params={**common,'proj':'lcc','lat_0':float(get(handle,'LaDInDegrees')),
                'lat_1':float(get(handle,'Latin1InDegrees')),'lat_2':float(get(handle,'Latin2InDegrees')),
                'lon_0':(float(get(handle,'LoVInDegrees'))+180)%360-180}
            native='lambert'
        else:
            south=int(get(handle,'projectionCentreFlag',0)) & 128
            params={**common,'proj':'stere','lat_0':-90 if south else 90,
                'lat_ts':float(get(handle,'LaDInDegrees',-60 if south else 60)),
                'lon_0':(float(get(handle,'orientationOfTheGridInDegrees'))+180)%360-180}
            native='polar_stereographic'
        crs=CRS.from_dict(params)
        first=Transformer.from_crs(4326,crs,always_xy=True).transform(lon,lat)
        dx=float(get(handle,'DxInMetres'));dy=float(get(handle,'DyInMetres'))
        x=first[0]+sx*dx*np.arange(ni);y=first[1]+sy*dy*np.arange(nj)
    else:raise ValueError(f'Unsupported native GRIB grid: {kind}')
    flip_x=x[-1]<x[0];flip_y=y[-1]<y[0]
    if flip_x:x=x[::-1]
    if flip_y:y=y[::-1]
    trans=Transformer.from_crs(crs,4326,always_xy=True)
    west,south=trans.transform(x[0],y[0]);east,north=trans.transform(x[-1],y[-1])
    if not np.isfinite([*x[[0,-1]],*y[[0,-1]],west,south,east,north]).all():raise ValueError('Invalid grid coordinates')
    if params:params.update(x_first=float(x[0]),x_last=float(x[-1]),y_first=float(y[0]),y_last=float(y[-1]))
    grid={'grid_type':native,'ni':ni,'nj':nj,'lon_min':west,'lat_min':south,'lon_max':east,'lat_max':north,
          'dx':float(x[1]-x[0])/(1000 if params else 1),'dy':float(y[1]-y[0])/(1000 if params else 1),
          'proj_params':params,'spatial_ref':crs.to_wkt(),'axis_order':'y,x'}
    return grid,flip_x,flip_y

def fields(path):
    import eccodes as ec
    for handle in messages(path):
        grid,flip_x,flip_y=grid_info(handle)
        ni,nj=grid['ni'],grid['nj']
        raw=np.asarray(ec.codes_get_values(handle),dtype='float32')
        if raw.size!=ni*nj:raise ValueError('GRIB grid/value count mismatch')
        missing=get(handle,'missingValue')
        if get(handle,'bitmapPresent',0):
            mask=np.asarray(ec.codes_get_array(handle,'bitmap'),dtype=bool)
            raw[~mask]=np.nan
        elif missing is not None:raw[raw==missing]=np.nan
        consecutive=bool(get(handle,'jPointsAreConsecutive',0))
        values=raw.reshape((ni,nj)).T if consecutive else raw.reshape((nj,ni))
        if get(handle,'alternativeRowScanning',0):
            if consecutive:values[:,1::2]=values[::-1,1::2]
            else:values[1::2]=values[1::2,::-1]
        if flip_x:values=values[:,::-1]
        if flip_y:values=values[::-1]
        stamp=lambda d,t:datetime.strptime(f'{int(d):08d}{int(t):04d}','%Y%m%d%H%M').replace(tzinfo=timezone.utc).isoformat()
        keys=['edition','discipline','parameterCategory','parameterNumber','indicatorOfParameter','table2Version',
              'centre','subCentre','tablesVersion','localTablesVersion','typeOfLevel','level','topLevel','bottomLevel',
              'typeOfFirstFixedSurface','scaledValueOfFirstFixedSurface','scaleFactorOfFirstFixedSurface',
              'typeOfSecondFixedSurface','scaledValueOfSecondFixedSurface','scaleFactorOfSecondFixedSurface',
              'stepType','startStep','endStep','stepUnits','typeOfStatisticalProcessing','units','shortName','name',
              'perturbationNumber','percentileValue','probabilityType','typeOfProbability',
              'scaleFactorOfLowerLimit','scaledValueOfLowerLimit','scaleFactorOfUpperLimit','scaledValueOfUpperLimit',
              'productDefinitionTemplateNumber','typeOfGeneratingProcess','generatingProcessIdentifier',
              'typeOfProcessedData','typeOfEnsembleForecast','numberOfForecastsInEnsemble',
              'forecastTime','indicatorOfUnitOfTimeRange','numberOfTimeRange','lengthOfTimeRange','indicatorOfUnitForTimeRange']
        meta={key:get(handle,key) for key in keys if get(handle,key) is not None}
        if meta.get('shortName','unknown').lower()=='unknown' and meta.get('edition')==2 and meta.get('centre') in ('kwbc',7):
            # ecCodes may not know the NCEP-local aviation parameter table.
            # grib2io supplies NCEP's descriptions without changing raw IDs.
            try:
                from grib2io.tables import get_varinfo_from_table
                name,units,short=get_varinfo_from_table(meta['discipline'],meta['parameterCategory'],meta['parameterNumber'])
                if short.lower()!='unknown':meta.update(name=name,units=units,shortName=short)
            except ImportError:pass
        # Keep array names stable across forecast hours. Timing remains in
        # metadata; accumulation duration, not its moving endpoints, qualifies
        # the field identity.
        transient={'units','shortName','name','startStep','endStep','forecastTime',
                   'stepUnits','indicatorOfUnitOfTimeRange','typeOfProcessedData','typeOfGeneratingProcess'}
        identity={k:v for k,v in meta.items() if k not in transient}
        if meta.get('stepType')!='instant' and 'startStep' in meta and 'endStep' in meta:
            identity['interval_duration_native']=[float(meta['endStep'])-float(meta['startStep']),meta.get('stepUnits')]
        import hashlib,json
        token=re.sub('[^a-zA-Z0-9]+','_',str(meta.get('shortName','field'))).strip('_') or 'field'
        meta.update(key=token+'_'+hashlib.sha256(json.dumps(identity,sort_keys=True).encode()).hexdigest()[:16],
                    long_name=meta.get('name','Unknown GRIB parameter'),
                    valid_time=stamp(get(handle,'validityDate'),get(handle,'validityTime')),
                    cycle=stamp(get(handle,'dataDate'),get(handle,'dataTime')))
        yield grid,meta,values
