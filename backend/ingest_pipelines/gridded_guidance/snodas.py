"""NOHRSC GIS/RS headers and big-endian SNODAS rasters (masked/unmasked)."""
from datetime import datetime, timezone
import gzip
import io
from pathlib import PurePosixPath
import re
import tarfile
import numpy as np

NAMES={'11034':'snow_water_equivalent','11036':'snow_depth','11038':'snowpack_temperature',
       '11039':'blowing_snow_sublimation','11044':'snowmelt','11050':'snowpack_sublimation'}

def header_values(text):
    return {key.strip():value.strip() for line in text.splitlines() if ':' in line
            for key,value in [line.split(':',1)]}

def decode(header, payload, name):
    h=header_values(header)
    if h.get('Data type')!='integer' or int(h['Data bytes per pixel'])!=2 or h.get('Projected')!='no':
        raise ValueError('Expected geographic signed 16-bit SNODAS raster')
    ni,nj=int(h['Number of columns']),int(h['Number of rows'])
    if min(ni,nj)<2 or ni*nj>100_000_000 or len(payload)!=ni*nj*2:raise ValueError('SNODAS raster byte count/dimensions mismatch')
    dx,dy=float(h['X-axis resolution']),float(h['Y-axis resolution'])
    if dx<=0 or dy<=0:raise ValueError('Expected positive SNODAS resolutions')
    x0=float(h['Benchmark x-axis coordinate'])-int(h['Benchmark column'])*dx
    y0=float(h['Benchmark y-axis coordinate'])+int(h['Benchmark row'])*dy
    data=np.frombuffer(payload,dtype='>i2').reshape(nj,ni).astype('float32')
    data[data==float(h['No data value'])]=np.nan
    data=data*float(h['Data slope'])+float(h['Data intercept'])
    units=h['Data units']; match=re.fullmatch(r'(.+?)\s*/\s*([\d.]+)',units)
    if match:
        divisor=float(match[2])
        if divisor<=0:raise ValueError('Invalid SNODAS unit divisor')
        data/=divisor;units=match[1].strip()
    stamp=lambda prefix:datetime(*(int(h[f'{prefix} {part}']) for part in ['year','month','day','hour','minute','second']),tzinfo=timezone.utc).isoformat()
    valid=stamp('Stop');start=stamp('Start')
    code=re.search(r'ssmv(\d{5})',name)
    if not code:raise ValueError('Unrecognized SNODAS product filename')
    key=NAMES.get(code[1])
    if code[1]=='01025':key='snow_precipitation' if 'L01' in name else 'non_snow_precipitation'
    if not key:raise ValueError(f'Unknown SNODAS product: {name}')
    grid={'grid_type':'plate_carree','ni':ni,'nj':nj,'lon_min':x0,'lon_max':x0+(ni-1)*dx,
          'lat_min':y0-(nj-1)*dy,'lat_max':y0,'dx':dx,'dy':dy,'axis_order':'y,x','horizontal_datum':h['Horizontal datum']}
    meta={'key':key,'units':units,'source_units':h['Data units'],'long_name':h['Description'],
          'valid_time':valid,'cycle':valid,'interval_start':start,'source_header':h,'source_member':name}
    return grid,meta,data[::-1]

def fields(path):
    with tarfile.open(path,'r:*') as archive:
        yield from archive_fields(archive)

def archive_fields(archive, depth=0):
    if depth>2:raise ValueError('SNODAS archive nesting exceeds supported depth')
    members={}
    for member in archive.getmembers():
        p=PurePosixPath(member.name)
        if p.is_absolute() or '..' in p.parts or member.issym() or member.islnk():raise ValueError('Unsafe SNODAS archive member')
        if member.isfile():
            if p.name in members:raise ValueError('Duplicate SNODAS archive member')
            members[p.name]=member
    for name,member in members.items():
        if name.endswith('.tar.gz'):
            if member.size>512*1024**2:raise ValueError('Oversized SNODAS nested archive')
            with archive.extractfile(member) as stream:
                with tarfile.open(fileobj=io.BytesIO(stream.read()),mode='r:gz') as nested:yield from archive_fields(nested,depth+1)
        if not (name.endswith('.txt') or name.endswith('.txt.gz')):continue
        def read(m,limit):
            with archive.extractfile(m) as stream:
                if m.name.endswith('.gz'):
                    with gzip.GzipFile(fileobj=stream) as zipped:result=zipped.read(limit+1)
                else:result=stream.read(limit+1)
                if len(result)>limit:raise ValueError('Oversized SNODAS raster/header')
                return result
        header=read(member,1024*1024).decode('utf8')
        h=header_values(header)
        if 'Data file pathname' not in h:continue
        dataname=PurePosixPath(h['Data file pathname']).name
        data_member=members.get(dataname+'.gz') or members.get(dataname)
        if data_member is None:raise ValueError(f'Missing SNODAS raster for {name}')
        expected=int(h['Number of columns'])*int(h['Number of rows'])*2
        if expected>200_000_000:raise ValueError('Oversized SNODAS raster')
        yield decode(header,read(data_member,expected),dataname)
