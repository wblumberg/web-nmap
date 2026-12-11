"""Raster event application must match full enumeration without rescan races."""
import asyncio
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch

from backend.api.sources.types.raster_source import RasterSource


class IncrementalInventoryTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.source = RasterSource('INCREMENTAL', 'Raster', self.root, '*.zarr',
            r'data_(?P<year>\d{4})(?P<month>\d{2})(?P<day>\d{2})_(?P<hour>\d{2})(?P<minute>\d{2})\.zarr')
        self.source.incremental_inventory = True
        self.source._inventory_watch_active = True
        self.first = self.root/'data_20261130_0100.zarr'
        self.first.mkdir()

    async def flush(self):
        task = self.source._inventory_snapshot.task
        if task is not None:
            await asyncio.shield(task)

    async def test_publish_replace_late_arrival_and_delete_without_full_scan(self):
        with patch.object(self.source, '_list_times_sync', wraps=self.source._list_times_sync) as scan:
            await self.source.list_times()
            newer = self.root/'data_20261130_0300.zarr'; newer.mkdir()
            late = self.root/'data_20261130_0200.zarr'; late.mkdir()
            self.source.inventory_event(newer)
            self.source.inventory_event(late)
            self.source.inventory_event(newer)  # Duplicate publication coalesces.
            await self.flush()
            rows = await self.source.list_times()
            self.assertEqual([r.key for r in rows], ['20261130_0300','20261130_0200','20261130_0100'])
            self.source.inventory_event(newer)
            await self.flush()
            self.assertEqual(len(await self.source.list_times()), 3)
            self.first.rmdir()
            self.source.inventory_event(self.first, removed=True)
            await self.flush()
            self.assertIsNone(await self.source.get_path('20261130_0100'))
            self.assertEqual(scan.call_count, 1)
            self.assertEqual(self.source.inventory_snapshot_status()['incremental_updates'], 4)
            self.assertEqual(await self.source.get_path('20261130_0200'), late)

    async def test_missed_event_reconciles_on_schedule_and_unwatched_source_checks_immediately(self):
        await self.source.list_times()
        newer = self.root/'data_20261130_0300.zarr'; newer.mkdir()
        self.assertEqual(len(await self.source.list_times()), 1)
        with patch('backend.api.sources.types.inventory_snapshot.RECONCILE_SECONDS', 0):
            self.assertEqual(len(await self.source.list_times()), 2)
        self.source._inventory_watch_active = False
        (self.root/'data_20261130_0400.zarr').mkdir()
        self.assertEqual(len(await self.source.list_times()), 3)

    async def test_event_arriving_during_cold_scan_is_replayed(self):
        entered, release = threading.Event(), threading.Event()
        original = self.source._list_times_sync
        def scan(*args):
            rows = original(*args)
            entered.set(); release.wait(2)
            return rows
        with patch.object(self.source, '_list_times_sync', side_effect=scan) as work:
            loading = asyncio.create_task(self.source.list_times())
            try:
                async with asyncio.timeout(1):
                    while not entered.is_set(): await asyncio.sleep(.005)
                newer = self.root/'data_20261130_0300.zarr'; newer.mkdir()
                self.source.inventory_event(newer)
                release.set()
                rows = await loading
                self.assertEqual([r.key for r in rows], ['20261130_0300','20261130_0100'])
                self.assertEqual(work.call_count, 1)
            finally:
                release.set()
                await asyncio.gather(loading, return_exceptions=True)

    async def test_explicit_invalidation_rebuilds_and_outside_events_are_ignored(self):
        await self.source.list_times()
        self.source.inventory_event(self.root.parent/'data_20261130_0400.zarr')
        self.assertEqual(self.source.inventory_snapshot_status()['pending_events'], 0)
        self.source.invalidate_inventory()
        await self.source.list_times()
        self.assertEqual(self.source.inventory_snapshot_status()['scans'], 2)

    async def test_minute_key_collision_matches_full_scan_resolution(self):
        source = RasterSource('COLLISION', 'Minute keys', self.root, 'fine_*.zarr',
            r'fine_(?P<year>\d{4})(?P<month>\d{2})(?P<day>\d{2})_(?P<hour>\d{2})(?P<minute>\d{2})(?P<second>\d{2})\.zarr')
        source.incremental_inventory = source._inventory_watch_active = True
        first = self.root/'fine_20261130_010000.zarr'; first.mkdir()
        await source.list_times()
        next_file = self.root/'fine_20261130_010030.zarr'; next_file.mkdir()
        source.inventory_event(next_file)
        await source._inventory_snapshot.task
        self.assertEqual(await source.get_path('20261130_0100'), first)
        first.rmdir(); source.inventory_event(first, removed=True)
        await source._inventory_snapshot.task
        self.assertEqual(await source.get_path('20261130_0100'), next_file)
        self.assertEqual(len(await source.list_times()), 1)

    async def test_watcher_ready_emission_and_deletion_drive_incremental_updates(self):
        from types import SimpleNamespace
        from backend.api import watcher
        from watchdog.events import DirDeletedEvent
        await self.source.list_times()
        next_file = self.root/'data_20261130_0300.zarr'; next_file.mkdir()
        loop = SimpleNamespace(call_soon_threadsafe=lambda callback,*args: callback(*args))
        handler = watcher.NewFileHandler(self.source.source_id, self.source)
        with patch.object(watcher, '_loop', loop), patch.object(watcher, '_client_queues', []):
            handler._emit(next_file, self.source._extract_time(next_file.name))
            await self.flush()
            self.assertIsNotNone(await self.source.get_path('20261130_0300'))
            next_file.rmdir()
            handler.on_deleted(DirDeletedEvent(str(next_file)))
            await self.flush()
            self.assertIsNone(await self.source.get_path('20261130_0300'))
        self.assertEqual(self.source.inventory_snapshot_status()['scans'], 1)

    async def test_failed_delta_retains_snapshot_and_retries_pending_events_after_backoff(self):
        await self.source.list_times()
        newer = self.root/'data_20261130_0300.zarr'; newer.mkdir()
        with patch.object(self.source, '_inventory_entry', side_effect=OSError('temporarily busy')):
            self.source.inventory_event(newer)
            await asyncio.gather(self.source._inventory_snapshot.task, return_exceptions=True)
        state = self.source._inventory_snapshot
        failed_task = state.task
        self.assertEqual(len(state.rows), 1)
        self.assertEqual(len(state.pending), 1)
        self.assertIn('temporarily busy', state.error)
        next_file = self.root/'data_20261130_0400.zarr'; next_file.mkdir()
        self.source.inventory_event(next_file)
        self.assertIs(state.task, failed_task)
        self.assertEqual(len(await self.source.list_times()), 1)
        state.next_retry = 0
        self.assertEqual(len(await self.source.list_times()), 3)
        self.assertEqual(state.scans, 1)
        self.assertEqual(state.pending, {})
        self.assertIsNone(state.error)
