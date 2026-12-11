"""Convert filed LDM MRMS GRIB2 into immutable WebNMAP Zarr v2 image frames."""
from __future__ import annotations
from backend.ingest_pipelines.common import telemetry
from contextlib import contextmanager
import argparse
import fcntl
import gzip
import hashlib
import json
import logging
import os
import re
import shutil
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path
import numpy as np
import zarr
from numcodecs import Blosc
from backend.weather_definitions.mrms import PRODUCTS, PRECIP_FLAGS, DISPLAY_REVISION
from backend.ingest_pipelines.common.progress import Stage, timed, add_progress_arguments, configure_logging

LOG = logging.getLogger('mrms_zarr_ingest')
FILENAME = re.compile(r'^MRMS_(?P<product>[A-Za-z0-9_]+)_(?P<level>\d+\.\d+)_(?P<stamp>\d{8}-\d{6})\.grib2(?:\.gz)?$')
VERSION = 2


def parse_filename(path):
    match = FILENAME.fullmatch(Path(path).name)
    if not match or match['product'] not in PRODUCTS:
        raise ValueError(f'unsupported MRMS filename: {path}')
    product = PRODUCTS[match['product']]
    if match['level'] != product['level']:
        raise ValueError(f'{path}: expected level {product["level"]}, got {match["level"]}')
    valid = datetime.strptime(match['stamp'], '%Y%m%d-%H%M%S').replace(tzinfo=timezone.utc)
    return product, valid


def _digest(path):
    with Path(path).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


@contextmanager
def _grib_stream(path):
    # ecCodes requires a real FILE*, so GzipFile cannot be passed directly.
    if path.name.endswith('.gz'):
        with gzip.open(path, 'rb') as compressed, tempfile.TemporaryFile() as stream:
            shutil.copyfileobj(compressed, stream)
            stream.seek(0)
            yield stream
    else:
        with path.open('rb') as stream:
            yield stream


