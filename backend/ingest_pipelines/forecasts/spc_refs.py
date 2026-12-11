"""Publish SPC REFS display fields and archive its native Zarr arrays."""
from __future__ import annotations

from backend.ingest_pipelines.common import telemetry
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import nullcontext
import fcntl
from datetime import datetime, timedelta, timezone
import hashlib
from itertools import product
import json
import logging
from backend.ingest_pipelines.common.progress import Stage, timed, add_progress_arguments, configure_logging
from .spc_http import CLIENT
from .spc_chunks import ChunkCache
import math
import os
from pathlib import Path
import re
import shutil
import time
import uuid
from urllib.parse import quote

import numpy as np
import requests

LOG = logging.getLogger(__name__)
FIELDS = {
    'z500_mean': ('geopotential_height_500hpa', 'meter'),
    't500_mean': ('temperature_500hpa', 'degree_Celsius'),
    'u500_mean': ('wind_u_500hpa', 'knot'),
    'v500_mean': ('wind_v_500hpa', 'knot'),
}
COORDS = ('time', 'step', 'valid_time')
NATIVE_TIME_AXES = ('valid_time', 'valid_time_3h', 'valid_time_4h_overlap',
                    'valid_time_6h', 'valid_time_12h',
                    'valid_time_24h_overlap_12h', 'valid_time_48h_overlap_12h')
PAINTBALL_MEMBERS = ('HRRR', 'RRFS', 'REFS M01', 'REFS M02', 'REFS M03',
                     'REFS M05', 'HRRR TL06', 'RRFS TL06', 'HRRR TL12', 'RRFS TL12')
BASE_URL = 'https://www.spc.noaa.gov/exper/refs/data'
REMOTE_FORECAST_HOURS = 60


def default_root():
    return Path(os.environ.get('WEBNMAP_SPC_REFS_ROOT',
        str(Path(os.environ.get('WEBNMAP_DATA_ROOT', '/data/store')) / 'grid/spc/refs')))


def session():
    return CLIENT.session()


def cycle_url(cycle):
    date = datetime.strptime(cycle, '%Y%m%d%H')
    return f'{BASE_URL}/{date:%Y/%m/%d}/refs-spc_{date:%Y%m%d_%H}00.zarr/'


def read_bytes(origin, key):
    telemetry.enable('output_bytes')
    # Never let paths from remote consolidated metadata escape the staging dir.
    if key.startswith('/') or any(p in ('', '.', '..') for p in key.split('/')):
        raise ValueError(f'Unsafe Zarr key: {key!r}')
    if isinstance(origin, Path):
        return (origin / key).read_bytes()
    return CLIENT.get_bytes(session, origin.rstrip('/') + '/' + quote(key, safe='/._-'))


@timed(LOG, 'Read SPC REFS metadata')
def read_metadata(origin):
    """Retry transient, partially written provider metadata without caching it."""
    for attempt in range(4):
        if attempt and not isinstance(origin, Path):
            raw = CLIENT.get_bytes(session,
                origin.rstrip('/') + '/.zmetadata',
                params={'webnmap_metadata_retry': time.time_ns()},
                headers={'Cache-Control': 'no-cache'})
        else:
            raw = read_bytes(origin, '.zmetadata')
        try:
            metadata = json.loads(raw)
            if not isinstance(metadata, dict) or not isinstance(metadata.get('metadata'), dict):
                raise ValueError('missing consolidated metadata object')
            return raw, metadata['metadata']
        except (json.JSONDecodeError, UnicodeDecodeError, ValueError) as exc:
            if isinstance(origin, Path) or attempt == 3:
                raise ValueError(f'{origin}: invalid consolidated metadata after {attempt + 1} attempt(s): {exc}') from exc
            LOG.warning('%s: invalid or incomplete consolidated metadata; retrying (%d/3)', origin, attempt + 1)
            CLIENT.gate.pause(60, 'incomplete consolidated metadata')
    raise AssertionError('unreachable')


def chunk_keys(name, meta):
    shape, chunks = meta['shape'], meta['chunks']
    if len(shape) != len(chunks) or any(c <= 0 for c in chunks):
        raise ValueError(f'Invalid chunk dimensions for {name}')
    indices = product(*(range(math.ceil(s / c)) for s, c in zip(shape, chunks)))
    separator = meta.get('dimension_separator', '.')
    if separator not in ('.', '/'):
        raise ValueError('Unsupported dimension separator')
    return [name + '/' + (separator.join(map(str, index)) if index else '0') for index in indices]


def native_arrays(metadata):
    """Enumerate all arrays advertised in consolidated Zarr v2 metadata."""
    names = sorted(key[:-8] for key in metadata if key.endswith('/.zarray'))
    if not names:
        raise ValueError('SPC metadata contains no arrays')
    for key in metadata:
        if key.startswith('/') or any(part in ('', '.', '..') for part in key.split('/')):
            raise ValueError(f'Unsafe Zarr metadata key: {key!r}')
    return names


