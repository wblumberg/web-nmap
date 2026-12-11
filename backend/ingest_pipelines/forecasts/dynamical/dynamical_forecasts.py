"""Subset dynamical.org forecasts and publish WebNMAP Zarr v2 cycle stores.

Use a separate Python 3.12+ processor environment with environments/python/model_ingest.yaml.
The backend continues reading ordinary local Zarr and needs no Icechunk client.
"""
from __future__ import annotations

from backend.ingest_pipelines.common import telemetry
import argparse
import contextlib
import fcntl
import hashlib
import json
import logging
import math
import os
import re
import shutil
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import xarray as xr

from backend.ingest_pipelines.common import ensemble as ens
from backend.ingest_pipelines.common.progress import Stage, timed, dask_stage, add_progress_arguments, configure_logging
from backend.ingest_pipelines.display_encoding import default_display_policy, default_model_storage_policy, DEFAULT_MODEL_ENCODING
from .storage_encoding import normalize_storage_policy, prepare_storage

LOG = logging.getLogger('dynamical_forecasts')
PRESETS = {
    'gefs025': 'noaa-gefs-forecast-10-day-0-25-degree-virtual',
    'gefs050': 'noaa-gefs-forecast-16-day-0-5-degree-virtual',
    'ifs_ens': 'ecmwf-ifs-ens-forecast-15-day-0-25-degree',
    'aifs_ens': 'ecmwf-aifs-ens-forecast',
    'ifs_ens_virtual': 'ecmwf-ifs-ens-forecast-6-day-0-25-degree-virtual',
    'gfs_virtual': 'noaa-gfs-forecast-virtual',
}
class IncompleteCycleError(ValueError):
    """Requested input coverage is not available for every lead frame."""


STATISTICS = {'identity', 'mean', 'spread', 'min', 'max', 'percentile',
              'probability_exceedance', 'probability_in_range',
              'neighborhood_probability', 'pmm', 'member', 'category_probability', 'dominant_category'}


def timestamp(value):
    dt = datetime.fromisoformat(str(value).replace('Z', '+00:00'))
    if dt.tzinfo is None:
        raise ValueError('cycle must include Z or a UTC offset')
    dt = dt.astimezone(timezone.utc)
    if dt.minute or dt.second or dt.microsecond:
        raise ValueError('cycle must be on a whole UTC hour')
    return np.datetime64(dt.replace(tzinfo=None), 'ns')


def load_config(path):
    from backend.configuration_io import load_document
    config = load_document(path)
    if not isinstance(config, dict):
        raise ValueError('config must be a mapping')
    if config.get('preset'):
        config['dataset_id'] = PRESETS[config['preset']]
    if not config.get('dataset_id'):
        raise ValueError('dataset_id or preset is required')
    if not re.fullmatch(r'DYNAMICAL_[A-Z0-9_]+', config.get('source_id', '')):
        raise ValueError('source_id must start with DYNAMICAL_ and use uppercase letters/digits/underscores')
    if config.get('mode', 'ensemble') not in ('ensemble', 'deterministic'):
        raise ValueError('mode must be ensemble or deterministic')
    if not isinstance(config.get('variables'), dict) or not config['variables']:
        raise ValueError('variables must be a nonempty mapping')
    hours = config.get('lead_hours')
    if hours != 'all' and (not isinstance(hours, list) or not hours or any(type(h) not in (int, float) or not math.isfinite(h) or h < 0 or h * 3600 != round(h * 3600) for h in hours)):
        raise ValueError('lead_hours must be all or explicit nonnegative hours at whole-second precision')
    if hours != 'all' and sorted(set(hours)) != hours:
        raise ValueError('lead_hours must be sorted and unique')
    bbox = config.get('bbox')
    if bbox is None or len(bbox) != 4 or not all(math.isfinite(v) for v in bbox):
        raise ValueError('bbox must contain west,south,east,north')
    west, south, east, north = bbox
    if not (-180 <= west < east <= 180 and -90 <= south < north <= 90):
        raise ValueError('bbox must be ordered in -180..180 / -90..90; split dateline-crossing regions')
    fraction = config.get('minimum_valid_fraction', 0.8)
    if not 0 < fraction <= 1:
        raise ValueError('minimum_valid_fraction must be in (0,1]')
    for name, spec in config['variables'].items():
        if not re.fullmatch(r'[A-Za-z][A-Za-z0-9_]*', name) or not isinstance(spec, dict):
            raise ValueError('each variable needs a safe output name and an object specification')
        if not spec.get('source') and not spec.get('derive'):
            raise ValueError(f'{name}: source variable is required')
    normalize_storage_policy(config.get('storage_encoding'))
    from backend.contour_products import validate_product
    for product in config.get('stored_contours', []):
        validate_product(config['source_id'], product)
    config.setdefault('cycle', 'latest')
    config.setdefault('mode', 'ensemble')
    return config