@timed(LOG, 'Read and validate MRMS GRIB')
def _read_grib(path, product, valid):
    import eccodes as ec
    with _grib_stream(path) as stream:
        handle = ec.codes_grib_new_from_file(stream)
        if handle is None:
            raise ValueError(f'no complete GRIB message: {path}')
        try:
            expected = {'edition': 2, 'centre': 161, 'discipline': 209,
                'parameterCategory': product['category'], 'parameterNumber': product['parameter']}
            for key, value in expected.items():
                if ec.codes_get_long(handle, key) != value:
                    raise ValueError(f'{path}: GRIB {key} does not match catalog ({value})')
            if ec.codes_get(handle, 'gridType') != 'regular_ll':
                raise ValueError('MRMS ingest requires a regular latitude/longitude grid')
            for key in ['jPointsAreConsecutive', 'alternativeRowScanning']:
                if ec.codes_get_long(handle, key):
                    raise ValueError(f'unsupported GRIB scanning mode: {key}')
            stamp = datetime(*(ec.codes_get_long(handle, key) for key in
                ['year', 'month', 'day', 'hour', 'minute', 'second']), tzinfo=timezone.utc)
            if stamp != valid or ec.codes_get_long(handle, 'forecastTime') != 0:
                raise ValueError(f'{path}: filename time does not match MRMS analysis time {stamp}')
            ni, nj = (ec.codes_get_long(handle, key) for key in ['Ni', 'Nj'])
            if ni < 2 or nj < 2 or ni * nj > 100_000_000:
                raise ValueError('invalid or excessive MRMS grid dimensions')
            x0, y0, dx, dy = (ec.codes_get_double(handle, key) for key in
                ['longitudeOfFirstGridPointInDegrees', 'latitudeOfFirstGridPointInDegrees',
                 'iDirectionIncrementInDegrees', 'jDirectionIncrementInDegrees'])
            if not np.isfinite([x0, y0, dx, dy]).all() or dx <= 0 or dy <= 0:
                raise ValueError('invalid MRMS grid coordinates')
            xsign = -1 if ec.codes_get_long(handle, 'iScansNegatively') else 1
            ysign = 1 if ec.codes_get_long(handle, 'jScansPositively') else -1
            lon = ((x0 + np.arange(ni) * dx * xsign + 180) % 360) - 180
            lat = y0 + np.arange(nj) * dy * ysign
            end_lon = ((ec.codes_get_double(handle, 'longitudeOfLastGridPointInDegrees') + 180) % 360) - 180
            end_lat = ec.codes_get_double(handle, 'latitudeOfLastGridPointInDegrees')
            if not np.allclose([lon[-1], lat[-1]], [end_lon, end_lat], rtol=0, atol=2e-5):
                raise ValueError('GRIB endpoints disagree with grid dimensions/increments')
            values = np.asarray(ec.codes_get_values(handle), dtype=np.float32).reshape(nj, ni)
            if ec.codes_get_long(handle, 'bitmapPresent'):
                values[values == ec.codes_get_double(handle, 'missingValue')] = np.nan
            for sentinel in product['missing']:
                values[values == sentinel] = np.nan
            values[~np.isfinite(values)] = np.nan
            if product['style'] == 'precip_flag':
                values[~np.isin(values, list(PRECIP_FLAGS))] = np.nan
            elif product['style'] == 'probability':
                values[(values < 0) | (values > 100)] = np.nan
            elif product['style'] != 'reflectivity':
                values[values < 0] = np.nan
            if xsign < 0:
                values, lon = values[:, ::-1], lon[::-1]
            if ysign < 0:
                values, lat = values[::-1], lat[::-1]
            if not (np.diff(lon) > 0).all() or not (np.diff(lat) > 0).all():
                raise ValueError('MRMS grid must not cross the dateline')
            metadata = {'grib_discipline': 209, 'grib_category': product['category'],
                'grib_parameter': product['parameter'], 'grib_centre': 161,
                'grib_packing': str(ec.codes_get(handle, 'packingType'))}
        finally:
            ec.codes_release(handle)
        extra = ec.codes_grib_new_from_file(stream)
        if extra is not None:
            ec.codes_release(extra)
            raise ValueError('expected one MRMS product per file; multiple GRIB messages found')
    return values, lat, lon, metadata


