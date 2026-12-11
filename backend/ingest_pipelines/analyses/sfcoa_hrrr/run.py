"""Publish hourly SPC SFCOA-HRRR NetCDF analyses as immutable WebNMAP Zarr v2 frames."""
from __future__ import annotations

from backend.ingest_pipelines.common import telemetry
import argparse
from datetime import datetime, timedelta, timezone
import fcntl
import hashlib
import json
import logging
import time
import os
from pathlib import Path
import re
import shutil
import tempfile

import numpy as np
from netCDF4 import Dataset, num2date
from numcodecs import Blosc
from pyproj import CRS, Transformer
import requests
import zarr

from backend.weather_definitions.sfcoa_hrrr import FIELDS, INPUT_PATTERN, ISOBARIC_LEVELS_PA
from backend.ingest_pipelines.display_encoding import DEFAULT_ENCODING, ENCODINGS, display_policy, default_display_policy
from backend.ingest_pipelines.forecasts.dynamical.storage_encoding import normalize_storage_policy, check_storage_values

from backend.ingest_pipelines.common.progress import Stage, timed, add_progress_arguments, configure_logging

LOG = logging.getLogger('sfcoa_hrrr')
BASE_URL = 'https://nomads.ncep.noaa.gov/pub/data/nccf/com/spc_post/prod'
SCHEMA_VERSION = 6


def grid_metadata(dataset):
    projection = dataset.variables['Lambert_Conformal']
    cf = {key: projection.getncattr(key) for key in projection.ncattrs()}
    if cf.get('grid_mapping_name') != 'lambert_conformal_conic':
        raise ValueError('SFCOA-HRRR requires a Lambert conformal grid')
    crs = CRS.from_cf(cf)
    axes = []
    coordinate_residual = {}
    for name in ('x', 'y'):
        variable = dataset.variables[name]
        values = np.asarray(variable[:], dtype='float64')
        if variable.dimensions != (name,) or variable.units != 'm':
            raise ValueError(f'{name} must be a one-dimensional coordinate in meters')
        if (values.size < 2 or not np.isfinite(values).all()
                or not (np.diff(values) > 0).all()
                or not np.allclose(values, np.linspace(values[0], values[-1], len(values)), rtol=0, atol=abs(values[-1]-values[0])/(len(values)-1)*.01)):
            raise ValueError(f'{name} must be finite, increasing and uniformly spaced')
        coordinate_residual[name] = float(np.max(np.abs(values-np.linspace(values[0], values[-1], len(values)))))
        axes.append(values)
    x, y = axes
    transform = Transformer.from_crs(crs, crs.geodetic_crs, always_xy=True)
    west, south = transform.transform(x[0], y[0])
    east, north = transform.transform(x[-1], y[-1])
    parallels = np.atleast_1d(cf['standard_parallel']).tolist()
    return {'grid_type': 'lambert', 'ni': len(x), 'nj': len(y),
            'lon_min': west, 'lat_min': south, 'lon_max': east, 'lat_max': north,
            'dx': float((x[-1]-x[0])/(len(x)-1)/1000),
            'dy': float((y[-1]-y[0])/(len(y)-1)/1000),
            'proj_params': {'proj': 'lcc', 'lat_0': float(cf['latitude_of_projection_origin']),
                'lon_0': float(cf['longitude_of_central_meridian']),
                'lat_1': float(parallels[0]), 'lat_2': float(parallels[-1]),
                'a': crs.ellipsoid.semi_major_metre, 'b': crs.ellipsoid.semi_minor_metre,
                'x_first': float(x[0]), 'x_last': float(x[-1]),
                'y_first': float(y[0]), 'y_last': float(y[-1])},
            'spatial_ref': crs.to_wkt(), 'axis_order': 'y,x',
            'coordinate_max_residual_m': coordinate_residual}