@timed(LOG, 'Open dynamical.org store metadata')
def open_remote(config):
    try:
        import dynamical_catalog
    except ImportError as exc:
        raise RuntimeError('Create the processor environment with conda env create -f environments/python/model_ingest.yaml') from exc
    kwargs = {'chunks': None}
    if config.get('group'):
        kwargs['group'] = config['group']
    # Coordinate/metadata access only here. Subset before introducing Dask.
    store = config.get('_store')
    if store is None:
        store = dynamical_catalog.get_store(config['dataset_id'])
    ds = xr.open_zarr(store, consolidated=False, **kwargs)
    ds.encoding['_webnmap_store'] = store
    return ds


def resolve_lead_hours(ds, config):
    """Resolve the provider's native steps, including initialization, from metadata."""
    if config.get('lead_hours') != 'all':
        return config
    leads = np.asarray(ds.lead_time.values, dtype='timedelta64[ns]')
    valid = leads[~np.isnat(leads)]
    hours = sorted(set(float(h) for h in valid / np.timedelta64(1, 'h') if h >= 0))
    hours = [int(h) if h.is_integer() else h for h in hours]
    if not hours:
        raise ValueError('provider has no nonnegative forecast hours')
    return {**config, 'lead_hours': hours}


@timed(LOG, 'Select forecast cycle, leads and region')
def select_forecast(ds, config):
    """Select exactly one cycle and bounded region/leads before loading grids."""
    required = ('init_time', 'lead_time')
    if any(key not in ds.coords for key in required):
        raise ValueError(f'forecast must provide coordinates {required}')
    cycles = np.asarray(ds.init_time.values, dtype='datetime64[ns]')
    now = np.datetime64(datetime.now(timezone.utc).replace(tzinfo=None), 'ns')
    if config['cycle'] == 'latest':
        candidates = cycles[(~np.isnat(cycles)) & (cycles <= now)]
        if not len(candidates):
            raise ValueError('no initialized cycles are available')
        cycle = candidates.max()
    else:
        cycle = timestamp(config['cycle'])
    if cycle not in cycles:
        raise ValueError(f'requested cycle is unavailable: {cycle}')
    selected = ds.sel(init_time=cycle, drop=True)
    config = resolve_lead_hours(selected, config)
    hours = lead_timedeltas(config['lead_hours'])
    if not np.isin(hours, selected.lead_time.values).all():
        raise ValueError('requested forecast hours are unavailable; no nearest-step substitution is performed')
    selected = selected.sel(lead_time=hours)
    if 'x' in selected.dims and 'y' in selected.dims:
        selected = select_projected_region(selected, config['bbox'])
    else:
        for coord in ('latitude', 'longitude'):
            if coord not in selected.coords or selected[coord].dims != (coord,):
                raise ValueError('only regular rectilinear latitude/longitude or native Lambert grids are supported')
        lon = ((selected.longitude + 180) % 360) - 180
        selected = selected.assign_coords(longitude=lon).sortby('longitude').sortby('latitude')
        west, south, east, north = config['bbox']
        selected = selected.sel(latitude=slice(south, north), longitude=slice(west, east))
    ydim, xdim = spatial_dims(selected)
    if selected.sizes[ydim] < 2 or selected.sizes[xdim] < 2:
        raise ValueError('bbox must select at least two grid points on each axis')
    selectors = config.get('selectors', {})
    for key in selectors:
        if key in (*required, 'x', 'y', 'latitude', 'longitude', 'ensemble_member'):
            raise ValueError('use cycle, lead_hours, bbox or members for those coordinates')
    if selectors:
        selected = selected.sel(selectors, drop=True)
    is_ensemble = 'ensemble_member' in selected.dims
    if config['mode'] == 'ensemble' and not is_ensemble:
        raise ValueError('ensemble mode requires ensemble_member dimension')
    if config['mode'] == 'deterministic' and is_ensemble:
        raise ValueError('deterministic mode cannot silently collapse an ensemble')
    if config.get('members') is not None:
        selected = selected.sel(ensemble_member=config['members'])
    if is_ensemble:
        count = selected.sizes['ensemble_member']
        if count < config.get('minimum_members', 2):
            raise ValueError(f'only {count} selected ensemble members')
    return selected, cycle


def lead_timedeltas(hours):
    """Convert fractional hours without truncating native sub-hourly steps."""
    return np.rint(np.asarray(hours, dtype=float) * 3_600_000_000_000).astype('timedelta64[ns]')


def spatial_dims(ds):
    return ('y', 'x') if 'y' in ds.dims and 'x' in ds.dims else ('latitude', 'longitude')


def projected_crs(ds):
    from pyproj import CRS
    if 'spatial_ref' not in ds:
        raise ValueError('projected grids require a spatial_ref with a native CRS')
    attrs = ds.spatial_ref.attrs
    crs = CRS.from_wkt(attrs.get('crs_wkt') or attrs['spatial_ref'])
    if attrs.get('grid_mapping_name') != 'lambert_conformal_conic':
        raise ValueError('only Lambert conformal projected grids are supported')
    return crs