def prepare_native_archive(origin, root, cycle, raw_metadata):
    directory = Path(root) / 'native_spc_refs'
    directory.mkdir(parents=True, exist_ok=True)
    target = directory / f'{cycle}.zarr'
    stage = directory / f'.{cycle}.partial'
    identity = hashlib.sha256(str(origin).encode() + raw_metadata).hexdigest()
    with (directory / f'.{cycle}.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if target.exists():
            saved = json.loads((target / 'webnmap-archive.json').read_text())
        else:
            stage.mkdir(exist_ok=True)
            marker = stage / 'webnmap-archive.json'
            if marker.exists():
                saved = json.loads(marker.read_text())
                if saved['input_identity'] != identity:
                    if all(path.name == 'webnmap-archive.json' for path in stage.iterdir()):
                        write_archive_manifest(marker, {'cycle': cycle, 'input_identity': identity})
                    else:
                        old = directory / f".{cycle}.{saved['input_identity']}.previous"
                        if old.exists():
                            raise ValueError(f'{stage}: cannot preserve previous archive snapshot at {old}')
                        stage.rename(old)
                        LOG.warning('%s: source metadata changed; preserving previous partial archive at %s', cycle, old)
                        stage.mkdir()
            if not marker.exists():
                write_json(marker, {'cycle': cycle, 'input_identity': identity})
            saved = json.loads(marker.read_text())
        if saved['input_identity'] != identity:
            raise ValueError(f'{cycle}: native archive input changed; retain existing files for inspection')


def native_field_name(name):
    """Produce a safe, reversible name for native scalar forecast fields."""
    return 'refs_' + ''.join(
        char if char.isascii() and char.isalnum() else f'_{ord(char):02x}_'
        for char in name
    )


def remote_archive_ready(metadata, date, leads):
    """Wait for the complete hourly and windowed REFS time coordinates."""
    if not np.array_equal(leads, np.arange(1, REMOTE_FORECAST_HOURS + 1)):
        return False
    expected = {
        'valid_time': 60,
        'valid_time_3h': 20,
        'valid_time_4h_overlap': 57,
        'valid_time_6h': 10,
        'valid_time_12h': sum((date.hour + hour) % 12 == 0 for hour in range(12, 61)),
        'valid_time_24h_overlap_12h': sum((date.hour + hour) % 12 == 0 for hour in range(24, 61)),
        'valid_time_48h_overlap_12h': sum((date.hour + hour) % 12 == 0 for hour in range(48, 61)),
    }
    return all(metadata.get(axis + '/.zarray', {}).get('shape') == [count]
               for axis, count in expected.items())


def write_archive_manifest(path, value):
    temporary = path.with_name(path.name + '.part')
    write_json(temporary, value)
    temporary.replace(path)


def native_axis_fields(metadata, axis, grid, members_match):
    fields = []
    for name in native_arrays(metadata):
        array = metadata[name + '/.zarray']
        attrs = metadata.get(name + '/.zattrs', {})
        if attrs.get('_ARRAY_DIMENSIONS') != [axis, 'y', 'x']:
            continue
        if '_pb_' in name and not members_match:
            continue
        if array['shape'][1:] != [grid['nj'], grid['ni']] or array['chunks'] != [1, grid['nj'], grid['ni']]:
            raise ValueError(f'{name}: unsupported native view chunk layout')
        filters = array.get('filters') or []
        if any(codec.get('id') not in ('quantize', 'bitround') for codec in filters):
            LOG.warning('%s: unsupported native filters; field is archived but not displayable', name)
            continue
        for codec in filters:
            if codec['id'] == 'quantize' and (
                    np.dtype(codec['dtype']) != np.dtype(array['dtype'])
                    or np.dtype(codec['astype']) != np.dtype(array['dtype'])):
                raise ValueError(f'{name}: quantize filter changes dtype')
            if codec['id'] == 'bitround' and np.dtype(array['dtype']).kind != 'f':
                raise ValueError(f'{name}: bitround requires floating point data')
        fields.append(name)
    return fields


@timed(LOG, 'Publish available native SPC fields')
def publish_native_fragments(origin, root, metadata, grid, date, stage, workers, *, cache=None, executor=None):
    """Publish each available native field/hour without waiting for other chunks."""
    import zarr
    cycle = date.strftime('%Y%m%d%H')
    directory = Path(root) / 'native_fragments' / 'spc_refs'
    directory.mkdir(parents=True, exist_ok=True)
    last_published = None
    empty_chunks = []

    def coordinate(name):
        array = metadata.get(name + '/.zarray')
        if not array or not math.prod(array['shape']):
            return None
        for suffix in ('.zarray', '.zattrs'):
            write_json(stage / name / suffix, metadata.get(name + '/' + suffix, {}))
        for key in chunk_keys(name, array):
            path = stage / key
            if not path.is_file():
                try:
                    payload = cache.get(key) if cache else read_bytes(origin, key)
                except FileNotFoundError:
                    LOG.warning('%s: coordinate chunk %s is not yet available', cycle, key)
                    return None
                except requests.HTTPError as exc:
                    if exc.response is None or exc.response.status_code != 404:
                        raise
                    LOG.warning('%s: coordinate chunk %s is not yet available', cycle, key)
                    return None
                if not payload:
                    raise ValueError(f'Empty coordinate chunk: {key}')
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(payload)
        return zarr.open_array(str(stage / name), mode='r')

    def download(item):
        name, index = item
        separator = metadata[name + '/.zarray'].get('dimension_separator', '.')
        key = name + '/' + separator.join((str(index), '0', '0'))
        try:
            payload = cache.get(key) if cache else read_bytes(origin, key)
        except FileNotFoundError:
            return name, None, None
        except requests.HTTPError as exc:
            if exc.response is not None and exc.response.status_code == 404:
                return name, None, None
            if exc.response is not None and exc.response.status_code in (429, 500, 502, 503, 504):
                LOG.warning('%s: could not download %s after retries: %s', cycle, key, exc)
                return name, None, exc
            raise
        if not payload:
            LOG.warning('%s: empty native chunk %s; will retry on a later run', cycle, key)
            return name, None, ValueError(f'Empty chunk: {key}')
        return name, payload, None

    with (directory / '.process.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        published = {}
        for path in directory.glob(f'{cycle}_f*_*.zarr'):
            manifest = json.loads((path / 'webnmap.json').read_text())
            if manifest.get('origin') != str(origin) or manifest.get('grid') != grid:
                raise ValueError(f'{path}: incompatible native fragment origin or grid')
            lead = manifest['lead_hours'][0]
            last_published = path
            for alias in manifest['products']:
                published[(lead, alias)] = path
        members = coordinate('member') if any('_pb_' in n for n in native_arrays(metadata)) else None
        members_match = members is not None and tuple(members[:].tolist()) == PAINTBALL_MEMBERS
        if members is not None and not members_match:
            LOG.warning('%s: unexpected member order; paintballs will not be published', cycle)
        with (nullcontext(executor) if executor is not None else ThreadPoolExecutor(max_workers=workers)) as executor:
            for axis in NATIVE_TIME_AXES:
                fields = native_axis_fields(metadata, axis, grid, members_match)
                if not fields:
                    continue
                coord = coordinate(axis)
                if coord is None:
                    continue
                if dict(coord.attrs).get('units') != 'seconds since 1970-01-01':
                    raise ValueError(f'{axis}: unsupported valid-time encoding')
                leads = (np.asarray(coord[:], dtype=float) - date.timestamp()) / 3600
                if (leads.ndim != 1 or not np.isfinite(leads).all()
                        or (leads < 0).any() or (np.diff(leads) <= 0).any()):
                    raise ValueError(f'{axis}: invalid valid-time coordinate')
                if not np.allclose(leads * 3600, np.round(leads * 3600), rtol=0, atol=1e-6):
                    raise ValueError(f'{axis}: valid times must be representable as whole-second leads')
                if any(metadata[name + '/.zarray']['shape'][0] != len(leads) for name in fields):
                    raise ValueError(f'{axis}: field and time coordinate lengths differ')
                for index, lead in enumerate(leads):
                    pending = []
                    for name in fields:
                        alias = native_field_name(name)
                        previous = published.get((float(lead), alias))
                        array = dict(metadata[name + '/.zarray'])
                        array.update(shape=[1, grid['nj'], grid['ni']], filters=None, dimension_separator='.')
                        attrs = dict(metadata.get(name + '/.zattrs', {}))
                        attrs.update(_ARRAY_DIMENSIONS=['time', 'y', 'x'], coordinates='time', spc_variable=name)
                        if previous:
                            if (json.loads((previous / alias / '.zarray').read_text()) != array
                                    or json.loads((previous / alias / '.zattrs').read_text()) != attrs):
                                raise ValueError(f'{previous}: incompatible metadata for {name}')
                            if cache:
                                separator = metadata[name + '/.zarray'].get('dimension_separator', '.')
                                cache.seed(name + '/' + separator.join((str(index), '0', '0')),
                                           previous / alias / '0.0.0')
                        else:
                            pending.append((name, array, attrs))
                    if not pending:
                        LOG.debug('%s %s F%g: SKIP all %d native fields already published', cycle, axis, lead, len(fields))
                        continue
                    started = time.monotonic()
                    LOG.info('%s %s F%g [%d/%d]: reading %d pending fields',
                             cycle, axis, lead, index + 1, len(leads), len(pending))
                    results = []
                    fetched_before, hits_before = (cache.downloaded, cache.hits) if cache else (0, 0)
                    with Stage(LOG, f'{cycle} {axis} F{lead:g} native chunks', total=len(pending)) as chunks_progress:
                        for completed, result in enumerate(executor.map(download, ((name, index) for name, _, _ in pending)), 1):
                            results.append(result)
                            detail = (f'downloaded={cache.downloaded - fetched_before} reused={cache.hits - hits_before}'
                                      if cache else '')
                            chunks_progress.update(completed, detail=detail)
                    chunks = {name: payload for name, payload, _ in results}
                    empty_chunks.extend(error for _, _, error in results if isinstance(error, ValueError))
                    failures = [error for _, _, error in results if isinstance(error, requests.HTTPError)]
                    ready = [(name, array, attrs) for name, array, attrs in pending if chunks[name] is not None]
                    if not ready:
                        if failures:
                            raise failures[0]
                        LOG.info('%s %s F%g: no new native fields available', cycle, axis, lead)
                        continue
                    identifier = uuid.uuid4().hex
                    output = directory / f'.{cycle}_f{round(float(lead) * 3600)}_{identifier}.publishing'
                    target = directory / f'{cycle}_f{round(float(lead) * 3600)}_{identifier}.zarr'
                    output.mkdir()
                    try:
                        write_json(output / '.zgroup', {'zarr_format': 2})
                        products = {}
                        for name, array, attrs in ready:
                            alias = native_field_name(name)
                            write_json(output / alias / '.zarray', array)
                            write_json(output / alias / '.zattrs', attrs)
                            if cache:
                                separator = metadata[name + '/.zarray'].get('dimension_separator', '.')
                                cache.link_to(name + '/' + separator.join((str(index), '0', '0')), output / alias / '0.0.0')
                            else:
                                (output / alias / '0.0.0').write_bytes(chunks[name])
                            products[alias] = {'units': attrs.get('units'), 'spc_variable': name}
                        keyword = 'zarr_format' if int(zarr.__version__.split('.')[0]) >= 3 else 'zarr_version'
                        group = zarr.open_group(str(output), mode='a', **{keyword: 2})
                        time_array = group.create_dataset('time', data=np.asarray([lead]), shape=(1,), dtype=leads.dtype, chunks=(1,))
                        time_array.attrs.update({'_ARRAY_DIMENSIONS': ['time'], 'units': f'hours since {date:%Y-%m-%d %H:%M:%S}'})
                        group.attrs.update(metadata['.zattrs'], **grid, cycle=cycle, init_time=cycle,
                                           display_encoding='spc-native', wind_reference='grid')
                        zarr.consolidate_metadata(str(output))
                        write_json(output / 'webnmap.json', {
                            'cycle': cycle, 'lead_hours': [float(lead)], 'expected_lead_hours': [float(lead)],
                            'grid': grid, 'origin': str(origin),
                            'config': {'source_id': 'SPC_REFS', 'dataset_id': f'spc-refs-{axis}'},
                            'products': products, 'display_encoding': 'spc-native',
                        })
                        output.rename(target)
                        telemetry.published(target)
                        last_published = target
                        published.update({(float(lead), alias): target for alias in products})
                        LOG.info('%s %s F%g: published %d fields (%d missing)', cycle, axis, lead, len(ready), len(pending) - len(ready))
                        LOG.info('%s %s F%g elapsed=%.1fs', cycle, axis, lead, time.monotonic() - started)
                    finally:
                        if output.exists():
                            shutil.rmtree(output)
                    if failures:
                        LOG.error('%s %s F%g: %d fields failed; published available fields, rerun to resume',
                                  cycle, axis, lead, len(failures))
                        raise failures[0]
    if empty_chunks:
        raise ValueError(f'{cycle}: {len(empty_chunks)} empty native chunk(s); other available fields were published; rerun to retry')
    return last_published


@timed(LOG, 'Build native SPC forecast views')
def publish_native_views(archive, root, cycle, metadata, *, field_prefix='', product_attrs=None, dataset_id=None):
    """Build immutable forecast views using hard links to archived chunks."""
    import zarr
    date = datetime.strptime(cycle, '%Y%m%d%H').replace(tzinfo=timezone.utc)
    grid = native_grid(metadata['.zattrs'])
    source = zarr.open_group(str(archive), mode='r')
    names = native_arrays(metadata)
    paintballs = any('_pb_' in name for name in names)
    members_match = 'member' in source and tuple(source['member'][:].tolist()) == PAINTBALL_MEMBERS
    if paintballs and not members_match:
        LOG.warning('%s: unexpected member order; native paintballs remain archived but are not displayable', cycle)
    for axis in NATIVE_TIME_AXES:
        fields = native_axis_fields(metadata, axis, grid, members_match)
        if not fields:
            continue
        coord = source[axis]
        if dict(coord.attrs).get('units') != 'seconds since 1970-01-01':
            raise ValueError(f'{axis}: unsupported valid-time encoding')
        times = np.asarray(coord[:], dtype=float)
        leads = (times - date.timestamp()) / 3600
        if (leads.ndim != 1 or not len(leads) or not np.isfinite(leads).all()
                or (leads < 0).any() or (np.diff(leads) <= 0).any()):
            raise ValueError(f'{axis}: invalid valid-time coordinate')
        if any(metadata[name + '/.zarray']['shape'][0] != len(leads) for name in fields):
            raise ValueError(f'{axis}: field and time coordinate lengths differ')
        directory = Path(root) / 'native_views' / axis / 'spc_refs'
        directory.mkdir(parents=True, exist_ok=True)
        target = directory / f'{cycle}.zarr'
        if target.exists():
            continue
        stage = directory / f'.{cycle}.publishing'
        if stage.exists():
            shutil.rmtree(stage)
        stage.mkdir()
        try:
            write_json(stage / '.zgroup', {'zarr_format': 2})
            products = {}
            for name in fields:
                alias = native_field_name(field_prefix + name)
                native_array = metadata[name + '/.zarray']
                array = dict(native_array)
                # Both codecs modify data on encode only; their decode is a dtype-preserving view.
                array['filters'] = None
                array['dimension_separator'] = '.'
                attrs = dict(metadata.get(name + '/.zattrs', {}))
                attrs.update(_ARRAY_DIMENSIONS=['time', 'y', 'x'], coordinates='time', spc_variable=name)
                attrs.update(product_attrs or {})
                write_json(stage / alias / '.zarray', array)
                write_json(stage / alias / '.zattrs', attrs)
                for key in chunk_keys(name, native_array):
                    src = archive / key
                    dest = stage / alias / key[len(name) + 1:].replace('/', '.')
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    os.link(src, dest)
                products[alias] = {'units': attrs.get('units'), 'spc_variable': name, **(product_attrs or {})}
            keyword = 'zarr_format' if int(zarr.__version__.split('.')[0]) >= 3 else 'zarr_version'
            group = zarr.open_group(str(stage), mode='a', **{keyword: 2})
            time_array = group.create_dataset('time', data=leads, shape=leads.shape, dtype=leads.dtype, chunks=leads.shape)
            time_array.attrs.update({'_ARRAY_DIMENSIONS': ['time'], 'units': f'hours since {date:%Y-%m-%d %H:%M:%S}'})
            group.attrs.update(metadata['.zattrs'], **grid, cycle=cycle, init_time=cycle,
                               display_encoding='spc-native', wind_reference='grid')
            group.attrs.update(product_attrs or {})
            zarr.consolidate_metadata(str(stage))
            write_json(stage / 'webnmap.json', {
                'cycle': cycle, 'lead_hours': leads.tolist(), 'grid': grid,
                'config': {'source_id': 'SPC_REFS', 'dataset_id': dataset_id or f'spc-refs-{axis}'},
                'products': products, 'display_encoding': 'spc-native',
            })
            stage.rename(target)
            telemetry.published(target)
        finally:
            if stage.exists():
                shutil.rmtree(stage)


@timed(LOG, 'Archive native SPC chunks (resumable)')
def archive_native(origin, root, cycle, raw_metadata, metadata, workers, *, cache=None, executor=None, publish_views=True, validate_archive=None):
    """Resume a native archive; publish it only once every chunk is present."""
    names = native_arrays(metadata)
    keys = [key for name in names for key in chunk_keys(name, metadata[name + '/.zarray'])]
    directory = Path(root) / 'native_spc_refs'
    directory.mkdir(parents=True, exist_ok=True)
    target = directory / f'{cycle}.zarr'
    stage = directory / f'.{cycle}.partial'
    identity = hashlib.sha256(str(origin).encode() + raw_metadata).hexdigest()
    with (directory / f'.{cycle}.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if target.exists():
            saved = json.loads((target / 'webnmap-archive.json').read_text())
            if saved['input_identity'] != identity:
                raise ValueError(f'{target}: native archive input changed')
            if validate_archive and not saved.get('views_complete'):
                validate_archive(target)
            if not publish_views:
                return target
            publish_native_views(target, root, cycle, metadata)
            if not saved.get('views_complete'):
                write_archive_manifest(target / 'webnmap-archive.json', {**saved, 'views_complete': True})
            return target
        stage.mkdir(exist_ok=True)
        marker = stage / 'webnmap-archive.json'
        if marker.exists():
            saved = json.loads(marker.read_text())
            if saved['input_identity'] != identity:
                raise ValueError(f'{stage}: native archive input changed; retain the partial archive for inspection')
        else:
            write_json(marker, {'cycle': cycle, 'input_identity': identity})
        for key, value in metadata.items():
            write_json(stage / key, value)
        (stage / '.zmetadata').write_bytes(raw_metadata)

        def download(key):
            path = stage / key
            if path.is_file() and path.stat().st_size:
                return True
            if cache:
                cached = cache.path(key)
                if cached.is_file() and cached.stat().st_size:
                    cache.link_to(key, path)
                    return True
            try:
                payload = cache.get(key) if cache else read_bytes(origin, key)
            except FileNotFoundError:
                return False
            except requests.HTTPError as exc:
                if exc.response is None or exc.response.status_code != 404:
                    raise
                return False
            if not payload:
                LOG.warning('%s: empty native archive chunk %s; will retry on a later run', cycle, key)
                return False
            path.parent.mkdir(parents=True, exist_ok=True)
            if cache:
                cache.link_to(key, path)
            else:
                temporary = path.with_name(path.name + '.part')
                temporary.write_bytes(payload)
                temporary.replace(path)
            return True

        missing = 0
        with (nullcontext(executor) if executor is not None else ThreadPoolExecutor(max_workers=workers)) as executor, Stage(LOG, f'{cycle} native archive chunks', total=len(keys)) as progress:
            for index, present in enumerate(executor.map(download, keys), 1):
                missing += not present
                progress.update(index, detail=f'missing={missing}')
                if index % 500 == 0 or index == len(keys):
                    LOG.info('%s native archive: %d/%d checked, %d missing', cycle, index, len(keys), missing)
        write_json(marker, {'cycle': cycle, 'input_identity': identity,
                            'arrays': len(names), 'chunks': len(keys), 'missing_chunks': missing})
        if missing:
            LOG.warning('%s native archive incomplete: %d chunks missing; rerun to resume', cycle, missing)
            return stage
        if not isinstance(origin, Path):
            current, _ = read_metadata(origin)
            if current != raw_metadata:
                LOG.warning('%s: source metadata changed during archive download; rerun to capture a consistent snapshot', cycle)
                return stage
        if validate_archive:
            validate_archive(stage)
        stage.rename(target)
        telemetry.published(target)
        LOG.info('Published native archive %s', target)
        if not publish_views:
            return target
        publish_native_views(target, root, cycle, metadata)
        archive_manifest = json.loads((target / 'webnmap-archive.json').read_text())
        write_archive_manifest(target / 'webnmap-archive.json', {**archive_manifest, 'views_complete': True})
        return target


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, indent=2, allow_nan=False) + '\n')


def native_grid(attrs):
    if attrs.get('GRIB_gridType') != 'lambert':
        raise ValueError('Expected the SPC REFS Lambert grid')
    lon = lambda v: (float(v) + 180) % 360 - 180
    # Match the sphere used by the SPC viewer, rather than assuming WGS84.
    from pyproj import CRS, Transformer
    params = dict(proj='lcc', lat_0=attrs['GRIB_LaDInDegrees'],
        lon_0=lon(attrs['GRIB_LoVInDegrees']), lat_1=attrs['GRIB_Latin1InDegrees'],
        lat_2=attrs['GRIB_Latin2InDegrees'], a=6371229., b=6371229.)
    crs = CRS.from_dict(params)
    forward = Transformer.from_crs(crs.geodetic_crs, crs, always_xy=True)
    inverse = Transformer.from_crs(crs, crs.geodetic_crs, always_xy=True)
    ni, nj = int(attrs['GRIB_Nx']), int(attrs['GRIB_Ny'])
    dx, dy = float(attrs['GRIB_DxInMetres']), float(attrs['GRIB_DyInMetres'])
    if ni < 2 or nj < 2 or dx <= 0 or dy <= 0:
        raise ValueError('Invalid native grid')
    ll_lon = lon(attrs['GRIB_longitudeOfFirstGridPointInDegrees'])
    ll_lat = float(attrs['GRIB_latitudeOfFirstGridPointInDegrees'])
    x, y = forward.transform(ll_lon, ll_lat)
    ur_lon, ur_lat = inverse.transform(x + (ni - 1) * dx, y + (nj - 1) * dy)
    return dict(grid_type='lambert', ni=ni, nj=nj, lon_min=ll_lon, lat_min=ll_lat,
        lon_max=ur_lon, lat_max=ur_lat, dx=dx / 1000, dy=dy / 1000, proj_params=params)


def validate_metadata(metadata):
    grid = native_grid(metadata['.zattrs'])
    steps = metadata['step/.zarray']['shape'][0]
    for name, (_, units) in FIELDS.items():
        array, attrs = metadata[name + '/.zarray'], metadata[name + '/.zattrs']
        if array['shape'] != [steps, grid['nj'], grid['ni']] or array['chunks'] != [1, grid['nj'], grid['ni']]:
            raise ValueError(f'{name}: expected one full native grid per time chunk')
        if attrs.get('_ARRAY_DIMENSIONS') != ['valid_time', 'y', 'x'] or attrs.get('units') != units:
            raise ValueError(f'{name}: unexpected dimensions or units')
        dtype = np.dtype(array['dtype'])
        if dtype.kind != 'f' or array.get('order') != 'C':
            raise ValueError(f'{name}: expected C-order floating point data')
        for codec in array.get('filters') or []:
            if codec.get('id') != 'quantize' or np.dtype(codec['dtype']) != dtype or np.dtype(codec['astype']) != dtype:
                raise ValueError(f'{name}: unsupported filter; quantize must decode as identity')
    return grid


@timed(LOG, 'SPC REFS ingestion')
def publish(origin, root, *, workers=4, expected_cycle=None, dry_run=False, incremental=False,
            archive_all=False, metadata_snapshot=None):
    LOG.info('SPC REFS output=%s workers=%d incremental=%s dry_run=%s', root, workers, incremental, dry_run)
    raw_metadata, metadata = metadata_snapshot if metadata_snapshot is not None else read_metadata(origin)
    grid = validate_metadata(metadata)
    archive_names = native_arrays(metadata)
    archive_chunks = sum(len(chunk_keys(name, metadata[name + '/.zarray'])) for name in archive_names)
    names = (*FIELDS, *COORDS)
    keys = [key for name in names for key in chunk_keys(name, metadata[name + '/.zarray'])]
    LOG.info('Selected four 500-mb mean fields and time coordinates: %d chunks', len(keys))
    if dry_run:
        return {'origin': str(origin), 'arrays': list(names), 'chunks': len(keys), 'root': str(root),
                'native_arrays': archive_names, 'native_chunks': archive_chunks}
    # Hidden staging is resumable only for this exact origin and metadata snapshot.
    identity = hashlib.sha256(str(origin).encode() + raw_metadata).hexdigest()[:24]
    root = Path(root)
    directory = root / 'spc_refs'
    directory.mkdir(parents=True, exist_ok=True)
    stage = directory / ('.' + identity + '.partial')
    stage.mkdir(exist_ok=True)
    cache = ChunkCache(stage, origin, read_bytes)
    for name in names:
        for suffix in ('.zarray', '.zattrs'):
            write_json(stage / name / suffix, metadata.get(name + '/' + suffix, {}))
    write_json(stage / '.zgroup', {'zarr_format': 2})

    def download(key):
        path = cache.path(key)
        if path.is_file() and path.stat().st_size:
            return
        payload = cache.get(key)  # Missing chunks are errors, never implicit fill frames.
        if not payload:
            raise ValueError(f'Empty chunk: {key}')

    def download_keys(selected):
        with ThreadPoolExecutor(max_workers=workers) as executor, Stage(LOG, 'SPC chunks', total=len(selected)) as progress:
            for index, _ in enumerate(executor.map(download, selected), 1):
                progress.update(index)
                if index % 40 == 0 or index == len(selected):
                    LOG.info('Chunks ready: %d/%d', index, len(selected))

    # Read the tiny time coordinates first; repeated ingests need not download
    # hundreds of megabytes just to discover that the cycle is already present.
    download_keys([key for key in keys if key.split('/')[0] in COORDS])
    import zarr
    store = zarr.open_group(str(stage), mode='r')
    time_attrs = dict(store['time'].attrs)
    if time_attrs.get('units') != 'seconds since 1970-01-01':
        raise ValueError('Unexpected SPC initialization time encoding')
    date = datetime.fromtimestamp(int(store['time'][()]), tz=timezone.utc)
    if date.minute or date.second:
        raise ValueError('Initialization is not an exact hour')
    cycle = date.strftime('%Y%m%d%H')
    if expected_cycle and cycle != expected_cycle:
        raise ValueError(f'Requested cycle {expected_cycle}, metadata says {cycle}')
    leads = np.asarray(store['step'][:], dtype=float)
    valid = np.asarray(store['valid_time'][:], dtype=float)
    if (dict(store['step'].attrs).get('units') != 'hours' or
        dict(store['valid_time'].attrs).get('units') != 'seconds since 1970-01-01' or
        leads.ndim != 1 or not len(leads) or not np.isfinite(leads).all() or
        not (leads >= 0).all() or not (np.diff(leads) > 0).all() or
        valid.shape != leads.shape or not np.allclose(valid, date.timestamp() + leads * 3600, rtol=0, atol=1)):
        raise ValueError('Inconsistent forecast lead/valid time coordinates')
    if not incremental and not isinstance(origin, Path) and leads[-1] < REMOTE_FORECAST_HOURS:
        raise ValueError(f'{cycle}: source is still growing (F{leads[-1]:g}/F{REMOTE_FORECAST_HOURS}); retry later or use --incremental')
    target = directory / (cycle + '.zarr')
    archive_directory = root / 'native_spc_refs'
    archive_started = ((archive_directory / f'.{cycle}.partial').exists()
                       or (archive_directory / f'{cycle}.zarr').exists())
    legacy_cycle = target.exists() or any(directory.glob(f'{cycle}_f*.zarr'))
    fragments = list(directory.glob(f'{cycle}_f*.zarr')) if incremental and not target.exists() and not isinstance(origin, Path) else []
    legacy_in_progress = any(
        max(json.loads((path / 'webnmap.json').read_text())['expected_lead_hours']) < REMOTE_FORECAST_HOURS
        for path in fragments
    )
    should_archive = archive_all or archive_started or not legacy_cycle or legacy_in_progress
    archive_ready = isinstance(origin, Path) or remote_archive_ready(metadata, date, leads)
    if target.exists():
        existing = json.loads((target / 'webnmap.json').read_text())
        if existing.get('input_identity') != identity:
            raise ValueError(f'{target} already exists with a different input; published cycles are immutable')
        for native, (canonical, _) in FIELDS.items():
            for key in chunk_keys(native, metadata[native + '/.zarray']):
                cache.seed(key, target / canonical / key[len(native) + 1:])
        LOG.info('Keeping already published %s', target)
        if should_archive:
            prepare_native_archive(origin, root, cycle, raw_metadata)
            if archive_ready:
                archive_native(origin, root, cycle, raw_metadata, metadata, workers, cache=cache)
            else:
                LOG.info('%s: native archive waits for complete F%d and windowed time coordinates (currently F%g)', cycle, REMOTE_FORECAST_HOURS, leads[-1])
        cache.report()
        if not should_archive or (archive_directory / f'{cycle}.zarr').exists():
            shutil.rmtree(stage)
        return target
    if should_archive:
        prepare_native_archive(origin, root, cycle, raw_metadata)
    if incremental:
        expected = list(map(float, range(1, REMOTE_FORECAST_HOURS + 1))) if not isinstance(origin, Path) and np.array_equal(leads, np.arange(1, len(leads) + 1)) and leads[-1] <= REMOTE_FORECAST_HOURS else leads.tolist()
        # Preserve worker HTTP sessions across passes; each raw chunk is fetched once.
        with ThreadPoolExecutor(max_workers=workers) as executor:
            result = publish_hours(origin, directory, metadata, grid, date, leads, identity, workers, expected,
                                   cache=cache, executor=executor)
            if should_archive:
                if not (archive_directory / f'{cycle}.zarr').exists():
                    native_result = publish_native_fragments(origin, root, metadata, grid, date, stage, workers,
                                                             cache=cache, executor=executor)
                    result = result or native_result
                if archive_ready:
                    archive_native(origin, root, cycle, raw_metadata, metadata, workers, cache=cache, executor=executor)
                else:
                    LOG.info('%s: native archive waits for complete F%d and windowed time coordinates (currently F%g)', cycle, REMOTE_FORECAST_HOURS, leads[-1])
        if result is None:
            raise ValueError(f'{cycle}: no forecast fields are available yet')
        cache.report()
        if not should_archive or (archive_directory / f'{cycle}.zarr').exists():
            shutil.rmtree(stage)
        return result
    with (directory / '.process.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if target.exists():
            raise ValueError(f'{target} was published concurrently; retry')
        if any(directory.glob(f'{cycle}_f*.zarr')):
            raise ValueError(f'{cycle}: incremental stores already exist; use --incremental')
        download_keys([key for key in keys if key.split('/')[0] in FIELDS])
        # A separate publication directory leaves the native download stage intact
        # if metadata validation or publication is interrupted. Field bytes are copied verbatim.
        output = directory / ('.' + identity + '.publishing')
        if output.exists():
            shutil.rmtree(output)
        output.mkdir()
        for native, (canonical, _) in FIELDS.items():
            shutil.copytree(stage / native, output / canonical)
            attrs = dict(metadata[native + '/.zattrs'])
            attrs.update(_ARRAY_DIMENSIONS=['time', 'y', 'x'], coordinates='time', spc_variable=native)
            write_json(output / canonical / '.zattrs', attrs)
        keyword = 'zarr_format' if int(zarr.__version__.split('.')[0]) >= 3 else 'zarr_version'
        group = zarr.open_group(str(output), mode='a', **{keyword: 2})
        time_array = group.create_dataset('time', data=leads, shape=leads.shape, dtype=leads.dtype, chunks=leads.shape)
        time_array.attrs.update({'_ARRAY_DIMENSIONS': ['time'], 'units': f'hours since {date:%Y-%m-%d %H:%M:%S}'})
        group.attrs.update(metadata['.zattrs'], **grid, cycle=cycle, init_time=cycle,
            display_encoding='spc-native', wind_reference='grid')
        zarr.consolidate_metadata(str(output))
        manifest = dict(cycle=cycle, lead_hours=leads.tolist(), grid=grid,
            config=dict(source_id='SPC_REFS', dataset_id='spc-refs', label='SPC REFS (native ensemble mean)'),
            products={canonical: dict(units=units, spc_variable=native) for native, (canonical, units) in FIELDS.items()},
            origin=str(origin), input_identity=identity, display_encoding='spc-native',
            compressed_field_bytes=sum((stage / key).stat().st_size for key in keys if key.split('/')[0] in FIELDS))
        write_json(output / 'webnmap.json', manifest)
        output.rename(target)
        telemetry.published(target)
    LOG.info('Published %s (%d frames, F%g–F%g)', target, len(leads), leads[0], leads[-1])
    if should_archive:
        if archive_ready:
            archive_native(origin, root, cycle, raw_metadata, metadata, workers, cache=cache)
        else:
            LOG.info('%s: native archive waits for complete F%d and windowed time coordinates (currently F%g)', cycle, REMOTE_FORECAST_HOURS, leads[-1])
    cache.report()
    if not should_archive or (archive_directory / f'{cycle}.zarr').exists():
        shutil.rmtree(stage)
    return target


@timed(LOG, 'Publish SPC 500-mb forecast hours')
def publish_hours(origin, directory, metadata, grid, date, leads, identity, workers, expected, *, cache=None, executor=None):
    """Publish complete native field chunks as immutable single-hour stores."""
    import zarr
    cycle = date.strftime('%Y%m%d%H')
    products = {canonical: dict(units=units, spc_variable=native)
                for native, (canonical, units) in FIELDS.items()}
    config = dict(source_id='SPC_REFS', dataset_id='spc-refs', label='SPC REFS (native ensemble mean)')
    published = None
    with (directory / '.process.lock').open('a') as lock, \
            (nullcontext(executor) if executor is not None else ThreadPoolExecutor(max_workers=workers)) as executor, \
            Stage(LOG, f'{cycle} 500-mb hours', total=len(leads)) as progress:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if (directory / (cycle + '.zarr')).exists():
            raise ValueError(f'{cycle}: a complete store was published concurrently; retry')
        for index, lead in enumerate(leads):
            LOG.info('%s F%g [%d/%d]: checking/publishing', cycle, lead, index + 1, len(leads))
            target = directory / f'{cycle}_f{round(float(lead) * 3600)}.zarr'
            if target.exists():
                manifest = json.loads((target / 'webnmap.json').read_text())
                old_expected = manifest['expected_lead_hours']
                if (manifest.get('origin') != str(origin) or manifest.get('cycle') != cycle
                        or manifest.get('lead_hours') != [float(lead)] or manifest.get('grid') != grid
                        or manifest.get('products') != products
                        or expected[:len(old_expected)] != old_expected):
                    raise ValueError(f'{target}: incompatible existing immutable forecast inventory')
                for native, (canonical, _) in FIELDS.items():
                    array = dict(metadata[native + '/.zarray'])
                    array['shape'] = [1, grid['nj'], grid['ni']]
                    attrs = dict(metadata[native + '/.zattrs'])
                    attrs.update(_ARRAY_DIMENSIONS=['time', 'y', 'x'], coordinates='time', spc_variable=native)
                    if (json.loads((target / canonical / '.zarray').read_text()) != array
                            or json.loads((target / canonical / '.zattrs').read_text()) != attrs):
                        raise ValueError(f'{target}: incompatible {native} metadata in existing immutable forecast')
                    if cache:
                        separator = metadata[native + '/.zarray'].get('dimension_separator', '.')
                        cache.seed(native + '/' + separator.join((str(index), '0', '0')),
                                   target / canonical / separator.join(('0', '0', '0')))
                published = target
                progress.update(index + 1, detail=f'F{lead:g} already published', force=True)
                continue
            def read_field(item):
                native, time_index = item
                array = metadata[native + '/.zarray']
                separator = array.get('dimension_separator', '.')
                key = native + '/' + separator.join((str(time_index), '0', '0'))
                payload = cache.get(key) if cache else read_bytes(origin, key)
                if not payload:
                    raise ValueError(f'Empty chunk: {key}')
                return native, payload

            chunks = {}
            missing = False
            futures = [executor.submit(read_field, (native, index)) for native in FIELDS]
            for future in futures:
                try:
                    native, payload = future.result()
                    chunks[native] = payload
                except FileNotFoundError:
                    missing = True
                except requests.HTTPError as exc:
                    if exc.response is None or exc.response.status_code != 404:
                        raise
                    missing = True
            if missing:
                LOG.info('%s F%g is not yet available', cycle, lead)
                progress.update(index + 1, detail=f'F{lead:g} pending', force=True)
                continue
            output = directory / ('.' + identity + f'-{index}.publishing')
            if output.exists():
                shutil.rmtree(output)
            output.mkdir()
            try:
                write_json(output / '.zgroup', {'zarr_format': 2})
                for native, (canonical, _) in FIELDS.items():
                    array = dict(metadata[native + '/.zarray'])
                    array['shape'] = [1, grid['nj'], grid['ni']]
                    attrs = dict(metadata[native + '/.zattrs'])
                    attrs.update(_ARRAY_DIMENSIONS=['time', 'y', 'x'], coordinates='time', spc_variable=native)
                    write_json(output / canonical / '.zarray', array)
                    write_json(output / canonical / '.zattrs', attrs)
                    separator = array.get('dimension_separator', '.')
                    chunk = output / canonical / separator.join(('0', '0', '0'))
                    chunk.parent.mkdir(parents=True, exist_ok=True)
                    if cache:
                        cache.link_to(native + '/' + separator.join((str(index), '0', '0')), chunk)
                    else:
                        chunk.write_bytes(chunks[native])
                keyword = 'zarr_format' if int(zarr.__version__.split('.')[0]) >= 3 else 'zarr_version'
                group = zarr.open_group(str(output), mode='a', **{keyword: 2})
                time_array = group.create_dataset('time', data=np.asarray([lead]), shape=(1,), dtype=leads.dtype, chunks=(1,))
                time_array.attrs.update({'_ARRAY_DIMENSIONS': ['time'], 'units': f'hours since {date:%Y-%m-%d %H:%M:%S}'})
                group.attrs.update(metadata['.zattrs'], **grid, cycle=cycle, init_time=cycle,
                    display_encoding='spc-native', wind_reference='grid')
                zarr.consolidate_metadata(str(output))
                write_json(output / 'webnmap.json', dict(cycle=cycle, lead_hours=[float(lead)],
                    expected_lead_hours=expected, grid=grid, config=config, products=products,
                    origin=str(origin), input_identity=identity, display_encoding='spc-native'))
                output.rename(target)
                telemetry.published(target)
                published = target
                progress.update(index + 1, detail=f'F{lead:g} published', force=True)
            finally:
                if output.exists():
                    shutil.rmtree(output)
    return published


def incomplete_recent_cycles(root, now):
    """Find incomplete local cycles in the same eight-cycle discovery window."""
    directory = Path(root) / 'spc_refs'
    start = now.replace(hour=now.hour // 6 * 6, minute=0, second=0, microsecond=0)
    recent = {(start - timedelta(hours=index * 6)).strftime('%Y%m%d%H') for index in range(8)}
    cycles = {}
    for path in directory.glob('*_f*.zarr'):
        manifest = json.loads((path / 'webnmap.json').read_text())
        cycle = manifest['cycle']
        if cycle not in recent:
            continue
        expected = set(manifest['expected_lead_hours'])
        entry = cycles.setdefault(cycle, {'expected': expected, 'available': set()})
        if not (entry['expected'] <= expected or expected <= entry['expected']):
            raise ValueError(f'{cycle}: inconsistent expected lead inventories in {path}')
        entry['expected'].update(expected)
        entry['available'].update(manifest['lead_hours'])
    pending = {cycle for cycle, item in cycles.items() if item['expected'] - item['available']}
    archive_directory = Path(root) / 'native_spc_refs'
    for path in archive_directory.glob('.*.partial'):
        marker = path / 'webnmap-archive.json'
        if marker.exists():
            cycle = json.loads(marker.read_text())['cycle']
            if cycle in recent:
                pending.add(cycle)
    for path in archive_directory.glob('*.zarr'):
        marker = path / 'webnmap-archive.json'
        if marker.exists():
            saved = json.loads(marker.read_text())
            if saved['cycle'] in recent and not saved.get('views_complete'):
                pending.add(saved['cycle'])
    return sorted(pending, reverse=True)


@telemetry.work
def main(argv=None):
    def request_interval(value):
        result = float(value)
        if not math.isfinite(result) or result < 0:
            raise argparse.ArgumentTypeError('request interval must be nonnegative and finite')
        return result

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cycle', default='latest', help='YYYYMMDDHH or latest (eight recent 6-hour cycles)')
    origin = parser.add_mutually_exclusive_group()
    origin.add_argument('--input', type=Path, help='Import an existing native SPC Zarr store; read cycle from its time array')
    origin.add_argument('--url', help='Explicit SPC Zarr store URL')
    parser.add_argument('--root', '--output-root', type=Path, default=default_root())
    parser.add_argument('--workers', type=int, choices=range(1, 33),
                        default=int(os.environ.get('WEBNMAP_INGEST_WORKERS', '4')))
    parser.add_argument('--request-interval', type=request_interval, default=0,
                        help='Minimum seconds between HTTP starts (default: 0); errors add adaptive pacing and shared cooldowns')
    parser.add_argument('--http-retries', type=int, choices=range(5), default=2,
                        help='Additional attempts for transient failures; waits at least 60s (default: 2)')
    parser.add_argument('--dry-run', action='store_true')
    parser.add_argument('--scheduled', action='store_true',
                        help='Gate latest-cycle ingestion on settled metadata and durable per-cycle completion state')
    parser.add_argument('--schedule-state-dir', type=Path,
                        help='Scheduler state/lock directory (default: ROOT/.spc-refs-schedule)')
    parser.add_argument('--archive-all', action='store_true',
                        help='Also build the full native archive for older display-only cycles (always enabled by --scheduled)')
    parser.add_argument('--no-guidance', dest='include_guidance', action='store_false', default=True,
                        help='Skip GREFS/REFSCT companion stores (included by default)')
    parser.add_argument('--guidance-only', action='store_true', help='Ingest only companion probabilities for an explicit --cycle')
    parser.add_argument('--guidance-input-root', type=Path, help='Local directory containing the four companion Zarr stores')
    publication = parser.add_mutually_exclusive_group()
    publication.add_argument('--incremental', dest='incremental', action='store_true', default=True,
                             help='Publish immutable forecast hours as their chunks arrive (default)')
    publication.add_argument('--complete', dest='incremental', action='store_false',
                             help='Publish only after all native forecast hours are downloaded')
    add_progress_arguments(parser)
    args = parser.parse_args(argv)
    if args.guidance_only and (args.cycle == 'latest' or args.scheduled or not args.include_guidance or args.input or args.url):
        parser.error('--guidance-only requires an explicit --cycle and no --input, --url, --scheduled or --no-guidance')
    if args.scheduled and (args.cycle != 'latest' or args.input or args.url):
        parser.error('--scheduled requires --cycle latest without --input or --url')
    configure_logging(args)
    expected = None if args.cycle == 'latest' else args.cycle
    try:
        CLIENT.configure(args.root, interval=args.request_interval, retries=args.http_retries, dry_run=args.dry_run)
        LOG.info('SPC HTTP policy: workers=%d request_interval=%.1fs retries=%d minimum_retry_wait=60s',
                 args.workers, args.request_interval, args.http_retries)
        if args.guidance_only:
            from .spc_refs_guidance import sync_cycle
            remaining = CLIENT.gate.cooldown_remaining()
            if remaining and not args.dry_run:
                reason = f'SPC HTTP cooldown is active; retry companion ingestion after {round(remaining)} seconds'
                telemetry.report(outcome='waiting', waiting_reason=reason)
                LOG.warning('%s', reason)
                return 75
            result = sync_cycle(args.cycle, args.root, workers=args.workers,
                                input_root=args.guidance_input_root, dry_run=args.dry_run, force=True)
            print(json.dumps(result))
            if any(item['status'] == 'failed' for item in result):
                return 1
            if any(item['status'] == 'not_ready' for item in result):
                telemetry.report(outcome='waiting', waiting_reason='Some SPC probability companion stores are not ready; see per-family log diagnostics')
                return 75
            return 0
        if args.scheduled:
            from .spc_refs_schedule import run_scheduled
            result = run_scheduled(args)
            print(json.dumps(result))
            return 2 if any(item['status'] == 'revision_pending' for item in result) else 0
        if expected:
            datetime.strptime(expected, '%Y%m%d%H')
        selected = args.input or args.url
        if selected is None:
            if expected:
                selected = cycle_url(expected)
            else:
                now = datetime.now(timezone.utc)
                start = now.replace(hour=now.hour // 6 * 6, minute=0, second=0, microsecond=0)
                for index in range(8):
                    candidate = cycle_url((start - timedelta(hours=index * 6)).strftime('%Y%m%d%H'))
                    try:
                        with Stage(LOG, f'Probe SPC cycle {(start - timedelta(hours=index * 6)):%Y%m%d%H}'):
                            read_bytes(candidate, '.zmetadata')
                    except requests.HTTPError as exc:
                        if exc.response.status_code == 404:
                            continue
                        raise
                    selected = candidate
                    break
                if selected is None:
                    raise ValueError('No recent SPC REFS store found; use --cycle or --url')
        result = publish(selected, args.root, workers=args.workers, expected_cycle=expected,
                         dry_run=args.dry_run, incremental=args.incremental, archive_all=args.archive_all)
        print(json.dumps(result) if isinstance(result, dict) else result)
        if args.include_guidance and (args.guidance_input_root or not (args.input or args.url)):
            from .spc_refs_guidance import sync_cycle
            matched = re.search(r'refs-spc_(\d{8})_(\d{2})00', str(selected))
            current = result.stem.split('_f')[0] if not args.dry_run else expected or (
                matched.group(1) + matched.group(2) if matched and not args.input else None)
            if current:
                guidance = sync_cycle(current, args.root, workers=args.workers,
                    input_root=args.guidance_input_root, dry_run=args.dry_run)
                print(json.dumps({'cycle': current, 'guidance': guidance}))
                if any(item['status'] == 'failed' for item in guidance):
                    return 1
        if args.incremental and not args.dry_run and args.cycle == 'latest' and not (args.input or args.url):
            current = result.stem.split('_f')[0]
            for pending in incomplete_recent_cycles(args.root, datetime.now(timezone.utc)):
                if pending == current:
                    continue
                try:
                    path = publish(cycle_url(pending), args.root, workers=args.workers,
                                   expected_cycle=pending, incremental=True, archive_all=args.archive_all)
                except requests.HTTPError as exc:
                    if exc.response is None or exc.response.status_code != 404:
                        raise
                    LOG.warning('%s: source is no longer available', pending)
                    continue
                print(path)
    except (OSError, ValueError, KeyError, requests.RequestException) as exc:
        LOG.error('%s', exc)
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
