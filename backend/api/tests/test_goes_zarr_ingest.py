"""Verify GOES packed values, coordinates and publication behavior."""

import asyncio
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
import zarr
from netCDF4 import Dataset

from backend.ingest_pipelines.imagery.goes.run import convert_file
from backend.api.readers.zarr_reader import ZarrReader


def create_input(path, channel, shape=(5, 7)):
    with Dataset(path, "w") as ds:
        ds.satellite_id = "GOES-19"
        ds.channel_id = channel
        ds.source_scene = "CONUS"
        ds.start_date_time = "2026315195617"
        height, width = shape
        ds.createDimension("y", height)
        ds.createDimension("x", width)
        x = ds.createVariable("x", "f8", ("x",))
        y = ds.createVariable("y", "f8", ("y",))
        x.units = y.units = "microradian"
        x[:] = np.arange(width) * 56 - 100
        y[:] = 200 - np.arange(height) * 56
        proj = ds.createVariable("fixedgrid_projection", "i4")
        proj.grid_mapping_name = "geostationary"
        proj.sweep_angle_axis = "x"
        proj.latitude_of_projection_origin = 0.
        proj.longitude_of_projection_origin = -75.
        proj.perspective_point_height = 35786023.
        proj.semi_major_axis = 6378137.
        proj.semi_minor_axis = 6356752.31414
        cmi = ds.createVariable("Sectorized_CMI", "i2", ("y", "x"), fill_value=-1)
        cmi.scale_factor = 0.05
        cmi.add_offset = 138.
        cmi.valid_min = np.int16(0)
        cmi.valid_max = np.int16(4095)
        cmi.units = "kelvin"
        cmi.standard_name = "brightness_temperature"
        cmi.set_auto_maskandscale(False)
        values = (np.arange(height * width) % 4096).astype(np.int16).reshape(shape)
        values[0, 0] = -1
        values[2, 2] = 5000
        cmi[:] = values
        return values