def select_projected_region(ds, bbox):
    """Crop to the native grid rectangle enclosing the geographic bbox overlap."""
    from pyproj import Transformer
    crs = projected_crs(ds)
    for axis in ('x', 'y'):
        if ds[axis].dims != (axis,) or ds[axis].attrs.get('units') != 'm':
            raise ValueError('native projected coordinates must be one-dimensional meters')
    ds = ds.sortby('x').sortby('y')
    x, y = np.meshgrid(ds.x.values, ds.y.values)
    lon, lat = Transformer.from_crs(crs, crs.geodetic_crs, always_xy=True).transform(x, y)
    west, south, east, north = bbox
    inside = (lon >= west) & (lon <= east) & (lat >= south) & (lat <= north)
    rows, cols = np.where(inside)
    if not rows.size:
        raise ValueError('bbox does not intersect the native projected grid')
    return ds.isel(y=slice(rows.min(), rows.max()+1), x=slice(cols.min(), cols.max()+1))


def grid_definition(ds):
    """Build the exact regular-grid definition consumed by WebNMAP."""
    if spatial_dims(ds) == ('y', 'x'):
        from pyproj import Transformer
        crs = projected_crs(ds)
        x, y = np.asarray(ds.x), np.asarray(ds.y)
        for axis, values in [('x', x), ('y', y)]:
            delta = np.diff(values)
            if len(values) < 2 or not np.isfinite(values).all() or not (delta > 0).all() or not np.allclose(delta, delta[0]):
                raise ValueError(f'{axis} must be finite, strictly increasing and uniformly spaced')
        transform = Transformer.from_crs(crs, crs.geodetic_crs, always_xy=True)
        ll_lon, ll_lat = transform.transform(float(x[0]), float(y[0]))
        ur_lon, ur_lat = transform.transform(float(x[-1]), float(y[-1]))
        cf = crs.to_cf()
        parallels = np.atleast_1d(cf['standard_parallel']).tolist()
        if len(parallels) == 1:
            parallels *= 2
        return {'grid_type': 'lambert', 'ni': len(x), 'nj': len(y),
                'lon_min': ll_lon, 'lat_min': ll_lat, 'lon_max': ur_lon, 'lat_max': ur_lat,
                'dx': float(x[1]-x[0])/1000, 'dy': float(y[1]-y[0])/1000,
                'proj_params': {'proj': 'lcc', 'lon_0': cf['longitude_of_central_meridian'],
                    'lat_0': cf['latitude_of_projection_origin'], 'lat_1': parallels[0], 'lat_2': parallels[1],
                    'a': crs.ellipsoid.semi_major_metre, 'b': crs.ellipsoid.semi_minor_metre,
                    'x_first': float(x[0]), 'x_last': float(x[-1]),
                    'y_first': float(y[0]), 'y_last': float(y[-1])},
                'spatial_ref': crs.to_wkt(), 'axis_order': 'time,lat,lon',
                'spatial_coordinate_units': 'm', 'x_min': float(x[0]), 'y_min': float(y[0]),
                'x_max': float(x[-1]), 'y_max': float(y[-1])}
    lat, lon = np.asarray(ds.latitude), np.asarray(ds.longitude)
    for name, values in (('latitude', lat), ('longitude', lon)):
        delta = np.diff(values)
        if not np.isfinite(values).all() or not (delta > 0).all() or not np.allclose(delta, delta[0], rtol=1e-5, atol=1e-6):
            raise ValueError(f'{name} must be finite, strictly increasing and uniformly spaced')
    return {'grid_type': 'plate_carree', 'ni': int(len(lon)), 'nj': int(len(lat)),
            'lat_min': float(lat[0]), 'lat_max': float(lat[-1]),
            'lon_min': float(lon[0]), 'lon_max': float(lon[-1]),
            'dx': float(lon[1]-lon[0]), 'dy': float(lat[1]-lat[0]),
            'proj_params': {'proj': 'longlat', 'datum': 'WGS84'},
            'spatial_ref': 'EPSG:4326', 'axis_order': 'time,lat,lon',
            'latitude_order': 'south_to_north', 'longitude_order': 'west_to_east'}


