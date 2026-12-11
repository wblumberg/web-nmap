"""SPC's native ensemble means, kept separate from dynamical.org RRFS."""
from pathlib import Path
import json
from backend.weather_definitions.spc_refs_guidance import GUIDANCE, dataset_id
from backend.ingest_pipelines.forecasts.spc_refs import default_root, NATIVE_TIME_AXES, FIELDS
from .types.forecast_model import ForecastModelSource


class SpcRefsSource(ForecastModelSource):
    zarr_preserve_native_dtype = True
    zarr_cache_decoded = False
    keyed_fragments = True

    def __init__(self, root=None):
        root = Path(root if root is not None else default_root())
        super().__init__('SPC_REFS', 'SPC REFS',
            [root / 'spc_refs', root / 'native_fragments' / 'spc_refs',
             *(root / 'native_views' / axis / 'spc_refs'
                                   for axis in NATIVE_TIME_AXES),
             *(root / 'guidance' / family / 'native_views' / 'valid_time' / 'spc_refs'
                                   for family in GUIDANCE)])
        self.source_type = 'MODEL_ENS'

    def _compatible_cycle_records(self, records, cycle):
        # Preserve strict grid checks within each family. SPC postprocessing
        # has its own coarser grid, selected by the requested variable.
        families = {dataset_id(name) for name in GUIDANCE}
        groups = {}
        for record in records:
            dataset = record['config'].get('dataset_id')
            key = dataset if dataset in families else 'native'
            groups.setdefault(key, []).append(record)
        compatible = super()._compatible_cycle_records
        accepted = {r['path'] for group in groups.values() for r in compatible(group, cycle)}
        return [r for r in records if r['path'] in accepted]

    def forecast_hours(self, cycle, variables=None):
        hours = super().forecast_hours(cycle, variables)
        if variables and len(variables) > 1:
            # A multi-field product needs a common grid. Do not silently put
            # 40-km probabilities onto the 3-km native ensemble grid.
            hours = [hour for hour in hours if len({json.dumps(self.forecast_grid(cycle, field, hour), sort_keys=True)
                                                   for field in variables}) == 1]
        return hours

    def cycle_inventory(self, cycle, variables=None):
        result = super().cycle_inventory(cycle, variables or [field for field, _ in FIELDS.values()])
        if variables and any(name.startswith('refs_') for name in variables):
            # The display-hour progress bar does not describe native fields.
            result.pop('local_progress', None)
        return result
