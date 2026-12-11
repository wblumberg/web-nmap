"""Offline checks: python -m unittest tools.assets.test_download_basemap."""
import contextlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
from PIL import Image
import rasterio
from rasterio.transform import from_bounds, from_origin

from tools.assets import download_basemap as basemap


class Response(io.BytesIO):
    def __init__(self, body, status=200, headers=None):
        super().__init__(body)
        self.status = status
        self.headers = headers or {'Content-Length': str(len(body))}


class BasemapTests(unittest.TestCase):
    def test_xyz_ranges_and_polar_clamp(self):
        for zoom in range(8):
            xs, ys = basemap.tile_range([-180, -basemap.LIMIT, 180, basemap.LIMIT], zoom)
            self.assertEqual((len(xs), len(ys)), (2 ** zoom, 2 ** zoom))
        xs, ys = basemap.tile_range([-180, 0, 0, basemap.LIMIT], 1)
        self.assertEqual((list(xs), list(ys)), ([0], [0]))
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(basemap.main(['--plan', '--bounds', '-180', '-90', '180', '90']), 0)

    def test_resume_and_server_ignoring_range(self):
        for status in (200, 206):
            with self.subTest(status=status), tempfile.TemporaryDirectory() as directory:
                target = Path(directory) / 'source.tif'
                partial = target.with_name('source.tif.part')
                partial.write_bytes(b'abc')
                basemap.write_json(partial.with_name(partial.name + '.json'),
                                   {'url': 'https://example.test/raster', 'validator': 'v1'})
                body = b'def' if status == 206 else b'abcdef'
                headers = {'Content-Length': str(len(body))}
                if status == 206:
                    headers['Content-Range'] = 'bytes 3-5/6'
                with patch.object(basemap, 'urlopen', return_value=Response(body, status, headers)) as open_url:
                    basemap.download('https://example.test/raster', target)
                self.assertEqual(open_url.call_args.args[0].get_header('Range'), 'bytes=3-')
                self.assertEqual(target.read_bytes(), b'abcdef')
                with patch.object(basemap, 'urlopen', side_effect=AssertionError('Cache should be used')):
                    basemap.download('https://example.test/raster', target)
                target.write_bytes(b'damaged')
                with self.assertRaisesRegex(ValueError, 'integrity'):
                    basemap.download('https://example.test/raster', target)

    def test_incomplete_download_and_mismatched_range_never_publish(self):
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / 'source.tif'
            with patch.object(basemap, 'urlopen', return_value=Response(b'abc', headers={'Content-Length': '9'})):
                with self.assertRaises(OSError):
                    basemap.download('https://example.test/raster', target, attempts=1)
            self.assertFalse(target.exists())
            with patch.object(basemap, 'urlopen', return_value=Response(
                    b'def', 206, {'Content-Range': 'bytes 0-2/6'})):
                with self.assertRaisesRegex(ValueError, 'byte range'):
                    basemap.download('https://example.test/raster', target, attempts=1)
            self.assertFalse(target.exists())

    def test_population_colors_and_nodata(self):
        values = np.array([[np.nan, -200, 0, 1, 100, 10000]], dtype='float32')
        colors = basemap.colorize(values, 'population', 0, 0)
        self.assertEqual(colors[0, :, 3].tolist(), [0, 0, 0, 255, 255, 255])
        self.assertFalse(np.array_equal(colors[0, 3], colors[0, 5]))

    def test_population_log_ramp_stays_muted(self):
        decades = np.array([[1, 10, 100, 1000, 10000, 50000]], dtype='float32')
        rgb = basemap.colorize(decades, 'population', 7, 48)[0, :, :3].astype(float)
        # Decades remain distinguishable without bright weather-like hues.
        steps = np.diff(rgb.mean(axis=1))
        self.assertTrue(np.all(steps > 5))
        self.assertLess(steps.max() / steps.min(), 1.6)
        self.assertLessEqual(np.ptp(rgb, axis=1).max(), 12)
        self.assertLessEqual(rgb.max(), 160)

    def test_real_reprojection_resume_corruption_and_source_guard(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / 'terrain.tif'
            with rasterio.open(source, 'w', driver='GTiff', width=720, height=360,
                               count=1, dtype='float32', crs='EPSG:4326',
                               transform=from_bounds(-180, -90, 180, 90, 720, 360)) as dataset:
                latitude = np.linspace(90, -90, 360)[:, None]
                longitude = np.linspace(-180, 180, 720)[None, :]
                dataset.write((latitude * 20 + longitude * 10).astype('float32'), 1)
            output = root / 'tiles'
            bounds = [-180, -basemap.LIMIT, 180, basemap.LIMIT]
            basemap.build_tiles('terrain', source, output, bounds, 1, False)
            paths = sorted((output / 'terrain').glob('*/*/*.png'))
            self.assertEqual(len(paths), 5)
            for path in paths:
                with Image.open(path) as tile:
                    self.assertEqual(tile.size, (256, 256))
                    self.assertEqual(tile.mode, 'RGBA')
                    self.assertEqual(np.array(tile)[..., 3].min(), 255)
            before = paths[0].stat().st_mtime_ns
            paths[-1].write_bytes(b'broken')
            basemap.build_tiles('terrain', source, output, bounds, 1, False)
            self.assertEqual(paths[0].stat().st_mtime_ns, before)
            manifest = json.loads((output / 'terrain/manifest.json').read_text())
            self.assertTrue(manifest['complete'])
            self.assertEqual((manifest['tiles_reused'], manifest['tiles_written']), (4, 1))
            source.write_bytes(b'changed')
            with self.assertRaisesRegex(ValueError, 'source/style changed'):
                basemap.build_tiles('terrain', source, output, bounds, 1, True)

    def test_mollweide_population_and_geographic_count_rejection(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / 'population.tif'
            with rasterio.open(source, 'w', driver='GTiff', width=400, height=400,
                               count=1, dtype='float32', crs='ESRI:54009', nodata=-200,
                               transform=from_origin(-200000, 200000, 1000, 1000)) as dataset:
                data = np.full((400, 400), 1000, dtype='float32')
                data[:200, :200] = -200
                dataset.write(data, 1)
            basemap.build_tiles('population', source, root / 'out', [-2, -2, 2, 2], 1, False)
            with Image.open(root / 'out/population/0/0/0.png') as tile:
                data = np.array(tile)
                self.assertGreater(data[..., 3].max(), 0)
                self.assertEqual(data[0, 0, 3], 0)
            with rasterio.open(source, 'r+') as dataset:
                dataset.crs = 'EPSG:4326'
            with self.assertRaisesRegex(ValueError, 'equal-area'):
                basemap.build_tiles('population', source, root / 'invalid', [-2, -2, 2, 2], 0, False)

    def test_regional_row_halos_match_global_tiles(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / 'terrain.tif'
            with rasterio.open(source, 'w', driver='GTiff', width=720, height=360,
                               count=1, dtype='float32', crs='EPSG:4326',
                               transform=from_bounds(-180, -90, 180, 90, 720, 360)) as dataset:
                yy, xx = np.indices((360, 720))
                dataset.write((xx * 5 + yy * 2).astype('float32'), 1)
            basemap.build_tiles('terrain', source, root / 'global',
                                [-180, -basemap.LIMIT, 180, basemap.LIMIT], 2, False)
            basemap.build_tiles('terrain', source, root / 'region', [-80, -30, 80, 30], 2, False)
            regional_tiles = list((root / 'region/terrain').glob('*/*/*.png'))
            self.assertEqual(len(regional_tiles), 9)
            for path in regional_tiles:
                with Image.open(path) as regional, Image.open(
                        root / 'global/terrain' / path.relative_to(root / 'region/terrain')) as full:
                    np.testing.assert_array_equal(np.array(regional), np.array(full))


if __name__ == '__main__':
    unittest.main()