def inspect(dataset, path):
    match = re.fullmatch(INPUT_PATTERN, path.name)
    if not match:
        raise ValueError(f'Not an SFCOA-HRRR input: {path.name}')
    time = dataset.variables['valid_time']
    if time.shape != (1,):
        raise ValueError('Expected exactly one analysis valid time')
    value = num2date(time[0], time.units, calendar=getattr(time, 'calendar', 'standard'))
    valid = datetime(value.year, value.month, value.day, value.hour, value.minute, value.second, tzinfo=timezone.utc)
    if valid.minute or valid.second or valid.hour != int(match['hour']):
        raise ValueError('Analysis valid time does not match the filename hour')
    grid = grid_metadata(dataset)
    pressure = dataset.variables['isobaric']
    levels = np.ma.asarray(pressure[:]).filled(np.nan)
    if (pressure.dimensions != ('isobaric',) or pressure.units != 'Pa'
            or not np.isfinite(levels).all() or len(set(levels.tolist())) != len(levels)
            or not set(ISOBARIC_LEVELS_PA).issubset(levels.tolist())):
        raise ValueError('isobaric must contain unique finite native pressure levels in Pa')
    for name, spec in FIELDS.items():
        field = dataset.variables[spec.get('source', name)]
        if 'pressure_pa' in spec:
            if field.dimensions != ('valid_time', 'isobaric', 'y', 'x') or field.shape != (1, len(levels), grid['nj'], grid['ni']):
                raise ValueError(f'{name}: expected one (isobaric,y,x) analysis field')
        elif field.dimensions != ('valid_time', 'y', 'x') or field.shape != (1, grid['nj'], grid['ni']):
            raise ValueError(f'{name}: expected one (y,x) analysis field')
        if field.units != spec['units']:
            raise ValueError(f'{name}: expected {spec["units"]}, got {field.units}')
        if getattr(field, 'grid_mapping', '') != 'Lambert_Conformal':
            raise ValueError(f'{name}: unexpected grid mapping')
    return valid, match['revision'], grid


