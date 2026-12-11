"""Bound filesystem scans without occupying the API event loop.

Database coroutines stay on their owning loop. Only synchronous filesystem
operations enter this pool; each source serializes its mutable inventory state.
"""
import asyncio
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from contextvars import ContextVar
import os
import threading
import time

WORKERS = max(1, int(os.getenv('WEBNMAP_INVENTORY_WORKERS', '4')))
_pool = ThreadPoolExecutor(max_workers=WORKERS, thread_name_prefix='inventory')
_background_pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix='status-inventory')
background_inventory = ContextVar('background_inventory', default=False)
_guard = threading.Lock()
_recent = OrderedDict()
_activity = threading.local()


def current_inventory_operation():
    return getattr(_activity, 'operation', None)


async def run_inventory_io(source, operation, *args, **kwargs):
    with _guard:
        lock = getattr(source, '_inventory_io_lock', None)
        if lock is None:
            lock = source._inventory_io_lock = threading.RLock()
    queued = time.perf_counter()

    def run():
        with lock:
            started = time.perf_counter()
            previous_activity = current_inventory_operation()
            _activity.operation = {'source': source.source_id, 'operation': operation.__name__,
                'pool': 'background' if use_background else 'foreground'}
            try:
                return operation(*args, **kwargs)
            finally:
                _activity.operation = previous_activity
                duration = (time.perf_counter() - started) * 1000
                key = (source.source_id, operation.__name__)
                with _guard:
                    previous = _recent.get(key, {})
                    _recent[key] = {'source': source.source_id, 'operation': operation.__name__,
                        'timestamp': time.time(), 'duration_ms': round(duration, 3),
                        'queue_ms': round((started - queued) * 1000, 3),
                        'maximum_ms': max(previous.get('maximum_ms', 0), round(duration, 3))}
                    _recent.move_to_end(key)
                    while len(_recent) > 256:
                        _recent.popitem(last=False)

    use_background = background_inventory.get()
    pool = _background_pool if use_background else _pool
    return await asyncio.get_running_loop().run_in_executor(pool, run)


def inventory_scan_snapshot():
    with _guard:
        scans = [dict(value) for value in _recent.values()]
    return {'workers': WORKERS, 'background_workers': 2,
        'recent': sorted(scans, key=lambda row: row['duration_ms'], reverse=True)}
