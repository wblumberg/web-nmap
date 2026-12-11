"""One immutable filesystem inventory per source, shared by all query shapes."""
from __future__ import annotations

import asyncio
from bisect import bisect_left, bisect_right
from fnmatch import fnmatchcase
import os
from pathlib import Path
import threading
import time
import weakref

from .inventory_io import background_inventory, run_inventory_io

TTL_SECONDS = float(os.getenv('WEBNMAP_INVENTORY_SNAPSHOT_SECONDS', '30'))
RECONCILE_SECONDS = float(os.getenv('WEBNMAP_INVENTORY_RECONCILE_SECONDS', '300'))
_states = weakref.WeakSet()
_states_lock = threading.Lock()


class InventorySnapshot:
    def __init__(self, source_id):
        self.source_id = source_id
        self.rows = None
        self.times = ()
        self.signature = None
        self.validated_at = 0.0
        self.updated_at = None
        self.task = None
        self.probe = None
        self.revision = 0
        self.published_revision = -1
        self.error = None
        self.hits = 0
        self.scans = 0
        self.checks = 0
        self.next_retry = 0.0
        self.last_full_scan = 0.0
        self.by_name = {}
        self.pending = {}
        self.incremental_updates = 0
        self.incremental_batches = 0
        self.watcher_active = False
        with _states_lock:
            _states.add(self)

    def status(self):
        return {'source': self.source_id, 'entries': len(self.rows or ()),
            'ready': self.rows is not None, 'updated_at': self.updated_at,
            'validation_age_seconds': round(time.monotonic() - self.validated_at, 1) if self.validated_at else None,
            'refreshing': self.task is not None and not self.task.done(),
            'invalidated': self.revision != self.published_revision,
            'hits': self.hits, 'scans': self.scans, 'signature_checks': self.checks,
            'incremental_updates': self.incremental_updates,
            'incremental_batches': self.incremental_batches, 'pending_events': len(self.pending),
            'watcher_active': self.watcher_active,
            'full_scan_age_seconds': round(time.monotonic() - self.last_full_scan, 1) if self.last_full_scan else None,
            'error': self.error}


def _state(source):
    state = getattr(source, '_inventory_snapshot', None)
    if state is None:
        state = source._inventory_snapshot = InventorySnapshot(source.source_id)
    return state


def _signature(source):
    directories = getattr(source, 'watch_directories', (source._data_dir,))
    result = []
    for path in directories:
        try:
            stat = path.stat()
            result.append((str(path), stat.st_mtime_ns, stat.st_ino))
        except FileNotFoundError:
            result.append((str(path), None, None))
    return tuple(result)


def invalidate_inventory(source):
    # Called on the API loop by the publication watcher. Do not discard the
    # usable snapshot while its replacement is being built.
    state = getattr(source, '_inventory_snapshot', None)
    if state is not None:
        state.revision += 1


def _incremental(source, state):
    state.watcher_active = bool(getattr(source, '_inventory_watch_active', False))
    return getattr(source, 'incremental_inventory', False) and state.watcher_active


def notify_inventory_event(source, path, removed=False):
    """Coalesce ready-store events on the API loop; retain events during scans."""
    state = getattr(source, '_inventory_snapshot', None)
    if state is None:
        return  # The first full scan will discover this entry.
    path = Path(path)
    if path.parent.absolute() != source._data_dir.absolute() or not fnmatchcase(path.name, source._glob):
        return
    state.pending[path.name] = bool(removed)
    if len(state.pending) > 512:
        state.pending.clear()
        state.revision += 1  # Event burst: one full reconciliation instead.
    if time.monotonic() >= state.next_retry:
        _start_refresh(source, state)


def _apply_events(source, state, events):
    """Copy references and bisect changed rows; no full sort or directory scan."""
    rows, times, by_name = list(state.rows), list(state.times), dict(state.by_name)
    affected = set()
    for name, removed in events.items():
        old = by_name.pop(name, None)
        if old is not None:
            affected.add(old.key)
            i = bisect_left(times, old.valid_time.timestamp())
            while i < len(rows) and times[i] == old.valid_time.timestamp():
                if rows[i].path == old.path:
                    del rows[i]; del times[i]
                    break
                i += 1
        new = None if removed else source._inventory_entry(name)
        if new is not None:
            affected.add(new.key)
            by_name[name] = new
            stamp = new.valid_time.timestamp()
            i = bisect_right(times, stamp)
            rows.insert(i, new); times.insert(i, stamp)
    cache = dict(source._cache)
    for key in affected:
        cache.pop(key, None)
    # Preserve full-scan resolution if legacy minute keys have multiple files:
    # reverse filename traversal leaves the lexically smallest candidate last.
    selected = {}
    for name, row in by_name.items():
        if row.key in affected and (row.key not in selected or name < selected[row.key][0]):
            selected[row.key] = (name, row.path)
    cache.update({key: value[1] for key, value in selected.items()})
    source._cache = cache
    return tuple(rows), tuple(times), by_name


