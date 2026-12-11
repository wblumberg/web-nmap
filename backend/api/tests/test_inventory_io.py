"""Check isolation and responsiveness during slow filesystem inventory work."""
import asyncio
import threading
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from backend.api.sources.types.inventory_io import run_inventory_io, background_inventory
from backend.api.services import dataset_status
from backend.api.services.backend_diagnostics import BackendDiagnostics


class InventoryIOTests(unittest.IsolatedAsyncioTestCase):
    async def test_background_scans_leave_foreground_and_loop_responsive(self):
        entered = [threading.Event(), threading.Event()]
        release = threading.Event()
        def scan(index):
            entered[index].set()
            release.wait(2)
        token = background_inventory.set(True)
        tasks = [asyncio.create_task(run_inventory_io(SimpleNamespace(source_id=f'BG-{i}'), scan, i)) for i in range(2)]
        background_inventory.reset(token)
        try:
            async with asyncio.timeout(1):
                while not all(event.is_set() for event in entered):
                    await asyncio.sleep(.005)
            value = await asyncio.wait_for(run_inventory_io(SimpleNamespace(source_id='FG'), lambda: 42), .5)
            self.assertEqual(value, 42)
        finally:
            release.set()
            await asyncio.gather(*tasks)

    async def test_source_inventory_mutations_are_serialized(self):
        source = SimpleNamespace(source_id='SERIAL')
        entered, release = threading.Event(), threading.Event()
        events = []
        def first():
            events.append('first-start'); entered.set(); release.wait(2); events.append('first-end')
        def second():
            events.append('second')
        a = asyncio.create_task(run_inventory_io(source, first))
        try:
            async with asyncio.timeout(1):
                while not entered.is_set(): await asyncio.sleep(.005)
            b = asyncio.create_task(run_inventory_io(source, second))
            await asyncio.sleep(.02)
            self.assertEqual(events, ['first-start'])
        finally:
            release.set()
            await asyncio.gather(a, b)
        self.assertEqual(events, ['first-start', 'first-end', 'second'])

    async def test_status_returns_immediately_and_coalesces_refresh(self):
        started, release = asyncio.Event(), asyncio.Event()
        calls = 0
        async def check(source, now):
            nonlocal calls
            calls += 1; started.set(); await release.wait()
            return {'source_id': 'SLOW', 'label': 'Slow', 'status': 'empty'}
        with patch.object(dataset_status, 'SOURCES', {'SLOW': SimpleNamespace()}), \
             patch.object(dataset_status, '_check_source', check), \
             patch.object(dataset_status, '_cache', None), \
             patch.object(dataset_status, '_refresh_task', None), \
             patch.object(dataset_status, '_refresh_error', None), \
             patch.object(dataset_status, '_refresh_lock', asyncio.Lock()):
            cold = await asyncio.wait_for(dataset_status.get_dataset_status(), .1)
            self.assertTrue(cold['refreshing']); self.assertIsNone(cold['checked_at'])
            await started.wait()
            for _ in range(5): await dataset_status.get_dataset_status(force=True)
            self.assertEqual(calls, 1)
            task = dataset_status._refresh_task
            release.set(); await task
            warm = await dataset_status.get_dataset_status()
            self.assertFalse(warm['refreshing']); self.assertEqual(warm['summary']['empty'], 1)
            await dataset_status.get_dataset_status(force=True)
            stale = await dataset_status.get_dataset_status()
            self.assertTrue(stale['refreshing']); self.assertEqual(stale['sources'], warm['sources'])
            await dataset_status._refresh_task

    async def test_loop_monitor_detects_blocking_and_cancels(self):
        import time
        recorder = BackendDiagnostics()
        task = asyncio.create_task(recorder.monitor_event_loop(.01))
        try:
            await asyncio.sleep(.015)
            time.sleep(.08)
            await asyncio.sleep(.02)
            report = recorder.snapshot()['event_loop']
            self.assertGreater(report['maximum_ms'], 50)
            self.assertTrue(report['recent_stalls'])
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