@timed(LOG, 'SFCOA-HRRR analysis ingestion')
@telemetry.work
def ingest(path, output_root, *, expected_time=None, dry_run=False, encoding=DEFAULT_ENCODING):
    telemetry.enable('input_bytes', 'output_bytes')
    telemetry.input_file(path)
    path, output_root = Path(path), Path(output_root)
    LOG.info('Input=%s size=%.1f MiB output=%s encoding=%s dry_run=%s',
             path, path.stat().st_size / 1024**2, output_root, encoding, dry_run)
    policy = normalize_storage_policy(default_display_policy(FIELDS, source_id='SPC_SFCOA_HRRR') if encoding == DEFAULT_ENCODING else display_policy('sfcoa', encoding))
    with Dataset(path) as dataset:
        with Stage(LOG, 'Inspect SFCOA metadata and grid'):
            valid, revision, grid = inspect(dataset, path)
        LOG.info('Analysis valid=%s revision=%s grid=%dx%d fields=%d',
                 valid.isoformat(), revision, grid['ni'], grid['nj'], len(FIELDS))
        if expected_time is not None and valid != expected_time:
            raise ValueError('Downloaded analysis valid time does not match the requested date')
        if dry_run:
            return {'valid_time': valid.isoformat(), 'revision': revision, 'grid': grid, 'fields': list(FIELDS)}
        digest = hashlib.sha256()
        with path.open('rb') as stream:
            for block in iter(lambda: stream.read(1024*1024), b''):
                digest.update(block)
        source_hash = digest.hexdigest()
        recipe_spec = {'version': SCHEMA_VERSION, 'fields': FIELDS}
        if policy:
            recipe_spec.update(display_encoding=encoding, storage_encoding=policy)
        recipe = json.dumps(recipe_spec, sort_keys=True)
        revision_hash = hashlib.sha256((source_hash+recipe).encode()).hexdigest()[:16]
        key = f'{valid:%Y%m%d_%H%M}_{revision}_{revision_hash}'
        output_root.mkdir(parents=True, exist_ok=True)
        final = output_root / f'sfcoa_hrrr_{key}.zarr'
        with (output_root / '.ingest.lock').open('a') as lock:
            with Stage(LOG, 'Wait for SFCOA output lock'):
                fcntl.flock(lock, fcntl.LOCK_EX)
            if (final / '.zmetadata').exists():
                LOG.info('SKIP already published: %s', final)
                return final
            stage = Path(tempfile.mkdtemp(prefix='.sfcoa-', dir=output_root))
            try:
                option = 'zarr_format' if int(zarr.__version__.split('.')[0]) >= 3 else 'zarr_version'
                store = zarr.open_group(str(stage), mode='w', **{option: 2})
                store.attrs.update({**grid, 'source_id': 'SPC_SFCOA_HRRR',
                    'valid_time': valid.strftime('%Y-%m-%dT%H:%M:%SZ'), 'analysis_revision': revision,
                    'source_file': path.name, 'source_sha256': source_hash, 'frame_key': key,
                    'schema_version': SCHEMA_VERSION, 'attribution': 'NOAA/NWS Storm Prediction Center',
                    'published_at': datetime.now(timezone.utc).isoformat()})
                if policy:
                    store.attrs.update({'display_encoding': encoding, 'storage_encoding': policy})
                for axis in ('x', 'y'):
                    values = np.asarray(dataset.variables[axis][:], dtype='float64')
                    array = store.create_dataset(axis, shape=values.shape, dtype='<f8', chunks=values.shape)
                    array[:] = values
                    array.attrs.update({'_ARRAY_DIMENSIONS': [axis], 'units': 'm',
                        'standard_name': f'projection_{axis}_coordinate'})
                levels = np.asarray(dataset.variables['isobaric'][:])
                pressure = store.create_dataset('isobaric', shape=levels.shape, dtype='<f8', chunks=levels.shape)
                pressure[:] = levels
                pressure.attrs.update({'_ARRAY_DIMENSIONS': ['isobaric'], 'units': 'Pa', 'standard_name': 'air_pressure'})
                finite_fields = 0
                field_started = time.monotonic()
                LOG.info('Read, validate, encode and write %d fields', len(FIELDS))
                with Stage(LOG, 'SFCOA fields', total=len(FIELDS)) as field_progress:
                    for field_index, (name, spec) in enumerate(FIELDS.items(), 1):
                        field_step_started = time.monotonic()
                        field_progress.update(field_index - 1, detail=f'reading field={name}')
                        LOG.debug('START field %s', name)
                        field = dataset.variables[spec.get('source', name)]
                        if 'pressure_pa' in spec:
                            level_index = np.flatnonzero(levels == spec['pressure_pa'])[0]
                            native = field[0, level_index]
                        else:
                            native = field[0]
                        data = np.ma.asarray(native, dtype='float32').filled(np.nan)
                        if np.isinf(data).any():
                            raise ValueError(f'{name}: infinite values')
                        finite_fields += int(np.isfinite(data).any())
                        storage = policy['fields'].get(name) if policy else None
                        compression = storage.get('compressor', policy['compressor']) if storage else {'clevel': 3, 'shuffle': 'bit'}
                        packing_attrs = {}
                        dtype = '<f4'
                        fill_value = np.nan
                        if storage:
                            if storage['units'] != spec['units']:
                                raise ValueError(f'{name}: storage policy units do not match source units')
                            check_storage_values(data, spec=storage, field_name=name)
                            dtype = storage['dtype']
                            if 'scale_factor' in storage:
                                packing_attrs = {'scale_factor': storage['scale_factor'], 'add_offset': storage['add_offset']}
                                # Scale with double precision before the single half rounding.
                                data = (data.astype('float64') - storage['add_offset']) / storage['scale_factor']
                                fill_value = -65504.0
                                data = np.where(np.isnan(data), fill_value, data)
                        array = store.create_dataset(name, shape=data.shape, dtype=dtype,
                            chunks=data.shape,
                            compressor=Blosc(cname='zstd', clevel=compression['clevel'],
                                shuffle=Blosc.SHUFFLE if compression['shuffle'] == 'byte' else Blosc.BITSHUFFLE), fill_value=fill_value)
                        array[:] = data
                        array.attrs.update({'_ARRAY_DIMENSIONS': ['y', 'x'],
                            'units': spec['units'], 'long_name': spec['label'], **packing_attrs})
                        # Preserve native CF metadata without assigning a reference
                        # frame to derived components whose standard_name is blank.
                        for attr in ('standard_name', 'grid_mapping'):
                            value = getattr(field, attr, '')
                            if value:
                                array.attrs[attr] = value
                        if 'pressure_pa' in spec:
                            array.attrs.update({'source_variable': spec['source'], 'pressure_pa': spec['pressure_pa']})
                        field_progress.update(detail=f'field={name}')
                        LOG.debug('DONE field %s elapsed=%.3fs', name, time.monotonic() - field_step_started)
                if not finite_fields:
                    raise ValueError('Analysis contains no finite diagnostic data')
                LOG.info('Fields ready: %d/%d finite=%d elapsed=%.1fs', len(FIELDS), len(FIELDS), finite_fields,
                         time.monotonic() - field_started)
                with Stage(LOG, 'Consolidate metadata and publish SFCOA analysis'):
                    zarr.consolidate_metadata(str(stage))
                    os.rename(stage, final)
                    telemetry.published(final)
                LOG.info('Published SFCOA analysis: %s', final)
            finally:
                if stage.exists():
                    shutil.rmtree(stage)
        return final


