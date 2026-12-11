"""Revision-aware catalogs for native NOHRSC, Stage IV and GTG Zarr frames."""
from datetime import datetime
import json
import logging
import os
from pathlib import Path
import re
from .types.filesystem import FilesystemSource
from .types.base import AvailableTime
from .types.inventory_io import run_inventory_io

LOG=logging.getLogger(__name__)

def field_aliases(source_id, fields):
    aliases={}
    for name,meta in fields.items():
        if source_id.startswith('NOHRSC_SNOWFALL_') and name=='snowfall' and meta.get('units')=='m':aliases['snowfall']=name
        if source_id.startswith('STAGE_IV_') and meta.get('shortName')=='tp' and meta.get('units') in ('kg m**-2','kg m-2','mm'):
            aliases['precipitation']=name
        if source_id=='GTG_CONUS' and meta.get('discipline')==0 and meta.get('parameterCategory')==19:
            if meta.get('parameterNumber')==31 and meta.get('typeOfLevel')=='atmosphere':aliases['edr_max']=name
            if meta.get('parameterNumber')==30 and meta.get('typeOfLevel')=='heightAboveSea':
                level=meta.get('scaledValueOfFirstFixedSurface',0)*10**(-meta.get('scaleFactorOfFirstFixedSurface',0))
                for feet in (10000,18000,30000):
                    if abs(level-feet*.3048)<.6:aliases[f'edr_{feet}ft']=name
    return aliases

class GuidanceSource(FilesystemSource):
    shared_inventory_snapshot=False
    zarr_decode_worker=True
    product_suite='guidance-v1'
    def __init__(self,source_id,label,group,root=None):
        self.forecast_inventory=source_id.startswith('GTG_')
        root=Path(root or os.getenv('WEBNMAP_GUIDANCE_ROOT',Path(os.getenv('WEBNMAP_DATA_ROOT','/data/store'))/'grid/guidance'))
        super().__init__(source_id_=source_id,label_=label,data_dir=root/source_id.lower(),filename_glob='*.zarr',
            time_regex=r'_(?P<year>\d{4})(?P<month>\d{2})(?P<day>\d{2})_(?P<hour>\d{2})(?P<minute>\d{2})_c',
            cycle_regex=r'_c(?P<cyear>\d{4})(?P<cmonth>\d{2})(?P<cday>\d{2})_(?P<chour>\d{2})' if self.forecast_inventory else None,
            fhr_regex=r'(?P<fhr>\d+)' if self.forecast_inventory else None,
            source_type='MODEL_DET' if self.forecast_inventory else 'ANALYSIS',
            data_category='gridded_forecast' if self.forecast_inventory else 'gridded_analysis',
            default_selected=6,timeline_hours=72,zarr_transport=True)
        self.source_group=group;self.regions=['CONUS'];self._signature=None;self._records=[]
    def refresh_inventory(self):
        signature=self._data_dir.stat().st_mtime_ns if self._data_dir.exists() else 0
        if signature==self._signature:return self._records
        best={}
        for path in self._data_dir.glob('*.zarr'):
            if not (path/'.zmetadata').is_file():continue
            try:
                attrs=json.loads((path/'.zattrs').read_text())
                if attrs.get('source_id')!=self.source_id or attrs.get('schema_version',0)<2:continue
                valid=datetime.fromisoformat(attrs['valid_time']);cycle=datetime.fromisoformat(attrs['cycle'])
                if valid.tzinfo is None or cycle.tzinfo is None:raise ValueError('Naive timestamp')
                aliases=field_aliases(self.source_id,attrs['fields'])
                hours=(valid-cycle).total_seconds()/3600 if self.forecast_inventory else None
                if hours is not None and (hours<0 or not hours.is_integer()):raise ValueError('Unsupported forecast lead')
                key=(cycle,valid) if self.forecast_inventory else valid
                rank=(path.stat().st_mtime_ns,path.name)
                record={'path':path,'valid':valid,'cycle':cycle,'hours':hours,'aliases':aliases,'rank':rank}
                if key not in best or rank>best[key]['rank']:best[key]=record
            except (ValueError,KeyError,OSError,TypeError) as error:LOG.warning('Skipping guidance frame %s: %s',path.name,error)
        records=sorted(best.values(),key=lambda r:(r['valid'],r['cycle']),reverse=True)
        mapping={}
        for record in records:
            for alias,name in record['aliases'].items():mapping.setdefault(alias,name)
        self.variable_map=mapping;self._records=records;self._signature=signature
        return records
    def _filtered(self,params=None):
        variables=(params or {}).get('variables',[])
        if isinstance(variables,str):variables=variables.split(',')
        return [r for r in self.refresh_inventory() if all(r['aliases'].get(k)==self.variable_map.get(k) and k in self.variable_map for k in variables)]
    def _list_times_sync(self,after=None,before=None,limit=200,params=None):
        result=[]
        for record in self._filtered(params):
            valid=record['valid']
            if after and valid<after or before and valid>before:continue
            key=f"{record['cycle']:%Y%m%d%H}_f{int(record['hours']):03d}" if self.forecast_inventory else f'{valid:%Y%m%d_%H%M}'
            result.append(AvailableTime(valid_time=valid,key=key,path=record['path'],
                cycle=record['cycle'].strftime('%Y%m%d%H') if self.forecast_inventory else None,fhr=record['hours']))
            if limit is not None and len(result)>=limit:break
        return result
    async def list_times(self,after=None,before=None,limit=200,params=None):
        return await run_inventory_io(self,self._list_times_sync,after,before,limit,params)
    def forecast_hours(self,cycle,variables=None):
        return sorted({r['hours'] for r in self._filtered({'variables':variables or []}) if r['cycle'].strftime('%Y%m%d%H')==cycle})
    async def resolve_forecast(self,cycle,fhr,variable=None):
        return await run_inventory_io(self,self._resolve,cycle,fhr,variable)
    def _resolve(self,cycle,hours,variable=None):
        for r in self._filtered({'variables':[variable] if variable else []}):
            if r['cycle'].strftime('%Y%m%d%H')==cycle and r['hours']==hours:return r['path']
        return None
    async def get_path(self,key):return await run_inventory_io(self,self._path,key)
    def _path(self,key):
        forecast=re.fullmatch(r'(\d{10})_f(\d+)',key)
        if forecast:return self._resolve(forecast[1],int(forecast[2]))
        # Already published URLs keep resolving after a newer revision arrives.
        if re.fullmatch(r'\d{8}_\d{4}_c\d{8}_\d{4}_[a-f0-9]{4,64}',key):
            path=self._data_dir/f'{self.source_id.lower()}_{key}.zarr'
            if (path/'.zmetadata').is_file():return path
        for r in self.refresh_inventory():
            immutable=r['path'].name.removeprefix(self.source_id.lower()+'_').removesuffix('.zarr')
            if key in (immutable,r['valid'].strftime('%Y%m%d_%H%M')):return r['path']
        return None

def make_guidance_sources(root=None):
    sources={}
    for hours in (6,24,48,72):
        key=f'NOHRSC_SNOWFALL_{hours}H';sources[key]=GuidanceSource(key,f'NOHRSC {hours}-h Snowfall','NOHRSC Snowfall',root)
    for hours in (1,6,24):
        key=f'STAGE_IV_CONUS_{hours:02d}H';sources[key]=GuidanceSource(key,f'Stage IV {hours}-h Precipitation','NCEP Stage IV',root)
    sources['GTG_CONUS']=GuidanceSource('GTG_CONUS','Graphical Turbulence Guidance','GTG',root)
    return sources
