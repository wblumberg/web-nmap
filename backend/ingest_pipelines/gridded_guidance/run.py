"""Ingest NOAA snow, precipitation, turbulence and icing grids as native Zarr v2."""
from backend.ingest_pipelines.common import telemetry
import argparse
from datetime import datetime, timedelta, timezone
import json
import logging
import os
from pathlib import Path
import re
import tempfile
import time
from urllib.parse import urlparse
import requests
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry
from . import feeds, storage

LOG=logging.getLogger('gridded_guidance')

def session():
    value=requests.Session()
    retry=Retry(total=3,backoff_factor=1,status_forcelist=(429,500,502,503,504),allowed_methods=('GET','HEAD'))
    value.mount('https://',HTTPAdapter(max_retries=retry))
    # Keep requests' standard agent: NOHRSC rejects some custom agent strings.
    value.headers['Accept-Encoding']='identity'
    return value

def fetch(http,url,cache,max_bytes):
    import hashlib
    name=Path(urlparse(url).path).name
    if not re.fullmatch(r'[A-Za-z0-9_.-]+',name) or name in ('.','..'):raise ValueError('Invalid download basename')
    directory=Path(cache)/hashlib.sha256(url.encode()).hexdigest()[:16];directory.mkdir(parents=True,exist_ok=True)
    path=directory/name;record=directory/'download.json'
    old=json.loads(record.read_text()) if record.exists() and path.exists() else {}
    headers={}
    if old.get('etag'):headers['If-None-Match']=old['etag']
    if old.get('last_modified'):headers['If-Modified-Since']=old['last_modified']
    temporary=None
    with telemetry.Transfer() as measured, http.get(url,headers=headers,stream=True,timeout=(20,120)) as response:
        if response.status_code==304:
            if not path.exists():raise ValueError('304 response without a cached input')
            return path,False
        response.raise_for_status()
        if int(response.headers.get('Content-Length',0))>max_bytes:raise ValueError('Input exceeds download size limit')
        count=0
        try:
            with tempfile.NamedTemporaryFile(dir=directory,prefix='.download-',delete=False) as output:
                temporary=Path(output.name)
                for block in response.iter_content(1024*1024):
                    measured.add(len(block))
                    count+=len(block)
                    if count>max_bytes:raise ValueError('Input exceeds download size limit')
                    output.write(block)
                output.flush();os.fsync(output.fileno())
            if not count:raise ValueError('Empty download')
            length=response.headers.get('Content-Length')
            if length and not response.headers.get('Content-Encoding') and count!=int(length):raise ValueError('Truncated download')
            os.replace(temporary,path)
            metadata={'url':url,'etag':response.headers.get('ETag'),'last_modified':response.headers.get('Last-Modified'),'bytes':count}
            with tempfile.NamedTemporaryFile('w',dir=directory,delete=False) as output:
                marker=Path(output.name);json.dump(metadata,output)
            os.replace(marker,record)
        finally:
            if temporary is not None:temporary.unlink(missing_ok=True)
    return path,True

def decode(product,path):
    if product=='snodas':from .snodas import fields
    elif product=='snowfall':from .snowfall import fields
    else:from .grib import fields
    return fields(path)

def local_source(args,path):
    name=path.name
    if args.source_id:return args.source_id
    if args.product=='snodas':return 'SNODAS_UNMASKED' if args.unmasked else 'SNODAS'
    if args.product=='snowfall':
        match=re.search(r'_(\d+h)_',name)
        return 'NOHRSC_SNOWFALL_'+(match[1].upper() if match else 'LOCAL')
    if args.product=='stage-iv':
        match=re.search(r'\.(01|06|24)h\.',name)
        return 'STAGE_IV_'+args.region.upper()+'_'+(match[1]+'H' if match else 'LOCAL')
    if args.product=='gtg':return 'GTG_'+args.region.upper()
    if name.startswith('cip.') or args.icing_kind=='current':return 'CIP_'+args.region.upper()
    if '.ifi.' in name or args.icing_kind=='forecast':return 'IFI_'+args.region.upper()
    raise ValueError('Renamed local icing files require --icing-kind current/forecast or --source-id')

