"""Member-wise forecast diagnostics with explicit source, level and time semantics."""
from __future__ import annotations

from collections import Counter
import json
import os

import numpy as np
import xarray as xr

MS_PER_KNOT = 1852 / 3600
PTYPE_CODES = {'none': 0, 'rain': 1, 'snow': 2, 'freezing_rain': 3, 'sleet': 4, 'mixed_other': 5}


class UnavailableField(ValueError):
    """A configured source field or exact pressure level is not published."""


def relative_humidity(temperature, dewpoint):
    """RH (%) from Celsius T/Td, Bolton liquid-water saturation approximation."""
    valid = np.isfinite(temperature) & np.isfinite(dewpoint)
    return (100 * np.exp(17.67 * dewpoint / (dewpoint + 243.5)
                         - 17.67 * temperature / (temperature + 243.5))).clip(0, 100).where(valid)


def snow_depth(swe_m, density):
    """Snow depth m = SWE m * water density / snow density kg m-3."""
    depth = swe_m * 1000 / density.where(density > 0)
    return xr.where(swe_m == 0, 0, depth).where(np.isfinite(swe_m) & (swe_m >= 0))


def ptype_from_flags(rain, snow, freezing_rain, sleet):
    """0=dry, 1=rain, 2=snow, 3=freezing rain, 4=sleet, 5=mixed/other.

    All four flags must be present and within 0..1. Multiple positive flags
    retain mixed/transition information instead of choosing an arbitrary type.
    Averaged native flags represent presence during their native time window.
    """
    flags = [rain, snow, freezing_rain, sleet]
    valid = xr.ones_like(rain, dtype=bool)
    count = xr.zeros_like(rain)
    category = xr.zeros_like(rain)
    for code, flag in enumerate(flags, 1):
        valid = valid & np.isfinite(flag) & (flag >= 0) & (flag <= 1)
        present = flag > 0
        count = count + present.astype('int8')
        category = xr.where(present, code, category)
    return xr.where(count > 1, 5, category).where(valid)


def ptype_from_ecmwf(code):
    """Map ECMWF table 4.201 codes, keeping missing 255 out of denominators."""
    out = xr.full_like(code, np.nan, dtype='float32')
    for target, originals in {0: [0], 1: [1, 2, 11], 2: [5, 6], 3: [3, 12],
                              4: [8], 5: [4, 7, 9, 10, 13, 14]}.items():
        out = xr.where(code.isin(originals), target, out)
    return out


def category_probability(da, code, member='ensemble_member'):
    return ((da == code).where(da.notnull()).mean(member) * 100)


def dominant_ptype(da, member='ensemble_member'):
    """Modal type among precipitating members; ties become mixed/uncertain.

    Dry members do not vote for a precipitation type. All-dry=0; no data=NaN.
    This is not a precipitation-occurrence probability.
    """
    categories = xr.IndexVariable('ptype_category', [1, 2, 3, 4, 5])
    counts = xr.concat([(da == code).sum(member) for code in categories.values], dim=categories)
    maximum = counts.max('ptype_category')
    winner = counts.idxmax('ptype_category')
    tie = (counts == maximum).sum('ptype_category') > 1
    return xr.where(maximum == 0, 0, xr.where(tie, 5, winner)).where(da.count(member) > 0)


def ncep_run_total(amount, requested_hours):
    """Sum nonoverlapping native accumulation windows, never all 3-hour steps.

    NCEP source windows reset each six hours. At a non-six-hour endpoint, add
    only that endpoint's partial window to the completed six-hour blocks.
    Any missing contributing block leaves the run total missing.
    """
    hours = amount.lead_time.values.astype('timedelta64[h]').astype(int)
    outputs = []
    template = amount.isel(lead_time=0, drop=True)
    for end in requested_hours:
        if end == 0:
            value = xr.zeros_like(template)
        else:
            boundaries = list(range(6, end + 1, 6))
            if end % 6:
                boundaries.append(end)
            if not set(boundaries).issubset(set(hours)):
                raise ValueError('run-total precipitation needs every six-hour block and any partial endpoint')
            value = amount.sel(lead_time=np.array(boundaries, dtype='timedelta64[h]')).sum('lead_time', skipna=False)
        outputs.append(value)
    return xr.concat(outputs, dim=xr.IndexVariable('lead_time', np.array(requested_hours, dtype='timedelta64[h]')))