def _start_refresh(source, state, *, force=False):
    if state.task is not None and not state.task.done():
        return state.task

    async def refresh():
        revision = state.revision
        try:
            signature = await asyncio.to_thread(_signature, source)
            state.checks += 1
            incremental = _incremental(source, state)
            reconcile = incremental and signature != state.signature and time.monotonic() - state.last_full_scan >= RECONCILE_SECONDS
            full_scan = (force or state.rows is None or revision != state.published_revision or reconcile or
                (signature != state.signature and not incremental))
            if full_scan:
                def scan_inventory_snapshot():
                    rows = source._list_times_sync(None, None, None, None)
                    # Build the timestamp index in the same worker. Reversing
                    # before sorting preserves existing ordering of ties.
                    rows = tuple(sorted(reversed(rows), key=lambda row: row.valid_time))
                    return rows, tuple(row.valid_time.timestamp() for row in rows), {os.path.basename(row.path): row for row in rows}
                rows, times, by_name = await run_inventory_io(source, scan_inventory_snapshot)
                state.rows, state.times, state.by_name = rows, times, by_name
                state.signature = signature
                state.updated_at = time.time()
                state.scans += 1
                state.last_full_scan = time.monotonic()
            while state.pending:
                events, state.pending = state.pending, {}
                try:
                    rows, times, by_name = await run_inventory_io(source, _apply_events, source, state, events)
                except BaseException:
                    state.pending = {**events, **state.pending}
                    raise
                state.rows, state.times, state.by_name = rows, times, by_name
                state.updated_at = time.time()
                state.incremental_updates += len(events)
                state.incremental_batches += 1
            state.validated_at = time.monotonic()
            state.published_revision = revision
            state.error = None
        except Exception as exc:
            state.error = f'{type(exc).__name__}: {exc}'
            state.next_retry = time.monotonic() + 5
            raise

    state.task = asyncio.create_task(refresh(), name=f'inventory-{source.source_id}')
    # A stale snapshot caller does not await refresh. Always consume errors;
    # retain the last good rows and expose the failure in diagnostics/status.
    state.task.add_done_callback(lambda task: None if task.cancelled() else task.exception())
    return state.task


async def list_snapshot_times(source, after=None, before=None, limit=200, params=None, *, refresh=False):
    state = _state(source)
    incremental = _incremental(source, state)
    if state.rows is None or refresh:
        await asyncio.shield(_start_refresh(source, state, force=refresh))
    elif background_inventory.get():
        # Health checks read the shared snapshot and validate expired indices
        # in the background. They never force another full directory scan.
        if time.monotonic() >= state.next_retry and (
                state.pending or time.monotonic() - state.validated_at >= TTL_SECONDS or state.revision != state.published_revision):
            _start_refresh(source, state)
    else:
        # A coalesced off-loop directory stat catches publication/removal even
        # when watchdog missed an event. No directory traversal on warm reads.
        if state.probe is None or state.probe.done():
            state.checks += 1
            state.probe = asyncio.create_task(asyncio.to_thread(_signature, source))
            state.probe.add_done_callback(lambda task: None if task.cancelled() else task.exception())
        signature = await asyncio.shield(state.probe)
        reconcile = incremental and signature != state.signature and time.monotonic() - state.last_full_scan >= RECONCILE_SECONDS
        if state.pending or reconcile or state.revision != state.published_revision or (signature != state.signature and not incremental):
            if time.monotonic() >= state.next_retry:
                try:
                    await asyncio.shield(_start_refresh(source, state))
                except Exception:
                    pass  # Keep the last complete snapshot; diagnostics exposes the error.
        elif time.monotonic() - state.validated_at >= TTL_SECONDS:
            state.validated_at = time.monotonic()
    state.hits += 1
    rows, times = state.rows, state.times
    lo = bisect_left(times, after.timestamp()) if after is not None else 0
    hi = bisect_right(times, before.timestamp()) if before is not None else len(rows)
    if limit is not None:
        lo = max(lo, hi - max(0, limit))
    return list(reversed(rows[lo:hi]))


def inventory_snapshot_status(source):
    state = getattr(source, '_inventory_snapshot', None)
    return state.status() if state else None


def inventory_snapshots():
    with _states_lock:
        return [state.status() for state in _states]


def invalidate_snapshots(source_id=None):
    with _states_lock:
        for state in _states:
            if source_id is None or state.source_id == source_id:
                state.revision += 1


async def stop_inventory_refreshes():
    with _states_lock:
        states = list(_states)
    loop = asyncio.get_running_loop()
    tasks = [task for state in states for task in (state.task, state.probe)
        if task is not None and not task.done() and task.get_loop() is loop]
    for task in tasks:
        task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)