def statistic(da, spec):
    spec = {'type': spec} if isinstance(spec, str) else dict(spec)
    kind = spec['type']
    if kind not in STATISTICS:
        raise ValueError(f'unsupported statistic: {kind}')
    if kind == 'identity':
        if 'ensemble_member' in da.dims:
            raise ValueError('identity requires a deterministic field')
        return da, spec.get('name', 'identity'), spec, da.notnull().astype('int16')
    if 'ensemble_member' not in da.dims:
        raise ValueError(f'{kind} requires ensemble members')
    member = 'ensemble_member'
    coverage = da.count(member)
    if kind == 'category_probability':
        from .forecast_diagnostics import category_probability
        result = category_probability(da, spec['value'])
        spec['output_units'] = 'percent'
    elif kind == 'dominant_category':
        from .forecast_diagnostics import dominant_ptype
        result = dominant_ptype(da)
    elif kind in ('mean', 'spread', 'min', 'max'):
        function = {'mean': ens.mean_field, 'spread': ens.spread_field,
                    'min': ens.min_field, 'max': ens.max_field}[kind]
        result = function(da, member_dim=member)
    elif kind == 'percentile':
        q = float(spec['q'])
        if not 0 <= q <= 1:
            raise ValueError('percentile q must be in [0,1]')
        result = ens._ordered_quantile(da.chunk({member: -1}), q, member)
    elif kind == 'member':
        result = da.sel({member: spec['value']}, drop=True)
    elif kind == 'pmm':
        result = ens.probability_matched_mean(da, member_dim=member, y_dim=spatial_dims(da)[0], x_dim=spatial_dims(da)[1])
    elif kind == 'probability_in_range':
        if spec['lower'] >= spec['upper']:
            raise ValueError('range lower must be less than upper')
        result = ens.probability_in_range(da, spec['lower'], spec['upper'], member_dim=member,
                                        include_lower=spec.get('include_lower', True), include_upper=spec.get('include_upper', False))
    elif kind == 'probability_exceedance':
        result = ens.probability_exceedance(da, spec['threshold'], member_dim=member, strict=spec.get('strict', True))
    else:
        # Window and radii are explicit grid cells / lead steps, not km/hours.
        window = int(spec.get('time_window_steps', 1))
        if window < 1:
            raise ValueError('time_window_steps must be positive')
        if window > 1:
            lead_deltas = np.diff(da.lead_time.values)
            if not len(lead_deltas) or not (lead_deltas == lead_deltas[0]).all():
                raise ValueError('time-window statistics require uniformly spaced lead_hours')
            da = ens.rolling_window_max(da, window, time_dim='lead_time')
        effective = ens.neighborhood_max(da, spec['radius_x'], spec['radius_y'],
                                         x_dim=spatial_dims(da)[1], y_dim=spatial_dims(da)[0])
        coverage = effective.count(member)
        result = ens.probability_exceedance(effective, spec['threshold'], member_dim=member,
                                            strict=spec.get('strict', True))
    if kind.startswith('probability') or kind == 'neighborhood_probability':
        result = result * 100
        spec['output_units'] = 'percent'
    suffix = spec.get('name', kind)
    if kind in ('percentile', 'member', 'probability_exceedance', 'probability_in_range', 'neighborhood_probability', 'category_probability', 'dominant_category') and 'name' not in spec:
        raise ValueError(f'{kind} requires an explicit unique name')
    return result, suffix, spec, coverage


@timed(LOG, 'Build lazy forecast products (field grids not loaded yet)')
def process_dataset(selected, cycle, config):
    config = resolve_lead_hours(selected, config)
    grid = grid_definition(selected)
    ydim, xdim = spatial_dims(selected)
    rename = {'lead_time': 'time', ydim: 'lat', xdim: 'lon'}
    variables = {}
    descriptions = {}
    members = selected.sizes.get('ensemble_member', 0)
    for name, request in config['variables'].items():
        LOG.debug('Plan field %s from %s', name, request.get('source'))
        da = selected[request['source']].reset_coords(drop=True)
        allowed = {'lead_time', ydim, xdim} | ({'ensemble_member'} if members else set())
        if set(da.dims) != allowed:
            raise ValueError(f'{name}: unresolved or missing dimensions {da.dims}; use selectors/group')
        if request.get('input_units') is not None and da.attrs.get('units') != request['input_units']:
            raise ValueError(f'{name}: expected {request["input_units"]}, got {da.attrs.get("units")}')
        units = request.get('units', da.attrs.get('units', '1'))
        # Establish Dask laziness before arithmetic/where, which would
        # otherwise eagerly fetch a chunks=None remote backend array.
        da = da.chunk({'lead_time': 1, ydim: -1, xdim: -1,
                       **({'ensemble_member': -1} if members else {})})
        da = da.where(np.isfinite(da))
        da = da * request.get('scale', 1) + request.get('offset', 0)
        count = da.count('ensemble_member') if members else da.notnull().astype('int16')
        required = math.ceil(members * config.get('minimum_valid_fraction', 0.8)) if members else 1
        statistics = request.get('statistics', ['mean'] if members else ['identity'])
        if not statistics:
            raise ValueError(f'{name}: statistics may not be empty')
        for stat in statistics:
            result, suffix, stat, effective_count = statistic(da, stat)
            # Time windows intentionally have empty leading output frames.
            if stat['type'] != 'member':
                result = result.where(effective_count >= required)
            output_name = name if suffix == 'identity' else f'{name}_{suffix}'
            if not re.fullmatch(r'[A-Za-z][A-Za-z0-9_]*', output_name) or output_name in variables:
                raise ValueError(f'duplicate/invalid output name: {output_name}')
            result = result.rename(rename).transpose('time', 'lat', 'lon')
            result = result.assign_coords(time=config['lead_hours']).astype('float32')
            result.attrs = {'source_definition': request.get('source_definition', {'source': request['source']}),
                            'label': request.get('label', name), 'style': request.get('style', ''),
                            'units': stat.get('output_units', units), 'source_variable': request['source'],
                            'statistic': stat['type'], 'statistic_parameters': json.dumps(stat, sort_keys=True)}
            result.encoding = {}
            variables[output_name] = result
            descriptions[output_name] = {'units': result.attrs['units'], 'statistic': stat,
                                         'label': request.get('label', name), 'style': request.get('style', ''),
                                         'source_definition': result.attrs['source_definition']}
        coverage = count.rename(rename).transpose('time', 'lat', 'lon')
        coverage = coverage.assign_coords(time=config['lead_hours']).astype('float32')
        coverage.attrs = {'units': '1', 'long_name': 'Number of finite input ensemble members' if members else 'Finite input data mask'}
        coverage.encoding = {}
        variables[f'{name}_member_count'] = coverage
    if config.get('stored_contours'):
        from backend.ingest_pipelines.forecasts.model_contours import archive_inputs
        variables.update(archive_inputs(selected, config, rename, config['lead_hours']))
    out = xr.Dataset(variables)
    out.time.attrs = {'units': 'hours since ' + np.datetime_as_string(cycle, unit='s').replace('T', ' '), 'long_name': 'Forecast lead time'}
    out.lat.attrs = {'units': 'degrees_north', 'standard_name': 'latitude'}
    out.lon.attrs = {'units': 'degrees_east', 'standard_name': 'longitude'}
    if grid['grid_type'] == 'lambert':
        out.lat.attrs = {'units': 'm', 'standard_name': 'projection_y_coordinate'}
        out.lon.attrs = {'units': 'm', 'standard_name': 'projection_x_coordinate'}
    run = np.datetime_as_string(cycle, unit='h').replace('-', '').replace('T', '').replace(':', '')
    out.attrs = {**grid, 'init_time': run, 'cycle': run, 'dataset_id': config['dataset_id'],
                 'source_id': config['source_id'], 'mode': config['mode'],
                 'selected_member_count': members, 'minimum_valid_fraction': config.get('minimum_valid_fraction', 0.8),
                 'grid_definition': grid, 'products': descriptions,
                 'attribution': 'Forecast data from NOAA/ECMWF, processed by dynamical.org; local diagnostics by WebNMAP',
                 'processor_version': 2, 'product_suite': config.get('product_suite', 'custom'),
                 'input_variables': list(config['variables'])}
    for variable in out.variables.values():
        variable.encoding = {}
    return out


