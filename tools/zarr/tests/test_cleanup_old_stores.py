"""Filename retention, dry-run and real removal checks confined to temp dirs."""
import contextlib
from datetime import datetime, timezone
import importlib.util
import io
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location('cleanup', Path(__file__).parents[1] / 'cleanup_old_stores.py')
cleanup = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(cleanup)
UTC = timezone.utc


class Clock(datetime):
    @classmethod
    def now(cls, tz=None):
        return cls(2026, 12, 1, tzinfo=UTC)


class CleanupTests(unittest.TestCase):
    def test_observation_and_cycle_formats(self):
        names = {
            'data_20261130.123456_mrms2.zarr': datetime(2026, 11, 30, 12, 34, 56, tzinfo=UTC),
            'CONUS_GOES-19_C08_20261130T123456.zarr': datetime(2026, 11, 30, 12, 34, 56, tzinfo=UTC),
            'sfcoa_hrrr_20261130_1200_final_abc123.zarr': datetime(2026, 11, 30, 12, tzinfo=UTC),
            '2026113012.zarr': datetime(2026, 11, 30, 12, tzinfo=UTC),
            '2026113012_f864000_deadbeef.zarr': datetime(2026, 11, 30, 12, tzinfo=UTC),
            '20261130_123456.zarr': datetime(2026, 11, 30, 12, 34, 56, tzinfo=UTC),
        }
        for name, stamp in names.items():
            with self.subTest(name=name):
                self.assertEqual(cleanup.filename_time(name), stamp)
        for name in ['unknown.zarr', '2026023012.zarr', '2026113025.zarr', '2026113012.nc']:
            self.assertIsNone(cleanup.filename_time(name))

    def test_dry_run_then_delete_uses_filename_age_and_retains_exact_boundary(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            old = ['raster/mrms/CONUS/product/data_20261129.235959_mrms2.zarr',
                   'raster/satellite/GOES-19/CONUS/C08/CONUS_GOES-19_C08_20261129T235959.zarr',
                   'grid/dynamical/gfs/2026112818_f864000.zarr',
                   'grid/spc/sfcoa-hrrr/sfcoa_hrrr_20261128_0000_final_abc.zarr',
                   'grids/model/2026112800.zarr']
            kept = ['raster/mrms/CONUS/product/data_20261130.000000_mrms2.zarr',
                    'grid/dynamical/gfs/2026112900_f0.zarr',
                    'grid/spc/sfcoa-hrrr/sfcoa_hrrr_20261129_0000_final_abc.zarr',
                    'grid/model/unrecognized.zarr',
                    'grid/.staging/2026110100.zarr']
            for name in old + kept:
                store = root / name
                (store / 'field').mkdir(parents=True)
                (store / 'field/0.0').write_bytes(b'chunk')
                os.utime(store, (0, 0) if name in kept else (2000000000, 2000000000))
            outside = root / 'outside'
            outside.mkdir()
            (root / 'grid/model/2026110100.zarr').symlink_to(outside, target_is_directory=True)
            for delete in [False, True]:
                with patch.object(cleanup, 'datetime', Clock), contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                    result = cleanup.main(['--store-root', str(root)] + (['--delete'] if delete else []))
                self.assertEqual(result, 0)
                self.assertTrue(all((root / name).exists() for name in kept))
                self.assertTrue(all((root / name).exists() != delete for name in old))
                self.assertTrue(outside.exists())

    def test_skips_symlinked_category_roots(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root / 'outside').mkdir()
            (root / 'grid').symlink_to(root / 'outside', target_is_directory=True)
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual(cleanup.main(['--store-root', str(root), '--delete']), 1)
            self.assertTrue((root / 'outside').exists())

    def test_rejects_invalid_ages(self):
        for value in ['0', '-1', 'nan', 'inf', '1e100']:
            with self.subTest(value=value), self.assertRaises(Exception):
                cleanup.positive_hours(value)


if __name__ == '__main__':
    unittest.main()
