"""Collection timings must retain bounded attribution without changing GC policy."""
import gc
import threading
import unittest
from unittest.mock import patch

from backend.api.services.gc_diagnostics import GCDiagnostics


class GCDiagnosticTests(unittest.TestCase):
    def test_real_collection_registers_and_removes_only_its_callback(self):
        callbacks = list(gc.callbacks)
        enabled = gc.isenabled()
        diagnostics = GCDiagnostics()
        diagnostics.start(); diagnostics.start()
        try:
            gc.collect(2)
            report = diagnostics.snapshot()
            self.assertGreaterEqual(report['counts_by_generation'][2], 1)
            self.assertEqual(gc.isenabled(), enabled)
            self.assertEqual(sum(cb == diagnostics._on_collection for cb in gc.callbacks), 1)
        finally:
            diagnostics.stop()
        self.assertEqual(list(gc.callbacks), callbacks)

    def test_slow_events_have_generation_clocks_and_inventory_attribution_and_are_bounded(self):
        diagnostics = GCDiagnostics()
        with patch('backend.api.services.gc_diagnostics.current_inventory_operation', return_value={'source':'MRMS','operation':'scan'}), \
             patch('backend.api.services.gc_diagnostics.time.perf_counter', side_effect=[n for i in range(70) for n in (i,i+.03)]):
            for _ in range(70):
                diagnostics._on_collection('start', {'generation':2})
                diagnostics._on_collection('stop', {'generation':2,'collected':7,'uncollectable':0})
        report = diagnostics.snapshot()
        self.assertEqual(len(report['recent']), 64)
        self.assertEqual(report['counts_by_generation'][2], 70)
        event = report['recent'][-1]
        self.assertEqual(event['duration_ms'], 30)
        self.assertEqual(event['inventory']['source'], 'MRMS')
        self.assertEqual(event['thread_id'], threading.get_ident())
        self.assertLessEqual(event['started_at'], event['timestamp'])
        self.assertAlmostEqual(report['total_pause_ms'], 2100)


class InventoryGCAttributionTests(unittest.IsolatedAsyncioTestCase):
    async def test_inventory_worker_attribution_is_recorded_and_cleared(self):
        import time
        from types import SimpleNamespace
        from backend.api.sources.types.inventory_io import run_inventory_io, current_inventory_operation
        diagnostics = GCDiagnostics()
        def collect():
            diagnostics._on_collection('start', {'generation':2})
            time.sleep(.02)
            diagnostics._on_collection('stop', {'generation':2,'collected':1})
        source = SimpleNamespace(source_id='MRMS_PROBE')
        await run_inventory_io(source, collect)
        record = diagnostics.snapshot()['recent'][-1]
        self.assertEqual(record['inventory']['source'], 'MRMS_PROBE')
        self.assertEqual(record['inventory']['operation'], 'collect')
        self.assertTrue(record['thread_name'].startswith('inventory'))
        self.assertIsNone(current_inventory_operation())
