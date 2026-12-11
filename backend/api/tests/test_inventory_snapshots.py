"""Shared index consistency, publication and concurrent request regressions."""
import asyncio
from datetime import datetime, timezone
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch

from backend.api.sources.types.raster_source import RasterSource
from backend.api.sources.types.inventory_io import background_inventory
from backend.api.services.catalog_inventory import list_times_cached, most_recent_cached
from backend.api.services.dataset_status import _latest_for_status


class InventorySnapshotTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.source = RasterSource('SNAPSHOT', 'Snapshot', self.root, '*.zarr',
            r'data_(?P<year>\d{4})(?P<month>\d{2})(?P<day>\d{2})_(?P<hour>\d{2})(?P<minute>\d{2})\.zarr')
        for hour in range(5):
            (self.root / f'data_20261130_{hour:02}00.zarr').mkdir()

    async def test_latest_windows_status_and_paths_share_one_complete_scan(self):
        with patch.object(self.source, '_list_times_sync', wraps=self.source._list_times_sync) as scan:
            rows = await asyncio.gather(*(list_times_cached(self.source, limit=limit) for limit in [1,2,3,4,5]*6))
            self.assertEqual([len(row) for row in rows], [1,2,3,4,5]*6)
            self.assertEqual(scan.call_count, 1)
            oldest = self.root/'data_20261130_0000.zarr'
            self.assertEqual(await self.source.get_path('20261130_0000'), oldest)
            latest = await most_recent_cached(self.source)
            self.assertEqual(latest.key, '20261130_0400')
            self.assertEqual(self.source.inventory_snapshot_status()['signature_checks'], 2)
            self.assertEqual((await _latest_for_status(self.source)).key, latest.key)
            subset = await self.source.list_times(after=datetime(2026,11,30,1,tzinfo=timezone.utc),
                before=datetime(2026,11,30,3,tzinfo=timezone.utc))
            self.assertEqual([row.key for row in subset], ['20261130_0300','20261130_0200','20261130_0100'])
            self.assertEqual(scan.call_count, 1)
            self.assertEqual(await self.source.list_times(limit=0), [])

    async def test_publication_and_removal_refresh_without_losing_other_keys(self):
        await self.source.list_times(limit=1)
        (self.root/'data_20261130_0500.zarr').mkdir()
        self.assertEqual((await self.source.most_recent()).key, '20261130_0500')
        (self.root/'data_20261130_0000.zarr').rmdir()
        self.assertEqual(len(await self.source.list_times()), 5)
        self.assertIsNone(await self.source.get_path('20261130_0000'))
        self.assertIsNotNone(await self.source.get_path('20261130_0100'))

    async def test_cancelled_cold_caller_does_not_cancel_shared_scan(self):
        entered, release = threading.Event(), threading.Event()
        original = self.source._list_times_sync
        def scan(*args):
            entered.set(); release.wait(2)
            return original(*args)
        with patch.object(self.source, '_list_times_sync', side_effect=scan) as work:
            first = asyncio.create_task(self.source.list_times(limit=1))
            try:
                async with asyncio.timeout(1):
                    while not entered.is_set(): await asyncio.sleep(.005)
                second = asyncio.create_task(self.source.list_times(limit=5))
                first.cancel()
                await asyncio.gather(first, return_exceptions=True)
                release.set()
                self.assertEqual(len(await second), 5)
                self.assertEqual(work.call_count, 1)
            finally:
                release.set()
                await asyncio.gather(first, return_exceptions=True)

    async def test_status_uses_warm_snapshot_without_signature_io(self):
        await self.source.list_times()
        with patch('backend.api.sources.types.inventory_snapshot._signature', side_effect=AssertionError('unexpected I/O')):
            self.assertIsNotNone(await _latest_for_status(self.source))

    async def test_background_failure_retains_snapshot_and_exposes_error(self):
        expected = await self.source.list_times()
        self.source.invalidate_inventory()
        token = background_inventory.set(True)
        try:
            with patch.object(self.source, '_list_times_sync', side_effect=OSError('scan unavailable')):
                self.assertEqual(await self.source.list_times(), expected)
                await asyncio.gather(self.source._inventory_snapshot.task, return_exceptions=True)
                self.assertIn('scan unavailable', self.source.inventory_snapshot_status()['error'])
        finally:
            background_inventory.reset(token)
        self.assertEqual(await self.source.list_times(), expected)
        self.assertEqual(self.source.inventory_snapshot_status()['scans'], 1)
