"""Bounded, coalesced grid-descriptor reads, entirely off the API loop."""
import asyncio
from collections import OrderedDict
from pathlib import Path
import threading
import time

_MAX_ENTRIES = 128
_TTL_SECONDS = 300
_cache = OrderedDict()
_lock = threading.Lock()
_inflight = {}
_hits = _misses = 0


def _load(path, loader):
    global _hits, _misses
    path = Path(path).resolve()
    # New immutable stores get distinct keys. Metadata rewrites in legacy
    # stores invalidate immediately; TTL also bounds untracked child changes.
    signature = []
    for name in ('.zattrs', '.zgroup', '.zmetadata', 'zarr.json', 'webnmap.json'):
        try:
            stat = (path / name).stat()
            signature.append((name, stat.st_mtime_ns, stat.st_size, stat.st_ino))
        except FileNotFoundError:
            signature.append((name, None))
    key = (path, type(getattr(loader, '__self__', None)))
    signature = tuple(signature)
    with _lock:
        entry = _cache.get(key)
        if entry and entry[0] == signature and entry[1] > time.monotonic():
            _hits += 1
            _cache.move_to_end(key)
            return entry[2]
        _misses += 1
    result = loader(path)
    with _lock:
        _cache[key] = (signature, time.monotonic() + _TTL_SECONDS, result)
        _cache.move_to_end(key)
        while len(_cache) > _MAX_ENTRIES:
            _cache.popitem(last=False)
    return result


async def read_grid_metadata(path, loader):
    # Keep ownership with the task, not its first HTTP caller: disconnects and
    # timeouts must not cancel another client's read or cause duplicate loads.
    key = (asyncio.get_running_loop(), str(Path(path).absolute()), type(getattr(loader, '__self__', None)))
    task = _inflight.get(key)
    if task is None:
        async def read():
            try:
                return await asyncio.to_thread(_load, path, loader)
            finally:
                _inflight.pop(key, None)
        task = _inflight[key] = asyncio.create_task(read())
        task.add_done_callback(lambda done: None if done.cancelled() else done.exception())
    return await asyncio.shield(task)


def grid_metadata_snapshot():
    with _lock:
        return {'entries': len(_cache), 'capacity': _MAX_ENTRIES, 'hits': _hits, 'misses': _misses}