@timed(LOG, 'Prepare MRMS display encoding')
def prepare_display(values, lat, lon, product):
    """Reduce rotation blocks by maximum, then enforce a bounded float16 error."""
    native_shape = list(values.shape)
    factor = product['spatial_reduction']
    dx, dy = float(lon[1] - lon[0]) * factor, float(lat[1] - lat[0]) * factor
    if factor == 2:
        # fmax ignores missing neighbors but leaves an all-missing block missing.
        # Edge blocks are padded with missing cells to retain a regular grid.
        reduced = np.full(((values.shape[0] + 1) // 2, (values.shape[1] + 1) // 2), np.nan, dtype='f4')
        for row in range(2):
            for col in range(2):
                view = values[row::2, col::2]
                target = reduced[:view.shape[0], :view.shape[1]]
                np.fmax(target, view, out=target)
        values = reduced
        lat = lat[0] + (np.arange(values.shape[0]) * 2 + .5) * (lat[1] - lat[0])
        lon = lon[0] + (np.arange(values.shape[1]) * 2 + .5) * (lon[1] - lon[0])
    limit = product['float16_error_limit']
    encoded = np.empty(values.shape, dtype='<f2')
    maximum_error = 0.
    within_limit = True
    # Bound temporary arrays while checking every finite value, not a sample.
    for first in range(0, values.shape[0], 128):
        block = values[first:first + 128]
        with np.errstate(over='ignore', invalid='ignore'):
            encoded[first:first + 128] = block
        restored = encoded[first:first + 128].astype('f4')
        finite = np.isfinite(block)
        if finite.any():
            error = float(np.max(np.abs(restored[finite] - block[finite])))
            maximum_error = max(maximum_error, error)
            if not np.isfinite(error) or error > limit:
                within_limit = False
    metadata = {'native_shape': native_shape, 'spatial_reduction': factor,
        'dx': dx, 'dy': dy,
        'spatial_aggregation': 'maximum' if factor == 2 else 'none',
        'float16_error_limit': limit, 'storage_dtype': '<f2' if within_limit else '<f4',
        'max_abs_quantization_error': maximum_error if within_limit else 0.}
    if not within_limit:
        LOG.info('%s: retaining float32; float16 error %s exceeds %s %s',
                 product['name'], maximum_error, limit, product['units'])
    return (encoded if within_limit else np.ascontiguousarray(values)), lat, lon, metadata


@timed(LOG, 'Convert MRMS image')
@telemetry.work
def convert_file(path: Path, output_root: Path) -> tuple[Path, bool]:
    LOG.info('MRMS input=%s output=%s', path, output_root)
    """Publish atomically; identical replay skips, conflicting replay fails."""
    telemetry.enable('input_bytes', 'output_bytes')
    telemetry.input_file(path)
    path, output_root = Path(path), Path(output_root)
    product, valid = parse_filename(path)
    parent = output_root / 'raster/mrms/CONUS' / product['name']
    destination = parent / f'data_{valid:%Y%m%d.%H%M%S}_{DISPLAY_REVISION}.zarr'
    parent.mkdir(parents=True, exist_ok=True)
    with (parent / '.ingest.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        before = path.stat()
        digest = _digest(path)
        if destination.exists():
            attrs = dict(zarr.open_group(str(destination), mode='r').attrs)
            if attrs.get('input_sha256') == digest and attrs.get('ingest_version') == VERSION:
                return destination, False
            raise FileExistsError(f'conflicting immutable MRMS frame: {destination}')
        values, lat, lon, grib = _read_grib(path, product, valid)
        if (path.stat().st_size, path.stat().st_mtime_ns) != (before.st_size, before.st_mtime_ns) or _digest(path) != digest:
            raise RuntimeError(f'input changed during conversion: {path}')
        values, lat, lon, encoding = prepare_display(values, lat, lon, product)
        stage = Path(tempfile.mkdtemp(prefix='.mrms-staging-', dir=parent))
        try:
            store = zarr.open_group(str(stage), mode='w', zarr_version=2)
            store.attrs.update({
                'grid_type': 'plate_carree', 'ni': len(lon), 'nj': len(lat),
                'lat_min': float(lat[0]), 'lat_max': float(lat[-1]),
                'lon_min': float(lon[0]), 'lon_max': float(lon[-1]),
                'dx': encoding['dx'], 'dy': encoding['dy'],
                'proj_params': {'proj': 'longlat', 'datum': 'WGS84'},
                'axis_order': 'lat,lon', 'latitude_order': 'south_to_north',
                'valid_time': valid.strftime('%Y-%m-%dT%H:%M:%SZ'), 'region': 'CONUS',
                'product': product['name'], 'level_km': float(product['level']),
                'input_file': path.name, 'input_sha256': digest, 'ingest_version': VERSION,
                'product_definition': product, 'attribution': 'NOAA/NSSL MRMS',
                'display_revision': DISPLAY_REVISION, **encoding, **grib,
            })
            # One full image chunk matches the browser image decode/upload path.
            array = store.create_dataset(product['name'], shape=values.shape, chunks=values.shape,
                dtype=values.dtype, fill_value=np.nan, compressor=Blosc(cname='zstd', clevel=3, shuffle=Blosc.BITSHUFFLE),
                write_empty_chunks=True)
            array.attrs.update({'_ARRAY_DIMENSIONS': ['lat', 'lon'], 'units': product['units'],
                'long_name': product['label']})
            if product['style'] == 'precip_flag':
                array.attrs.update({'flag_values': list(PRECIP_FLAGS), 'flag_meanings': list(PRECIP_FLAGS.values())})
            with Stage(LOG, 'Compress and write MRMS image'):
                array[:] = np.ascontiguousarray(values)
                zarr.consolidate_metadata(str(stage))
            if _digest(path) != digest:
                raise RuntimeError(f'input changed before publication: {path}')
            os.rename(stage, destination)
            telemetry.published(destination)
        finally:
            if stage.exists():
                shutil.rmtree(stage)
    return destination, True


@timed(LOG, 'Scan MRMS input files')
def scan_once(input_root, output_root, settle_seconds=3, seen=None, max_age_hours=None):
    """Retry failed/incomplete files on later scans; forget inputs scoured by LDM."""
    seen = seen if seen is not None else {}
    current = {}
    failures = 0
    counts = dict(inputs=0, published=0, already_present=0, unchanged=0, settling=0, expired=0, unsupported=0)
    for path in sorted(Path(input_root).rglob('MRMS_*.grib2*')):
        counts['inputs'] += 1
        try:
            _, valid = parse_filename(path)
            if max_age_hours is not None and time.time() - valid.timestamp() > max_age_hours * 3600:
                counts['expired'] += 1
                continue
        except ValueError:
            counts['unsupported'] += 1
            continue
        try:
            stat = path.stat()
            signature = (stat.st_size, stat.st_mtime_ns)
            current[path] = signature
            if time.time() - stat.st_mtime < settle_seconds:
                counts['settling'] += 1
                continue
            if seen.get(path) == signature:
                counts['unchanged'] += 1
                continue
            output, written = convert_file(path, output_root)
            seen[path] = signature
            counts['published' if written else 'already_present'] += 1
            LOG.info('%s %s', 'Published' if written else 'Already present', output)
        except Exception:
            failures += 1
            LOG.exception('Failed MRMS input %s (will retry)', path)
    for path in list(seen):
        if path not in current:
            del seen[path]
    LOG.info('MRMS scan summary %s failed=%d', ' '.join(f'{key}={value}' for key, value in counts.items()), failures)
    return failures


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('files', nargs='*', type=Path)
    parser.add_argument('--input-root', type=Path)
    parser.add_argument('--output-root', type=Path, default=Path(os.environ.get('WEBNMAP_DATA_ROOT', '/data/store')))
    parser.add_argument('--watch', action='store_true')
    parser.add_argument('--poll-seconds', type=float, default=10)
    parser.add_argument('--settle-seconds', type=float, default=3)
    parser.add_argument('--max-age-hours', type=float, help='Skip older analysis times, including inputs retained after output cleanup')
    parser.add_argument('--list-products', action='store_true')
    parser.add_argument('--prepare-output', action='store_true', help='Create all source directories before starting the API watcher')
    add_progress_arguments(parser)
    args = parser.parse_args()
    if args.list_products:
        print(json.dumps(list(PRODUCTS.values()), indent=2)); return
    if args.prepare_output:
        for name in PRODUCTS:
            (args.output_root / 'raster/mrms/CONUS' / name).mkdir(parents=True, exist_ok=True)
        if not args.files and args.input_root is None:
            return
    if args.max_age_hours is not None and (not np.isfinite(args.max_age_hours) or args.max_age_hours <= 0):
        parser.error('max-age-hours must be positive and finite')
    if args.poll_seconds <= 0 or args.settle_seconds < 0:
        parser.error('poll-seconds must be positive and settle-seconds nonnegative')
    if not args.files and args.input_root is None:
        parser.error('supply input files or --input-root')
    if args.watch and args.input_root is None:
        parser.error('--watch requires --input-root')
    if args.input_root is not None and not args.input_root.is_dir():
        parser.error(f'input spool does not exist: {args.input_root}')
    configure_logging(args)
    failures = 0
    for path in args.files:
        try:
            if args.max_age_hours is not None and time.time() - parse_filename(path)[1].timestamp() > args.max_age_hours * 3600:
                continue
            output, written = convert_file(path, args.output_root)
            LOG.info('%s %s', 'Published' if written else 'Already present', output)
        except Exception:
            LOG.exception('Failed %s', path); failures += 1
    seen = {}
    while args.input_root is not None:
        failures += scan_once(args.input_root, args.output_root, args.settle_seconds, seen, args.max_age_hours)
        if not args.watch:
            break
        time.sleep(args.poll_seconds)
    if failures:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
