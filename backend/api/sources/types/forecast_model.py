"""One model catalog over separately published upstream forecast stores."""
from __future__ import annotations

from datetime import datetime, timezone
import json
import logging
import math
from pathlib import Path
import re

from .base import AvailableTime
from .filesystem import FilesystemSource
from .inventory_io import run_inventory_io

LOG=logging.getLogger(__name__)


def variables_from(params):
    value=(params or {}).get('variables')
    return [v for v in value.split(',') if v] if isinstance(value,str) else list(value or [])


class ForecastModelSource(FilesystemSource):
    """Resolve exact cycle/field/lead requests; never borrow another cycle."""
    shared_inventory_snapshot=False
    forecast_inventory=True
    zarr_decode_worker=True
    keyed_fragments=False

    def __init__(self, source_id, label, directories, aliases=(), source_type='MODEL_DET', product_suite='model-v1', *, eager=True):
        self.directories=tuple(Path(p) for p in directories)
        self.aliases=list(aliases)
        self._product_suite=product_suite
        from backend.contour_products import capabilities
        self.contour_products = capabilities(source_id)
        super().__init__(source_id_=source_id,label_=label,data_dir=self.directories[0],
            filename_glob='*.zarr',time_regex='YYYYMMDDHH.zarr',cycle_regex='CYYYYCMMCDDCHH.zarr',
            human_readable=True,source_type=source_type,data_category='gridded_forecast',
            zarr_transport=True,default_selected=-9999)
        self._records=[]
        self._cycle_cache={}
        self._directory_signature=None
        self._manifest_cache = {}
        self.product_suite = self._product_suite
        if eager:
            self.refresh_inventory()

    @property
    def watch_directories(self):
        return self.directories

    def refresh_inventory(self):
        # Published stores are immutable and atomically renamed into these dirs.
        signature=tuple((p, p.stat().st_mtime_ns if p.exists() else None) for p in self.directories)
        if signature==self._directory_signature:return self._records
        records=[]
        next_cache = {}
        for directory in self.directories:
            for path in directory.glob('*.zarr'):
                try:
                    manifest_path = path / 'webnmap.json'
                    stat = manifest_path.stat()
                    identity = (stat.st_ino, stat.st_mtime_ns, stat.st_size)
                    cached = self._manifest_cache.get(path)
                    if cached and cached[0] == identity:
                        records.append(cached[1])
                        next_cache[path] = cached
                        continue
                    manifest=json.loads(manifest_path.read_text())
                    cycle=manifest['cycle']
                    fragment_pattern = r'(\d{10})_f(\d+)(?:_[a-f0-9]{32})?' if self.keyed_fragments else r'(\d{10})_f(\d+)'
                    fragment = re.fullmatch(fragment_pattern, path.stem)
                    if not re.fullmatch(r'\d{10}',cycle) or not (path.stem==cycle or fragment and fragment.group(1)==cycle):
                        raise ValueError('store filename and initialization disagree')
                    config=manifest['config']
                    if directory.name!=config['source_id'].lower():
                        raise ValueError('source ID does not match its directory')
                    leads=manifest['lead_hours']
                    if not leads or any(not isinstance(h,(int,float)) or not math.isfinite(h) or h<0 for h in leads):
                        raise ValueError('invalid forecast lead inventory')
                    if fragment:
                        expected=manifest['expected_lead_hours']
                        if len(leads)!=1 or leads[0]*3600 != int(fragment.group(2)) or not isinstance(expected,list) or not expected or any(type(h) not in (int,float) or not math.isfinite(h) or h<0 for h in expected) or leads[0] not in expected or len(set(expected)) != len(expected):
                            raise ValueError('invalid incremental forecast inventory')
                    # The API needs routing/coverage, not thousands of copies
                    # of the complete ingest recipe and field provenance.
                    record = {key: manifest[key] for key in ('cycle', 'lead_hours', 'grid',
                        'expected_lead_hours', 'unavailable_products', 'unavailable_lead_hours') if key in manifest}
                    record.update(path=path, config={key: config[key] for key in ('source_id', 'dataset_id') if key in config},
                        products={name: {'units': meta.get('units')} for name, meta in manifest['products'].items()})
                    records.append(record)
                    next_cache[path] = (identity, record)
                except (OSError,ValueError,KeyError,TypeError) as exc:
                    LOG.warning('Skipping invalid forecast store %s: %s',path,exc)
        self._records=records
        self._manifest_cache = next_cache
        self._cycle_cache={}
        self._directory_signature=signature
        self.variable_map={name:name for record in records for name in record['products']}
        self.timeline_hours=max((max(r['lead_hours']) for r in records),default=48)
        self.product_suite=self._product_suite
        latest=max(records, key=lambda record: record['cycle'], default={})
        self.unavailable_products=latest.get('unavailable_products', {})
        self.unavailable_lead_hours=latest.get('unavailable_lead_hours', {})
        return records

    def _cycle_records(self,cycle):
        self.refresh_inventory()
        if cycle in self._cycle_cache:
            return self._cycle_cache[cycle]
        records=[r for r in self.refresh_inventory() if r['cycle']==cycle]
        # Prefer the richer published recipe, then the longer native horizon.
        records.sort(key=lambda r:(-len(r['products']),-max(r['lead_hours']),str(r['path'])))
        records=self._compatible_cycle_records(records, cycle)
        self._cycle_cache[cycle]=records
        return records

    def _compatible_cycle_records(self, records, cycle):
        if records:
            reference=records[0].get('grid',{})
            grid_keys=('grid_type','ni','nj','lat_min','lat_max','lon_min','lon_max','dx','dy','proj_params')
            compatible=[]
            for record in records:
                if any(record.get('grid',{}).get(k)!=reference.get(k) for k in grid_keys):
                    LOG.warning('Ignoring incompatible grid in %s for model cycle %s',record['path'],cycle)
                    continue
                shared = set(record['products']) & set(records[0]['products'])
                if any(record['products'][field].get('units') != records[0]['products'][field].get('units') for field in shared):
                    LOG.warning('Ignoring incompatible field units in %s for model cycle %s',record['path'],cycle)
                    continue
                compatible.append(record)
            records=compatible
        return records

    @staticmethod
    def _field_hours(record,field):
        if field not in record['products']:return set()
        missing=record.get('unavailable_lead_hours',{}).get(field,[])
        return set(record['lead_hours'])-set(missing)

    def forecast_hours(self,cycle,variables=None):
        records=self._cycle_records(cycle)
        if not variables:return sorted({h for r in records for h in r['lead_hours']})
        inventories=[{h for r in records for h in self._field_hours(r,field)} for field in variables]
        return sorted(set.intersection(*inventories))

    def cycle_inventory(self,cycle,variables=None):
        records=self._cycle_records(cycle)
        fields=sorted({field for r in records for field in r['products']})
        result = {'feeds':[{'source_id':r['config']['source_id'],'dataset_id':r['config'].get('dataset_id'),
                          'lead_hours':r['lead_hours']} for r in records],
                'field_hours':{field:sorted({h for r in records for h in self._field_hours(r,field)}) for field in fields}}
        incremental = [r for r in records if 'expected_lead_hours' in r]
        if incremental:
            expected = {h for r in incremental for h in r['expected_lead_hours']}
            available = set(self.forecast_hours(cycle,variables))
            if variables:
                # Declared initialization-only gaps are not expected for those fields.
                for r in records:
                    for field in variables:
                        expected.difference_update(set(r.get('unavailable_lead_hours', {}).get(field, [])) - available)
            result['local_progress'] = {'available':len(available & expected), 'expected':len(expected)}
        return result

    def forecast_grid(self, cycle, variable, fhr=None):
        for record in self._cycle_records(cycle):
            if self._field_hours(record, variable) and (fhr is None or fhr in self._field_hours(record, variable)):
                return record['grid']
        return None

    async def resolve_forecast(self,cycle,fhr,variable=None):
        return await run_inventory_io(self, self._resolve_forecast_sync, cycle, fhr, variable)

    def _resolve_forecast_sync(self,cycle,fhr,variable=None):
        for record in self._cycle_records(cycle):
            hours=self._field_hours(record,variable) if variable else set(record['lead_hours'])
            if fhr in hours:return record['path']
        return None

    async def list_times(self,after=None,before=None,limit=200,params=None):
        return await run_inventory_io(self, self._list_times_sync, after, before, limit, params)

    def _list_times_sync(self,after=None,before=None,limit=200,params=None):
        records=self.refresh_inventory()
        cycles=sorted({r['cycle'] for r in records},reverse=True)
        requested=variables_from(params)
        result=[]
        for cycle in cycles:
            date=datetime.strptime(cycle,'%Y%m%d%H').replace(tzinfo=timezone.utc)
            if after is not None and date<after or before is not None and date>before:continue
            if requested and not self.forecast_hours(cycle,requested):continue
            candidate=next(iter(self._cycle_records(cycle)),None)
            if candidate is None:continue
            result.append(AvailableTime(valid_time=date,key=date.strftime('%Y%m%d_%H%M'),
                cycle=cycle,path=candidate['path'],size_bytes=0))
            if len(result)>=limit:break
        return result

    async def get_path(self,key):
        return await run_inventory_io(self, self._get_path_sync, key)

    def _get_path_sync(self,key):
        match=re.fullmatch(r'(\d{10})_f(\d+(?:\.\d+)?)',key)
        if match:return self._resolve_forecast_sync(match[1],float(match[2]))
        cycle=key.replace('_','')
        if len(cycle)==12 and cycle.endswith('00'):cycle=cycle[:10]
        if not re.fullmatch(r'\d{10}',cycle):return None
        records=self._cycle_records(cycle)
        return records[0]['path'] if records else None