class ForecastResolver:
    """Resolve a product's sources from one pinned cycle across Zarr groups."""
    def __init__(self, root, config, cycle, opener, selector):
        self.root, self.config, self.cycle = root, config, cycle
        self.opener, self.selector = opener, selector
        self.groups = {config.get('group'): root}
        self.selections = {}
        self.fields = {}
        from .read_cache import ReadCache
        self.read_cache = ReadCache(int(os.environ.get('WEBNMAP_DYNAMICAL_READ_CACHE_MIB', '512')) * 1024**2)
        self.source_arrays = {}
        uses, reusable = Counter(), set()
        for index, request in enumerate(config['variables'].values()):
            descriptors = request['inputs'].values() if request.get('derive') else [request]
            for descriptor in descriptors:
                identity = self.source_identity(descriptor)
                uses[identity] += 1
                if index == 0 or request.get('derive') in ('ncep_run_total', 'run_total_interval'):
                    reusable.add(identity)
        self.reusable_sources = reusable | {identity for identity, count in uses.items() if count > 1}

    def source_identity(self, descriptor):
        descriptor = {'source': descriptor} if isinstance(descriptor, str) else descriptor
        return (descriptor.get('group', self.config.get('group')), descriptor['source'],
                json.dumps(descriptor.get('selectors', {}), sort_keys=True))

    def close(self):
        self.read_cache.close()
        for group, ds in self.groups.items():
            if ds is not self.root:
                ds.close()

    def dataset(self, group=None):
        if group not in self.groups:
            self.groups[group] = self.opener({**self.config, 'group': group, '_store': self.root.encoding.get('_webnmap_store')})
        return self.groups[group]

    def source(self, descriptor, hours=None):
        descriptor = {'source': descriptor} if isinstance(descriptor, str) else descriptor
        group = descriptor.get('group', self.config.get('group'))
        selected_hours = tuple(hours if hours is not None else self.config['lead_hours'])
        key = (group, selected_hours)
        if key not in self.selections:
            cfg = {**self.config, 'cycle': np.datetime_as_string(self.cycle, unit='s') + 'Z',
                   'lead_hours': list(selected_hours), 'selectors': {}}
            self.selections[key] = self.selector(self.dataset(group), cfg)[0]
        selected = self.selections[key]
        source = descriptor['source']
        if source not in selected:
            raise UnavailableField(f'{source} is not provided in {group or "surface"}')
        da = selected[source]
        for coord, value in descriptor.get('selectors', {}).items():
            if coord not in da.coords or value not in da[coord].values:
                raise UnavailableField(f'{source}: exact {coord}={value} is unavailable')
            da = da.sel({coord: value}, drop=True)
        if descriptor.get('input_units') and da.attrs.get('units') != descriptor['input_units']:
            raise ValueError(f'{source}: expected units {descriptor["input_units"]}, found {da.attrs.get("units")}')
        from .dynamical_forecasts import spatial_dims
        expected = {'lead_time', *spatial_dims(selected)} | ({'ensemble_member'} if self.config['mode'] == 'ensemble' else set())
        if set(da.dims) != expected:
            raise ValueError(f'{source}: unresolved dimensions {da.dims}')
        # Avoid eager arithmetic against an unchunked remote backend.
        identity = self.source_identity(descriptor)
        array_key = (identity, selected_hours)
        if array_key not in self.source_arrays:
            raw = da.reset_coords(drop=True)
            self.source_arrays[array_key] = (self.read_cache.wrap(raw, identity) if identity in self.reusable_sources
                else raw.chunk({d: 1 if d == 'lead_time' else -1 for d in raw.dims}))
        da = self.source_arrays[array_key]
        da = da.where(np.isfinite(da))
        if 'valid_min' in descriptor:
            da = da.where(da >= descriptor['valid_min'])
        if 'valid_max' in descriptor:
            da = da.where(da <= descriptor['valid_max'])
        if 'max_abs' in descriptor:
            da = da.where(abs(da) <= descriptor['max_abs'])
        if descriptor.get('before_cycle') and self.cycle < np.datetime64(descriptor['before_cycle']):
            da = da * descriptor['before_cycle_scale']
        return da

    def resolve(self, name, request):
        if name in self.fields:
            return self.fields[name]
        operation = request.get('derive')
        if not operation:
            value = self.source(request)
        elif operation == 'ncep_run_total':
            ends = self.config['lead_hours']
            needed = sorted(set(range(6, max(ends) + 1, 6)) | {h for h in ends if h % 6})
            if not needed:
                needed = [0]
            value = ncep_run_total(self.source(request['inputs']['amount'], needed), ends)
        elif operation == 'run_total_interval':
            descriptor = request['inputs']['amount']
            remote = self.dataset(descriptor.get('group'))
            all_hours = remote.lead_time.values.astype('timedelta64[h]').astype(int)
            needed = set(self.config['lead_hours'])
            previous = {}
            for hour in self.config['lead_hours']:
                earlier = all_hours[all_hours < hour]
                previous[hour] = int(earlier.max()) if earlier.size else None
                if previous[hour] is not None:
                    needed.add(previous[hour])
            amount = self.source(descriptor, sorted(needed))
            values = []
            for hour in self.config['lead_hours']:
                current = amount.sel(lead_time=np.timedelta64(hour, 'h'), drop=True)
                prev = previous[hour]
                value = current if prev is None else current - amount.sel(lead_time=np.timedelta64(prev, 'h'), drop=True)
                # Small roundoff can occur when differencing stored totals.
                values.append(value.where(value >= -1e-4).clip(min=0))
            value = xr.concat(values, dim=xr.IndexVariable('lead_time', np.array(self.config['lead_hours'], dtype='timedelta64[h]')))
        else:
            inputs = {key: self.source(spec) for key, spec in request['inputs'].items()}
            if operation == 'difference':
                value = inputs['upper'] - inputs['lower']
            elif operation == 'bulk_wind_speed':
                value = np.hypot(inputs['u_upper'] - inputs['u_lower'], inputs['v_upper'] - inputs['v_lower'])
            elif operation == 'relative_humidity':
                value = relative_humidity(inputs['temperature'], inputs['dewpoint'])
            elif operation == 'snow_depth':
                value = snow_depth(inputs['swe'], inputs['density'])
            elif operation == 'ptype_flags':
                value = ptype_from_flags(**inputs)
            elif operation == 'ptype_ecmwf':
                value = ptype_from_ecmwf(inputs['code'])
            else:
                raise ValueError(f'unknown diagnostic: {operation}')
        self.fields[name] = value
        return value

    def prepare(self, selected):
        """Return a lazy dataset with resolved aliases and honest availability."""
        result = selected.copy()
        cfg = {**self.config, 'variables': {}}
        availability = dict(self.config.get('unavailable_products', {}))
        for name, request in self.config['variables'].items():
            try:
                value = self.resolve(name, request)
            except UnavailableField as exc:
                if request.get('on_unavailable') != 'skip':
                    raise
                availability[name] = str(exc)
                continue
            for dim in value.dims:
                if dim in selected.coords and not np.array_equal(value[dim].values, selected[dim].values):
                    raise ValueError(f'{name}: source group does not share the exact {dim} grid/coordinates')
            result[name] = value
            # Retain provenance while passing an ordinary alias to the reducer.
            cfg['variables'][name] = {**request, 'source': name, 'input_units': None,
                                      'source_definition': request}
        if not cfg['variables']:
            raise ValueError('none of the configured products are available')
        return result, cfg, availability