class GoesZarrTests(unittest.TestCase):
    def test_expired_input_is_not_republished_when_retention_filter_is_set(self):
        from backend.ingest_pipelines.imagery.goes import run
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root/'input.nc'
            create_input(source,13)
            with patch('sys.argv',['goes',str(source),'--output-root',str(root/'out'),
                                   '--min-age-seconds','0','--max-age-hours','1']), \
                 patch.object(run.time,'time',return_value=2000000000), \
                 patch.object(run,'convert_file') as convert:
                self.assertEqual(run.main(),0)
            convert.assert_not_called()

    def test_native_and_visible_stride_orientation_packing_and_replay(self):
        for channel in (2, 8, 13):
            with self.subTest(channel=channel), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                source = root / "input.nc"
                raw = create_input(source, channel)
                output, written = convert_file(source, root / "out")
                self.assertTrue(written)
                consolidated = json.loads((output / '.zmetadata').read_text())
                self.assertEqual(consolidated['zarr_consolidated_format'], 1)
                self.assertEqual(consolidated['metadata']['CMI/.zarray'], json.loads((output / 'CMI/.zarray').read_text()))
                group = zarr.open_group(str(output), mode="r")
                stride = 2 if channel == 2 else 1
                expected = raw[::stride, ::stride][::-1].copy()
                expected[expected > 4095] = -1
                np.testing.assert_array_equal(group["CMI"][:], expected)
                self.assertEqual(group["CMI"].chunks, expected.shape)
                self.assertEqual(group["CMI"].compressor.get_config(),
                                 {"id": "blosc", "cname": "zstd", "clevel": 5,
                                  "shuffle": 2, "blocksize": 0})
                self.assertEqual(sorted(p.name for p in (output / "CMI").iterdir()
                                        if not p.name.startswith(".")), ["0.0"])
                self.assertEqual(group["CMI"].fill_value, -1)
                self.assertEqual(group["CMI"].attrs["scale_factor"], 0.05)
                self.assertEqual(group.attrs["ni"], expected.shape[1])
                self.assertEqual(group.attrs["nj"], expected.shape[0])
                self.assertAlmostEqual(group.attrs["ll_y"], (200 - 56 * 4) * 1e-6)
                self.assertAlmostEqual(group.attrs["ur_x"], (56 * 6 - 100) * 1e-6)
                self.assertEqual(group.attrs["sat_lon"], -75)
                self.assertEqual(convert_file(source, root / "out"), (output, False))
                source.touch()
                with self.assertRaises(FileExistsError):
                    convert_file(source, root / "out")

    def test_multiple_blocks_and_odd_dimensions(self):
        for channel in (2, 8):
            with self.subTest(channel=channel), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                source = root / "input.nc"
                raw = create_input(source, channel, shape=(2051, 13))
                output, _ = convert_file(source, root / "out")
                stride = 2 if channel == 2 else 1
                expected = raw[::stride, ::stride][::-1].copy()
                expected[(expected < 0) | (expected > 4095)] = -1
                array = zarr.open_group(str(output), mode="r")["CMI"]
                self.assertEqual(array.chunks, expected.shape)
                self.assertEqual(sorted(p.name for p in (output / "CMI").iterdir()
                                        if not p.name.startswith(".")), ["0.0"])
                np.testing.assert_array_equal(array[:], expected)

    def test_one_chunk_when_both_dimensions_exceed_read_block_size(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / "input.nc"
            raw = create_input(source, 8, shape=(1027, 1029))
            output, _ = convert_file(source, root / "out")
            array = zarr.open_group(str(output), mode="r")["CMI"]
            expected = raw[::-1].copy()
            expected[(expected < 0) | (expected > 4095)] = -1
            self.assertEqual(array.chunks, expected.shape)
            self.assertEqual(sorted(p.name for p in (output / "CMI").iterdir()
                                    if not p.name.startswith(".")), ["0.0"])
            np.testing.assert_array_equal(array[:], expected)

    def test_all_missing_data_still_writes_chunk(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / "input.nc"
            create_input(source, 8)
            with Dataset(source, "a") as ds:
                variable = ds["Sectorized_CMI"]
                variable.set_auto_maskandscale(False)
                variable[:] = np.full(variable.shape, -1, dtype=np.int16)
            output, _ = convert_file(source, root / "out")
            self.assertTrue((output / "CMI/0.0").is_file())
            np.testing.assert_array_equal(zarr.open_group(str(output), mode="r")["CMI"][:],
                                          np.full((5, 7), -1, dtype=np.int16))

    def test_protobuf_reader_uses_expected_fill_sentinel(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / "input.nc"
            raw = create_input(source, 8)
            output, _ = convert_file(source, root / "out")
            result = asyncio.run(ZarrReader().read_gridded(output, {"cmi": "CMI"}))[0]
            expected = raw[::-1].copy()
            expected[(expected < 0) | (expected > 4095)] = -32768
            np.testing.assert_array_equal(result.data, expected.flatten())
            self.assertEqual(result.fill_value, -32768)
            self.assertEqual(result.scale_factor, 0.05)

    def test_failure_does_not_publish_or_leave_staging(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / "input.nc"
            create_input(source, 8)
            with patch("backend.ingest_pipelines.imagery.goes.run.os.rename", side_effect=OSError("test")):
                with self.assertRaises(OSError):
                    convert_file(source, root / "out")
            parent = root / "out/raster/satellite/GOES-19/CONUS/C08"
            self.assertEqual(list(parent.iterdir()), [])

    def test_failed_consolidation_is_not_published(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / "input.nc"
            create_input(source, 8)
            with patch("backend.ingest_pipelines.imagery.goes.run.zarr.consolidate_metadata",
                       side_effect=OSError("index write failed")):
                with self.assertRaisesRegex(OSError, "index write failed"):
                    convert_file(source, root / "out")
            parent = root / "out/raster/satellite/GOES-19/CONUS/C08"
            self.assertEqual(list(parent.iterdir()), [])

    def test_invalid_calendar_and_projection_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / "input.nc"
            create_input(source, 8)
            with Dataset(source, "a") as ds:
                ds.start_date_time = "2026366195617"
            with self.assertRaises(ValueError):
                convert_file(source, root / "out")


if __name__ == "__main__":
    unittest.main()