def parser():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--product',required=True,choices=('snodas','snowfall','stage-iv','gtg','icing'))
    p.add_argument('--input',nargs='+',type=Path,help='Local provider files; skips discovery and downloading')
    p.add_argument('--date',type=lambda s:datetime.strptime(s,'%Y-%m-%d').replace(tzinfo=timezone.utc),help='UTC day; default today')
    p.add_argument('--days',type=int,default=2,help='Days to inspect including selected date (default 2)')
    p.add_argument('--forecast-hours',help='Comma-separated native forecast hours; default all published hours in latest cycle/day')
    p.add_argument('--icing-kind',choices=('current','forecast','both'),default='both')
    p.add_argument('--region',choices=('conus','ak'),default='conus')
    p.add_argument('--unmasked',action='store_true',help='SNODAS unmasked archive')
    p.add_argument('--source-id',help='Explicit local-file source identity')
    p.add_argument('--output-root',type=Path,default=Path(os.environ.get('WEBNMAP_GUIDANCE_ROOT','/data/store/grid/guidance')))
    p.add_argument('--cache-root',type=Path,default=Path(os.environ.get('WEBNMAP_GUIDANCE_CACHE','/data/store/cache/guidance')))
    p.add_argument('--max-files',type=int,default=4,help='Maximum files processed per poll; 0 means all (default 4)')
    p.add_argument('--max-download-mib',type=int,default=2048)
    p.add_argument('--dry-run',action='store_true',help='Remote: list URLs only; local: decode/validate without writing')
    return p

@telemetry.work
def main(argv=None):
    args=parser().parse_args(argv)
    logging.basicConfig(level=logging.INFO,format='%(asctime)s %(levelname)s %(message)s')
    if args.days<1 or args.max_files<0 or args.max_download_mib<1:raise ValueError('Invalid ingest limits')
    if args.source_id and not re.fullmatch('[A-Z][A-Z0-9_]*',args.source_id):raise ValueError('Invalid source identity')
    if args.region!='conus' and args.product in ('snodas','snowfall'):raise ValueError('Snow products use their native North American domain')
    failures=processed=0
    http=session()
    try:
        if args.input:
            inputs=[(path,local_source(args,path)) for path in args.input]
        else:
            day=args.date or datetime.now(timezone.utc)
            hours={int(x) for x in args.forecast_hours.split(',')} if args.forecast_hours else None
            inputs=[]
            for offset in range(args.days):
                inputs.extend(feeds.discover(http,args.product,day=day-timedelta(days=offset),region=args.region,
                    hours=hours,icing_kind=args.icing_kind,masked=not args.unmasked))
            inputs=sorted(set(inputs),reverse=True)
            if args.dry_run:
                for url,source in inputs:print(json.dumps({'source':source,'url':url}))
                return 0
        for item,source in inputs:
            if args.max_files and processed>=args.max_files:
                LOG.info('Reached --max-files=%d; remaining inputs deferred to the next poll',args.max_files)
                break
            try:
                marker=None
                if args.input:path=item
                else:
                    path,changed=fetch(http,item,args.cache_root,args.max_download_mib*1024**2)
                    marker=path.with_name(path.name+'.published.json')
                    if not changed and marker.exists():
                        receipt=json.loads(marker.read_text())
                        if receipt.get('schema')==storage.SCHEMA and receipt.get('output_root')==str(args.output_root.resolve()) and receipt.get('source')==source and all((Path(p)/'.zmetadata').exists() for p in receipt['paths']):
                            LOG.info('Unchanged: %s',path.name);continue
                    time.sleep(.25)
                processed+=1
                result=storage.publish(path,args.output_root,source,decode(args.product,path),dry_run=args.dry_run)
                for frame in result:
                    summary={k:frame[k] for k in ('path','valid_time','cycle','existing')}
                    summary.update(source=source,field_count=len(frame['fields']),grid_type=frame['grid']['grid_type'])
                    print(json.dumps(frame if args.dry_run else summary),flush=True)
                if marker is not None:
                    with tempfile.NamedTemporaryFile('w',dir=path.parent,delete=False) as output:
                        temporary=Path(output.name)
                        json.dump({'schema':storage.SCHEMA,'output_root':str(args.output_root.resolve()),'source':source,'paths':[r['path'] for r in result]},output)
                    os.replace(temporary,marker)
            except Exception:
                LOG.exception('Input failed; retained: %s',item);failures+=1
        LOG.info('Finished product=%s processed=%d failures=%d',args.product,processed,failures)
        return int(bool(failures))
    finally:http.close()

if __name__=='__main__':raise SystemExit(main())