def fingerprint(config):
    # Contours are an independently retryable derivative. Existing immutable
    # grid runs remain reusable when contour publication is enabled later.
    config = {k: v for k, v in config.items() if k != 'stored_contours'}
    if config.get('display_encoding') == 'legacy':
        config = {k: v for k, v in config.items() if k != 'display_encoding'}
    if config.get('storage_encoding') is not None:
        config = {**config, 'storage_encoding': normalize_storage_policy(config['storage_encoding'])}
    return hashlib.sha256(json.dumps(config, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


@timed(LOG, 'Publish forecast store', pending=(IncompleteCycleError,))
def _publish_grid(ds, config, root, *, incremental=False, _validated_manifests=None):
    """Publish a complete cycle by one atomic directory rename; never overwrite."""
    import zarr
    automatic = 'storage_encoding' not in config and config.get('display_encoding') != 'legacy'
    if automatic:
        profile = config.get('display_encoding', DEFAULT_MODEL_ENCODING)
        if profile not in ('float16', DEFAULT_MODEL_ENCODING):
            raise ValueError(f'{profile}: an explicit storage_encoding policy is required')
        policy_factory = default_display_policy if profile == 'float16' else default_model_storage_policy
        policy = policy_factory({name: dict(value.attrs) for name, value in ds.data_vars.items()
                                 if not value.attrs.get('contour_input')}, source_id=config.get('source_id', ''))
        if policy:
            config = {**config, 'storage_encoding': policy, 'display_encoding': profile}
    if config.get('lead_hours') == 'all':
        config = {**config, 'lead_hours': [float(h) if h % 1 else int(h) for h in ds.time.values]}
    directory = Path(root) / config['source_id'].lower()
    directory.mkdir(parents=True, exist_ok=True)
    cycle = ds.attrs['cycle']
    if incremental:
        if ds.sizes['time'] != 1:
            raise ValueError('incremental publication requires exactly one lead')
        lead = float(ds.time.values[0])
        final = directory / f'{cycle}_f{round(lead * 3600)}.zarr'
    else:
        final = directory / f'{cycle}.zarr'
    telemetry.enable('output_bytes')
    digest = fingerprint(config)
    LOG.info('Forecast output: %s; fields=%d leads=%s encoding=%s', final, len(ds.data_vars),
             ds.time.values.tolist(), config.get('display_encoding', 'legacy'))
    with (directory / '.process.lock').open('a') as lock:
        with Stage(LOG, 'Wait for forecast output lock'):
            fcntl.flock(lock, fcntl.LOCK_EX)
        if incremental and (directory / f'{cycle}.zarr').exists():
            raise ValueError('complete cycle already exists; incremental publication cannot replace it')
        if not incremental and any(directory.glob(f'{cycle}_f*.zarr')):
            raise ValueError('incremental cycle already exists; full publication cannot replace it')
        if incremental:
            validated = _validated_manifests if _validated_manifests is not None else {}
            for other in directory.glob(f'{cycle}_f*.zarr'):
                if validated.get(other) == digest:
                    continue
                other_manifest = json.loads((other / 'webnmap.json').read_text())
                if other_manifest.get('config_sha256') != digest:
                    strip = lambda recipe: {k: v for k, v in recipe.items() if k not in ('storage_encoding', 'display_encoding')}
                    if not (automatic and strip(other_manifest.get('config', {})) == strip(config)):
                        raise ValueError('cycle already exists with another configuration; use a separate source_id/output root')
                validated[other] = digest
        if final.exists():
            manifest = json.loads((final / 'webnmap.json').read_text())
            if manifest.get('config_sha256') != digest:
                strip = lambda recipe: {k: v for k, v in recipe.items() if k not in ('storage_encoding', 'display_encoding')}
                if automatic and strip(manifest.get('config', {})) == strip(config):
                    LOG.info('Keeping existing immutable cycle %s; storage profile %s applies to new cycles', final, config.get('display_encoding'))
                    return final
                raise ValueError('cycle already exists with another configuration; use a separate source_id/output root')
            LOG.info('Already published: %s', final)
            return final
        if incremental:
            for name in ds.attrs.get('input_variables', config['variables']):
                if lead == 0 and config['variables'][name].get('allow_missing_initialization'):
                    continue
                minimum = math.ceil(ds.attrs['selected_member_count'] * config.get('minimum_valid_fraction', 0.8)) if ds.attrs['selected_member_count'] else 1
                count_name = f'{name}_member_count'
                request = config['variables'][name]
                definitions = [request, request.get('source_definition', {'source': request.get('source')})]
                preload = [output for output, description in ds.attrs.get('products', {}).items()
                           if output == name or description.get('source_definition') in definitions]
                # Load the first input's outputs and coverage in one graph. The
                # write reuses these arrays instead of reading the provider twice.
                with dask_stage(LOG, f'Load and check provider coverage: {name}'):
                    loaded = ds[list(dict.fromkeys([count_name, *preload]))].compute()
                    usable = bool((loaded[count_name].values >= minimum).any())
                if not usable:
                    counts = loaded[count_name].values
                    observed = int(np.nanmax(counts)) if np.isfinite(counts).any() else 0
                    raise IncompleteCycleError(f'{name}: entire lead frame lacks sufficient members '
                                               f'(maximum valid members={observed}, required={minimum})')
                ds = ds.assign({output: loaded[output] for output in loaded.data_vars})
                break
        stage = Path(tempfile.mkdtemp(prefix='.processing-', dir=directory))
        try:
            estimated = sum(da.size * 4 for da in ds.data_vars.values())
            if estimated > config.get('max_output_gib', 2) * 1024**3:
                raise ValueError(f'output estimate {estimated/1024**3:.2f} GiB exceeds max_output_gib')
            ds = ds.chunk({'time': 1, 'lat': -1, 'lon': -1})
            compression_key = 'compressors' if int(zarr.__version__.split('.')[0]) >= 3 else 'compressor'
            ds, encoding, storage_policy = prepare_storage(ds, config, compression_key)
            if storage_policy:
                ds.attrs['storage_encoding'] = storage_policy
            if config.get('display_encoding'):
                ds.attrs['display_encoding'] = config['display_encoding']
            # Explicit v2 is required by the browser's raw-chunk transport.
            # Own the write pool so in-flight tasks finish before staging cleanup
            # if a range/unit guard fails. Dask's shared pool can outlive compute().
            import dask
            from concurrent.futures import ThreadPoolExecutor
            from numcodecs import blosc
            blosc.set_nthreads(int(os.environ.get('WEBNMAP_NATIVE_THREADS', '1')))
            with ThreadPoolExecutor(max_workers=dask.config.get('num_workers', None) or 2) as pool:
                with dask.config.set(scheduler='threads', pool=pool):
                    with Stage(LOG, f'Prepare Zarr arrays and metadata for {len(ds.data_vars)} fields'):
                        write = ds.to_zarr(stage, mode='w', consolidated=True, zarr_format=2,
                                           encoding=encoding, compute=False)
                    with dask_stage(LOG, f'Read, compute, compress and write {len(ds.data_vars)} fields'):
                        wall_started, cpu_started = time.monotonic(), time.process_time()
                        dask.compute(write)
                        wall, cpu = time.monotonic() - wall_started, time.process_time() - cpu_started
                        LOG.info('Forecast write utilization: wall=%.1fs process_cpu=%.1fs average_cpu_cores=%.2f workers=%d',
                                 wall, cpu, cpu / max(wall, 1e-9), dask.config.get('num_workers', None) or 2)
            unavailable_leads = {}
            LOG.info('Validate stored forecast coverage: %s', final.name)
            with xr.open_zarr(stage, consolidated=True, chunks=None, decode_timedelta=False) as stored:
                for name in ds.attrs.get('input_variables', config['variables']):
                    count = stored[f'{name}_member_count'].values
                    minimum = math.ceil(ds.attrs['selected_member_count'] * config.get('minimum_valid_fraction', 0.8)) if ds.attrs['selected_member_count'] else 1
                    usable = (count >= minimum).any(axis=(-2, -1))
                    # Some fields have no provider value at initialization.
                    # Retain their NaNs and F000 for other products; never invent data.
                    missing = np.asarray(ds.time.values)[~usable].tolist()
                    if missing == [0] and config['variables'][name].get('allow_missing_initialization') and (incremental or usable.any()):
                        unavailable_leads[name] = missing
                        if incremental:
                            for output, description in ds.attrs['products'].items():
                                definition = description.get('source_definition')
                                request = config['variables'][name]
                                if definition == request or definition == {'source': request.get('source')}:
                                    unavailable_leads[output] = missing
                        LOG.warning('%s: provider has no initialization values', name)
                        continue
                    if not usable.all():
                        raise IncompleteCycleError(f'{name}: an entire lead frame lacks sufficient members; maximum valid members by lead '
                                                   f'{count.max(axis=(-2, -1)).tolist()}, required {minimum}; cycle or field may be unavailable')
            manifest = {'config_sha256': digest, 'config': config,
                        'grid': ds.attrs['grid_definition'], 'products': ds.attrs['products'],
                        'cycle': cycle, 'lead_hours': ds.time.values.tolist(),
                        'unavailable_products': ds.attrs.get('unavailable_products', {}),
                        'unavailable_lead_hours': unavailable_leads}
            if incremental:
                manifest['expected_lead_hours'] = config['lead_hours']
            if storage_policy:
                manifest['storage_encoding'] = storage_policy
            (stage / 'webnmap.json').write_text(json.dumps(manifest, indent=2) + '\n')
            os.rename(stage, final)
            telemetry.published(final, publication={'source': config['source_id'], 'cycle': cycle,
                'new_leads': manifest['lead_hours'], 'expected_leads': manifest.get('expected_lead_hours', manifest['lead_hours']),
                'config_sha256': digest, 'encoding': config.get('display_encoding', 'legacy'),
                'grid_shape': [ds.sizes['lat'], ds.sizes['lon']], 'field_count': len(ds.data_vars)})
            if incremental:
                validated[final] = digest
            LOG.info('Published forecast store: %s', final)
        finally:
            if stage.exists():
                shutil.rmtree(stage)
        return final


def publish(ds, config, root, **kwargs):
    path = _publish_grid(ds, config, root, **kwargs)
    if config.get('stored_contours'):
        from backend.ingest_pipelines.forecasts.model_contours import publish_store
        publish_store(path, config)
    return path


@timed(LOG, 'Publish forecast hours', pending=(IncompleteCycleError,))
def publish_incremental(ds, config, root):
    """Atomically publish each locally complete lead without replacing earlier leads."""
    estimated = sum(da.size * 4 for da in ds.data_vars.values())
    if estimated > config.get('max_output_gib', 2) * 1024**3:
        raise ValueError(f'output estimate {estimated/1024**3:.2f} GiB exceeds max_output_gib')
    directory = Path(root) / config['source_id'].lower()
    cycle = ds.attrs['cycle']
    full = directory / f'{cycle}.zarr'
    if full.exists():
        return publish(ds, config, root)
    expected = [float(h) if h % 1 else int(h) for h in ds.time.values]
    config = {**config, 'lead_hours': expected}
    published = None
    available, pending, reused, new = 0, 0, 0, 0
    pending_reasons = []
    validated = {}
    existing = {lead for lead in expected if (directory / f'{cycle}_f{round(lead * 3600)}.zarr').exists()}
    with Stage(LOG, f'{cycle} forecast hours', total=len(expected), work_total=len(expected) - len(existing)) as progress:
        for index, lead in enumerate(expected):
            started = time.monotonic()
            LOG.info('%s F%g [%d/%d]: checking/publishing', cycle, lead, index + 1, len(expected))
            progress.update(index, detail=f'current=F{lead:g} reused={reused} new={new} pending={pending}')
            try:
                published = publish(ds.isel(time=slice(index, index + 1)), config, root, incremental=True,
                                    _validated_manifests=validated)
                available += 1
                if lead in existing:
                    reused += 1
                else:
                    new += 1
            except IncompleteCycleError as exc:
                pending += 1
                if str(exc) not in pending_reasons:
                    pending_reasons.append(str(exc))
                LOG.info('%s F%g is not locally complete: %s', cycle, lead, exc)
            if lead not in existing:
                progress.record_work(time.monotonic() - started)
            progress.update(detail=f'F{lead:g} available={available} reused={reused} new={new} pending={pending}', force=True)
    if published is None:
        why = '; '.join(pending_reasons[:3]) or 'provider coverage is incomplete'
        raise IncompleteCycleError(f'{cycle}: no forecast hours are complete enough to publish '
                                   f'({pending}/{len(expected)} pending): {why}')
    return published


@timed(LOG, 'Dynamical.org ingestion', pending=(IncompleteCycleError,))
@telemetry.work
def run(config, root, dry_run=False, *, incremental=False, target_cycle=None):
    LOG.info('Source=%s dataset=%s cycle=%s output=%s dry_run=%s incremental=%s',
             config['source_id'], config['dataset_id'], target_cycle or config['cycle'], root, dry_run, incremental)
    with contextlib.closing(open_remote(config)) as remote:
        config = resolve_lead_hours(remote, config)
        attempts = [target_cycle or config['cycle']]
        if target_cycle is None and config['cycle'] == 'latest':
            cycles = np.asarray(remote.init_time.values, dtype='datetime64[ns]')
            now = np.datetime64(datetime.now(timezone.utc).replace(tzinfo=None), 'ns')
            available = np.sort(cycles[(~np.isnat(cycles)) & (cycles <= now)])[::-1]
            attempts = [np.datetime_as_string(c, unit='s') + 'Z'
                        for c in available[:config.get('cycle_attempts', 4)]]
        if not attempts:
            raise ValueError('no initialized cycles are available')
        last_error = None
        for attempt in attempts:
            selected, cycle = select_forecast(remote, {**config, 'cycle': attempt})
            if config.get('resolve_inputs'):
                from .forecast_diagnostics import ForecastResolver
                with contextlib.closing(ForecastResolver(remote, config, cycle, open_remote, select_forecast)) as resolver:
                    with Stage(LOG, 'Resolve source fields and derived diagnostics (lazy plan)'):
                        resolved, effective_config, unavailable = resolver.prepare(selected)
                    output = process_dataset(resolved, cycle, effective_config)
                    output.attrs['unavailable_products'] = unavailable
                    LOG.info('Plan ready: cycle=%s grid=%dx%d fields=%d leads=%d unavailable_products=%d estimated_float32=%.1f MiB',
                             output.attrs['cycle'], output.sizes['lon'], output.sizes['lat'], len(output.data_vars),
                             output.sizes['time'], len(unavailable), sum(v.size * 4 for v in output.data_vars.values()) / 1024**2)
                    if dry_run:
                        print(json.dumps({'cycle': output.attrs['cycle'], 'fields': list(output.attrs['products']),
                                          'unavailable_products': unavailable, 'grid': output.attrs['grid_definition']}, indent=2))
                        return None
                    try:
                        return publish_incremental(output, config, root) if incremental else publish(output, config, root)
                    except IncompleteCycleError as exc:
                        last_error = exc
                        LOG.warning('%s: %s', attempt, exc)
                        continue
            output = process_dataset(selected, cycle, config)
            print(json.dumps({'cycle': output.attrs['cycle'], 'shape': dict(output.sizes),
                              'fields': list(output.data_vars), 'grid': output.attrs['grid_definition'],
                              'estimated_output_bytes': sum(v.size * 4 for v in output.data_vars.values())}, indent=2))
            if dry_run:
                return None
            try:
                return publish_incremental(output, config, root) if incremental else publish(output, config, root)
            except IncompleteCycleError as exc:
                last_error = exc
                LOG.warning('%s: %s', attempt, exc)
        raise last_error


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', required=True, type=Path)
    parser.add_argument('--output-root', type=Path, default=Path('/data/store/grid/dynamical'))
    parser.add_argument('--cycle', help='Override config cycle: ISO UTC or latest')
    parser.add_argument('--dry-run', action='store_true', help='Inspect metadata and planned output; no field computation or local writes')
    parser.add_argument('--incremental', action='store_true', help='Publish immutable forecast hours as inputs become available')
    parser.add_argument('--workers', type=int, default=int(os.environ.get('WEBNMAP_DYNAMICAL_WORKERS', '2')),
                        help='Dask worker threads (allocated by the shared CLI, otherwise WEBNMAP_DYNAMICAL_WORKERS or 2)')
    parser.add_argument('--read-cache-mib', type=int, default=int(os.environ.get('WEBNMAP_DYNAMICAL_READ_CACHE_MIB', '512')),
                        help='Decoded regional input cache per cycle; 0 disables (default: 512 MiB)')
    add_progress_arguments(parser)
    args = parser.parse_args()
    if args.workers < 1:
        parser.error('--workers must be at least one')
    if args.read_cache_mib < 0:
        parser.error('--read-cache-mib must be nonnegative')
    os.environ['WEBNMAP_DYNAMICAL_READ_CACHE_MIB'] = str(args.read_cache_mib)
    configure_logging(args)
    config = load_config(args.config)
    if args.cycle:
        config['cycle'] = args.cycle
    import dask
    with dask.config.set(scheduler='threads', num_workers=args.workers):
        path = run(config, args.output_root, args.dry_run, incremental=args.incremental and not args.dry_run)
    if path:
        print(path)


if __name__ == '__main__':
    main()
