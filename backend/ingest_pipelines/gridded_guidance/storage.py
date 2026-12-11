"""Transactional, content-addressed Zarr v2 publication with native values."""
from backend.ingest_pipelines.common import telemetry
import fcntl
import hashlib
import json
import os
from pathlib import Path
import shutil
import tempfile
from datetime import datetime, timezone

SCHEMA = 2

def file_hash(path):
    digest = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for block in iter(lambda:stream.read(1024*1024),b''): digest.update(block)
    return digest.hexdigest()

def publish(path, root, source, fields, *, dry_run=False):
    telemetry.enable('input_bytes', 'output_bytes')
    telemetry.input_file(path)
    import numpy as np
    import zarr
    from numcodecs import Blosc
    root=Path(root)/source.lower()
    digest=file_hash(path)
    frames={}; staging=[]; results=[]
    if not dry_run: root.mkdir(parents=True,exist_ok=True)
    lock = None
    try:
        if not dry_run:
            lock=(root/'.ingest.lock').open('a');fcntl.flock(lock,fcntl.LOCK_EX)
        for grid,meta,values in fields:
            valid=meta['valid_time'];cycle=meta['cycle']
            # NOHRSC headers vary in printed precision between physical
            # elements. Sub-millimeter coordinate roundoff is one grid.
            def canonical(value):
                if isinstance(value,float): return round(value,8)
                if isinstance(value,dict): return {k:canonical(v) for k,v in value.items()}
                return value
            grid_id=hashlib.sha256(json.dumps(canonical(grid),sort_keys=True).encode()).hexdigest()[:12]
            identity=(valid,cycle,grid_id)
            if identity not in frames:
                stamp=lambda s:datetime.fromisoformat(s).strftime('%Y%m%d_%H%M')
                revision=hashlib.sha256(f'{digest}:{source}:{SCHEMA}:{identity}'.encode()).hexdigest()[:16]
                final=root/f'{source.lower()}_{stamp(valid)}_c{stamp(cycle)}_{revision}.zarr'
                entry={'path':str(final),'fields':{},'grid':grid,'valid_time':valid,'cycle':cycle,'existing':(final/'.zmetadata').is_file()}
                frames[identity]=entry
                if not dry_run and not entry['existing']:
                    stage=Path(tempfile.mkdtemp(prefix='.guidance-',dir=root)); staging.append(stage)
                    version='zarr_format' if int(zarr.__version__.split('.')[0])>=3 else 'zarr_version'
                    store=zarr.open_group(str(stage),mode='w',**{version:2})
                    store.attrs.update({**grid,'source_id':source,'valid_time':valid,'cycle':cycle,
                        'source_file':Path(path).name,'source_sha256':digest,'schema_version':SCHEMA,
                        'published_at':datetime.now(timezone.utc).isoformat(),'attribution':'NOAA/NWS'})
                    entry.update(store=store,stage=stage)
            entry=frames[identity];name=meta['key']
            if name in entry['fields']: raise ValueError(f'Duplicate GRIB field identity: {name}')
            if values.shape != (grid['nj'],grid['ni']): raise ValueError('Field and grid shape differ')
            if np.isinf(values).any(): raise ValueError(f'{name}: infinite values')
            entry['fields'][name]={k:v for k,v in meta.items() if k!='key'}
            if dry_run or entry['existing']:continue
            array=entry['store'].create_dataset(name,shape=values.shape,dtype='<f4',
                chunks=(min(512,grid['nj']),min(512,grid['ni'])),fill_value=np.nan,
                compressor=Blosc(cname='zstd',clevel=3,shuffle=Blosc.BITSHUFFLE))
            array[:]=values
            array.attrs.update({'_ARRAY_DIMENSIONS':['y','x'],**meta})
        if not frames:raise ValueError('No supported fields found; nothing published')
        if file_hash(path)!=digest:raise ValueError('Input changed while decoding; nothing published')
        # Complete every staged frame before making any visible.
        for entry in frames.values():
            if 'store' in entry:
                entry['store'].attrs['fields']=entry['fields']
                zarr.consolidate_metadata(str(entry['stage']))
        for entry in frames.values():
            if 'store' in entry:
                os.rename(entry['stage'],entry['path'])
                telemetry.published(entry['path'])
            results.append({k:v for k,v in entry.items() if k not in ('store','stage')})
        return results
    finally:
        for stage in staging:
            if stage.exists():shutil.rmtree(stage)
        if lock:lock.close()
