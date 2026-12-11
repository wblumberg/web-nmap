"""Resume, validate and publish the small probabilistic REFS companion stores."""
from datetime import datetime, timedelta, timezone
import hashlib
import json
import logging
from pathlib import Path
import shutil

import numpy as np
import requests

from backend.weather_definitions.spc_refs_guidance import GUIDANCE, dataset_id, expected_leads
from backend.ingest_pipelines.common import telemetry
from .spc_chunks import ChunkCache

LOG = logging.getLogger(__name__)


class NotReady(ValueError):
    pass


def store_url(family, cycle):
    from .spc_refs import BASE_URL
    date = datetime.strptime(cycle, '%Y%m%d%H')
    return f'{BASE_URL}/{date:%Y/%m/%d}/{family}_{date:%Y%m%d_%H}00.zarr/'


def state_path(root, cycle):
    return Path(root) / '.spc-refs-guidance' / (cycle + '.json')


def load_state(root, cycle):
    path = state_path(root, cycle)
    return json.loads(path.read_text()) if path.exists() else {}


def due(root, cycle, now):
    state = load_state(root, cycle)
    return any(state.get(family, {}).get('next_check', 0) <= now.timestamp() for family in GUIDANCE)


def validate_metadata(metadata, family, cycle):
    from . import spc_refs as ingest
    names = ingest.native_arrays(metadata)
    grid = ingest.native_grid(metadata['.zattrs'])
    leads = expected_leads(family, cycle)
    for name in GUIDANCE[family]['fields']:
        if name not in names:
            raise NotReady(f'{family}: missing {name} metadata')
        array, attrs = metadata[name + '/.zarray'], metadata.get(name + '/.zattrs', {})
        if array['shape'] != [len(leads), grid['nj'], grid['ni']]:
            raise NotReady(f'{family}/{name}: expected {len(leads)} periods on the declared grid')
        if (array['chunks'] != [1, grid['nj'], grid['ni']] or array.get('order') != 'C'
                or np.dtype(array['dtype']).kind != 'f' or attrs.get('units') != 'percent'
                or attrs.get('_ARRAY_DIMENSIONS') != ['valid_time', 'y', 'x']):
            raise ValueError(f'{family}/{name}: unsupported probability units, dtype, dimensions or chunk layout')
    displayable = ingest.native_axis_fields(metadata, 'valid_time', grid, False)
    if not set(GUIDANCE[family]['fields']) <= set(displayable):
        raise ValueError(f'{family}: probability codecs are not displayable')
    for name in ('step', 'valid_time'):
        if metadata.get(name + '/.zarray', {}).get('shape') != [len(leads)]:
            raise NotReady(f'{family}: incomplete {name} coordinate')
    if metadata.get('time/.zarray', {}).get('shape') != []:
        raise ValueError(f'{family}: initialization must be a scalar')
    return grid


def validate_coordinates(store, family, cycle):
    date = datetime.strptime(cycle, '%Y%m%d%H').replace(tzinfo=timezone.utc)
    if store['time'].attrs.get('units') != 'seconds since 1970-01-01' or float(store['time'][()]) != date.timestamp():
        raise ValueError(f'{family}: initialization disagrees with requested cycle {cycle}')
    if (store['step'].attrs.get('units') != 'hours'
            or store['valid_time'].attrs.get('units') != 'seconds since 1970-01-01'):
        raise ValueError(f'{family}: unexpected forecast time units')
    leads = np.asarray(store['step'][:], dtype=float)
    valid = np.asarray(store['valid_time'][:], dtype=float)
    expected = np.asarray(expected_leads(family, cycle))
    if not np.array_equal(leads, expected) or not np.array_equal(valid, date.timestamp() + expected * 3600):
        raise ValueError(f'{family}: forecast steps and valid times disagree with the native periods')


