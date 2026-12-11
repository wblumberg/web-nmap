"""Grid metadata coalescing and cache invalidation under API concurrency."""
import asyncio
from pathlib import Path
import tempfile
import threading
import unittest

from backend.api.services.grid_metadata import read_grid_metadata


class GridMetadataTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name)
        (self.path/'.zattrs').write_text('first')

    async def test_concurrent_reads_coalesce_off_loop_and_invalidate_on_metadata_change(self):
        calls = []
        loop_thread = threading.get_ident()
        def load(path):
            self.assertNotEqual(threading.get_ident(), loop_thread)
            calls.append(path)
            return (path/'.zattrs').read_text()
        rows = await asyncio.gather(*(read_grid_metadata(self.path, load) for _ in range(30)))
        self.assertEqual(rows, ['first']*30)
        self.assertEqual(len(calls), 1)
        self.assertEqual(await read_grid_metadata(self.path, load), 'first')
        self.assertEqual(len(calls), 1)
        (self.path/'.zattrs').write_text('second version')
        self.assertEqual(await read_grid_metadata(self.path, load), 'second version')
        self.assertEqual(len(calls), 2)

    async def test_cancelled_caller_leaves_shared_load_running_and_failure_retries(self):
        entered, release = threading.Event(), threading.Event()
        calls = []
        def load(path):
            calls.append(path); entered.set(); release.wait(2)
            if len(calls) == 1: raise OSError('temporarily unavailable')
            return 'grid'
        first = asyncio.create_task(read_grid_metadata(self.path, load))
        try:
            async with asyncio.timeout(1):
                while not entered.is_set(): await asyncio.sleep(.005)
            second = asyncio.create_task(read_grid_metadata(self.path, load))
            await asyncio.sleep(0)
            first.cancel(); await asyncio.gather(first, return_exceptions=True)
            release.set()
            with self.assertRaisesRegex(OSError, 'temporarily unavailable'): await second
            self.assertEqual(await read_grid_metadata(self.path, load), 'grid')
            self.assertEqual(len(calls), 2)
        finally:
            release.set()