def _current_frame_exists(output_root, valid, revision, encoding=DEFAULT_ENCODING):
    for path in output_root.glob(f'sfcoa_hrrr_{valid:%Y%m%d_%H%M}_{revision}_*.zarr'):
        try:
            attrs = json.loads((path / '.zattrs').read_text())
            if (path / '.zmetadata').is_file() and attrs.get('schema_version', 0) >= SCHEMA_VERSION and attrs.get('display_encoding', 'legacy') == encoding:
                return True
        except (OSError, ValueError):
            continue
    return False


@timed(LOG, 'Fetch recent SFCOA-HRRR analyses')
@telemetry.work
def fetch_recent(output_root, lookback_hours=6, base_url=BASE_URL, *, now=None, encoding=DEFAULT_ENCODING):
    """Probe final first, then firstguess; never substitute a different valid hour."""
    now = (now or datetime.now(timezone.utc)).astimezone(timezone.utc).replace(minute=0, second=0, microsecond=0)
    output_root = Path(output_root)
    output_root.mkdir(parents=True, exist_ok=True)
    published = []
    with requests.Session() as session, tempfile.TemporaryDirectory(prefix='.download-', dir=output_root) as temp:
        for offset in range(lookback_hours):
            valid = now - timedelta(hours=offset)
            LOG.info('Analysis hour %d/%d: %s', offset + 1, lookback_hours, valid.isoformat())
            # Immutable completed final frames require no repeated large download.
            if _current_frame_exists(output_root, valid, 'final', encoding):
                LOG.info('SKIP %s: final analysis already present', valid.isoformat())
                continue
            for revision in ('final', 'firstguess'):
                if revision == 'firstguess' and _current_frame_exists(output_root, valid, 'firstguess', encoding):
                    LOG.info('SKIP %s: firstguess already present; final not yet available', valid.isoformat())
                    break
                filename = f'spc_post.t{valid:%H}z.sfcoa_hrrr.{revision}.nc'
                url = f'{base_url.rstrip("/")}/spc_post.{valid:%Y%m%d}/sfcoa-hrrr/{filename}'
                LOG.info('Probe %s %s', valid.isoformat(), revision)
                with telemetry.Transfer() as measured, session.get(url, stream=True, timeout=(15, 180)) as response:
                    if response.status_code == 404:
                        LOG.info('PENDING %s %s: provider returned 404', valid.isoformat(), revision)
                        continue
                    response.raise_for_status()
                    path = Path(temp) / filename
                    LOG.info('Downloading %s %s', valid.isoformat(), revision)
                    with path.open('wb') as stream, Stage(LOG, 'Download SFCOA NetCDF') as transfer:
                        downloaded = 0
                        for block in response.iter_content(chunk_size=1024*1024):
                            measured.add(len(block))
                            stream.write(block)
                            downloaded += len(block)
                            transfer.update(downloaded, detail=f'bytes received ({downloaded / 1024**2:.1f} MiB)')
                published.append(ingest(path, output_root, expected_time=valid, **({'encoding': encoding} if encoding != 'legacy' else {})))
                break
    return published


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('inputs', nargs='*', type=Path, help='Local SFCOA-HRRR NetCDF files')
    parser.add_argument('--output-root', type=Path)
    parser.add_argument('--encoding', choices=ENCODINGS, default=DEFAULT_ENCODING)
    parser.add_argument('--fetch', action='store_true', help='Fetch recent analyses from NOMADS')
    parser.add_argument('--lookback-hours', type=int, default=6)
    parser.add_argument('--base-url', default=BASE_URL)
    parser.add_argument('--dry-run', action='store_true', help='Validate local inputs without writing')
    add_progress_arguments(parser)
    args = parser.parse_args(argv)
    if args.fetch == bool(args.inputs) or not 1 <= args.lookback_hours <= 48:
        parser.error('Choose local inputs or --fetch; lookback must be 1–48 hours')
    if args.fetch and args.dry_run:
        parser.error('--dry-run requires local inputs')
    configure_logging(args)
    if args.output_root is None:
        args.output_root = Path(os.environ.get('WEBNMAP_SFCOA_HRRR_ROOT', str(Path(os.environ.get('WEBNMAP_DATA_ROOT', '/data/store'))/'grid/spc/sfcoa-hrrr')))
        if args.encoding == 'display-v1':
            args.output_root = args.output_root.with_name(args.output_root.name+'-'+args.encoding)
    if args.fetch:
        for result in fetch_recent(args.output_root, args.lookback_hours, args.base_url, encoding=args.encoding):
            print(result)
    else:
        for path in args.inputs:
            result = ingest(path, args.output_root, dry_run=args.dry_run, encoding=args.encoding)
            print(json.dumps(result) if isinstance(result, dict) else result)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