@telemetry.work
def publish(family, cycle, root, *, workers=4, origin=None):
    import zarr
    from . import spc_refs as ingest
    origin = origin if origin is not None else store_url(family, cycle)
    raw, metadata = ingest.read_metadata(origin)
    validate_metadata(metadata, family, cycle)
    root = Path(root) / 'guidance' / family
    target = root / 'native_spc_refs' / (cycle + '.zarr')
    identity = hashlib.sha256(str(origin).encode() + raw).hexdigest()
    cache_root = root / '.chunks' / identity
    cache = ChunkCache(cache_root, origin, ingest.read_bytes)
    if target.exists():
        saved = json.loads((target / 'webnmap-archive.json').read_text())
        if saved['input_identity'] != identity:
            raise ValueError(f'{family}/{cycle}: provider metadata changed; immutable archive preserved; inspect in a separate root')
        coordinates = target
    else:
        cache_root.mkdir(parents=True, exist_ok=True)
        for key, value in metadata.items():
            ingest.write_json(cache_root / key, value)
        for name in ('time', 'step', 'valid_time'):
            for key in ingest.chunk_keys(name, metadata[name + '/.zarray']):
                if not cache.get(key):
                    raise NotReady(f'{family}: empty {key}')
        coordinates = cache_root
    validate_coordinates(zarr.open_group(str(coordinates), mode='r'), family, cycle)
    def validate_probabilities(path):
        store = zarr.open_group(str(path), mode='r')
        for name in GUIDANCE[family]['fields']:
            for index in range(store[name].shape[0]):
                try:
                    values = np.asarray(store[name][index])
                    if np.isinf(values).any() or ((values < 0) | (values > 100)).any():
                        raise ValueError('probabilities outside 0..100 percent')
                except Exception as exc:
                    if path.name.startswith('.'):
                        separator = metadata[name + '/.zarray'].get('dimension_separator', '.')
                        key = name + '/' + separator.join((str(index), '0', '0'))
                        (path / key).unlink(missing_ok=True)
                        cache.path(key).unlink(missing_ok=True)
                    raise ValueError(f'{family}/{name} F{expected_leads(family, cycle)[index]}: {exc}') from exc
    ingest.prepare_native_archive(origin, root, cycle, raw)
    archive = ingest.archive_native(origin, root, cycle, raw, metadata, workers, cache=cache,
                                    publish_views=False, validate_archive=validate_probabilities)
    if archive.suffix != '.zarr':
        raise NotReady(f'{family}/{cycle}: native archive still has missing chunks')
    marker = archive / 'webnmap-archive.json'
    saved = json.loads(marker.read_text())
    if not saved.get('views_complete'):
        ingest.publish_native_views(archive, root, cycle, metadata, field_prefix=family + '_',
            product_attrs={'spc_product_family': family, 'forecast_window_hours': GUIDANCE[family]['hours']},
            dataset_id=dataset_id(family))
        ingest.write_archive_manifest(marker, {**saved, 'views_complete': True})
    if cache_root.exists():
        shutil.rmtree(cache_root)  # Published chunks are independent hard links.
    return archive


def sync_cycle(cycle, root, *, workers=4, now=None, input_root=None, dry_run=False, force=False):
    from . import spc_refs as ingest
    now = now or datetime.now(timezone.utc)
    state = load_state(root, cycle)
    result = []
    for family in GUIDANCE:
        previous = state.get(family, {})
        if not force and not dry_run and previous.get('next_check', 0) > now.timestamp():
            continue
        date = datetime.strptime(cycle, '%Y%m%d%H')
        origin = Path(input_root) / f'{family}_{date:%Y%m%d_%H}00.zarr' if input_root is not None else store_url(family, cycle)
        if dry_run:
            result.append({'family': family, 'cycle': cycle, 'origin': str(origin), 'status': 'planned'})
            continue
        retry = timedelta(minutes=15) if now - date.replace(tzinfo=timezone.utc) < timedelta(hours=4, minutes=30) else timedelta(hours=1)
        item = {'cycle': cycle, 'checked_at': now.isoformat(), 'next_check': (now + retry).timestamp()}
        try:
            archive = publish(family, cycle, root, workers=workers, origin=origin)
            item.update(status='complete', archive=str(archive), next_check=(now + timedelta(hours=6)).timestamp())
        except (NotReady, FileNotFoundError) as exc:
            item.update(status='not_ready', reason=str(exc))
        except requests.HTTPError as exc:
            if exc.response is None or exc.response.status_code != 404:
                item.update(status='failed', error=str(exc), next_check=(now + timedelta(hours=1)).timestamp())
                state[family] = item
                path = state_path(root, cycle)
                path.parent.mkdir(parents=True, exist_ok=True)
                ingest.write_archive_manifest(path, state)
                raise  # Shared 403/429/gateway cooldown must stop sibling requests.
            item.update(status='not_ready', reason='SPC has not published this companion store')
        except (OSError, ValueError, KeyError) as exc:
            item.update(status='failed', error=str(exc), next_check=(now + timedelta(hours=1)).timestamp())
        state[family] = item
        path = state_path(root, cycle)
        path.parent.mkdir(parents=True, exist_ok=True)
        ingest.write_archive_manifest(path, state)
        LOG.log(logging.ERROR if item['status'] == 'failed' else logging.INFO, '%s %s: %s%s',
                cycle, family, item['status'], ': ' + item.get('reason', item.get('error', '')) if item.get('reason') or item.get('error') else '')
        result.append({'family': family, **item})
    return result
