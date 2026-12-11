"""GRIB2 → Zarr → source inventory → API bytes regression tests for MRMS."""
import asyncio
import gzip
import io
import json
import os
import re
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

import eccodes as ec
import numpy as np
import zarr
from numcodecs import Blosc

from backend.ingest_pipelines.imagery.mrms.run import convert_file, parse_filename, scan_once, prepare_display
from backend.api.readers.zarr_reader import ZarrReader
from backend.api.sources import imagery
from backend.ingest_pipelines.imagery.mrms.product_catalog import PRODUCTS, PRECIP_FLAGS


def grib(path, product='MESH', values=None, second=36, reverse_x=False, positive_y=False, **keys):
    values = np.asarray(values if values is not None else [-3, -1, 0, 12.7, 25.4, 50.8], dtype=float).reshape(-1, 3)
    nj, ni = values.shape
    handle = ec.codes_grib_new_from_samples('regular_ll_sfc_grib2')
    settings = dict(centre=161, discipline=209, parameterCategory=PRODUCTS[product]['category'],
        parameterNumber=PRODUCTS[product]['parameter'], Ni=ni, Nj=nj,
        iScansNegatively=int(reverse_x), jScansPositively=int(positive_y),
        latitudeOfFirstGridPointInDegrees=30 if positive_y else 30 + nj - 1,
        latitudeOfLastGridPointInDegrees=30 + nj - 1 if positive_y else 30,
        longitudeOfFirstGridPointInDegrees=262 if reverse_x else 260,
        longitudeOfLastGridPointInDegrees=260 if reverse_x else 262,
        iDirectionIncrementInDegrees=1, jDirectionIncrementInDegrees=1,
        year=2026, month=11, day=12, hour=21, minute=14, second=second,
        forecastTime=0, bitsPerValue=24)
    settings.update(keys)
    try:
        for key, value in settings.items():
            ec.codes_set(handle, key, value)
        ec.codes_set_values(handle, values.ravel())
        payload = ec.codes_get_message(handle)
    finally:
        ec.codes_release(handle)
    path = Path(path) / f'MRMS_{product}_{PRODUCTS[product]["level"]}_20261112-2114{second:02d}.grib2'
    path.write_bytes(payload)
    return path, values


class MRMSIngestTests(unittest.TestCase):
    def test_expired_input_is_not_republished_when_retention_filter_is_set(self):
        from backend.ingest_pipelines.imagery.mrms import run
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            grib(root)
            with patch.object(run.time,'time',return_value=2000000000), \
                 patch.object(run,'convert_file') as convert:
                self.assertEqual(run.scan_once(root,root/'out',settle_seconds=0,max_age_hours=1),0)
            convert.assert_not_called()

    def test_all_requested_products_masking_orientation_units_and_replay(self):
        requested = ['RotationTrackML60min','RotationTrack60min','EchoTop_30','MESH','POSH',
            'ReflectivityAtLowestAltitude','MultiSensor_QPE_24H_Pass1','MergedBaseReflectivityQC','PrecipFlag']
        for name in requested:
            with self.subTest(product=name), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                style = PRODUCTS[name]['style']
                raw = [-999,-99,-5,0,20,45] if style == 'reflectivity' else (
                    [0,3,10,15,30,60] if style == 'rotation' else
                    [-3,-1,0,50,100,101] if style == 'probability' else
                    [-3,0,1,3,6,96] if style == 'precip_flag' else
                    [-3,-1,0,1.234,10.12,18] if style == 'echo_top' else None)
                path, values = grib(root, name, raw)
                output, written = convert_file(path, root / 'out')
                self.assertTrue(written)
                store = zarr.open_group(str(output), mode='r')
                expected = values.astype(np.float32)[::-1].copy()
                for missing in PRODUCTS[name]['missing']:
                    expected[expected == missing] = np.nan
                if style == 'probability':
                    expected[expected > 100] = np.nan
                if style == 'rotation':
                    expected = np.array([[30, 60]], dtype='f4')
                expected = expected.astype('f2')
                np.testing.assert_allclose(store[name][:], expected, atol=0, equal_nan=True)
                self.assertEqual(store[name].chunks, expected.shape)
                self.assertEqual(store[name].dtype, np.dtype('<f2'))
                self.assertEqual(store[name].attrs['units'], PRODUCTS[name]['units'])
                self.assertEqual(store.attrs['latitude_order'], 'south_to_north')
                self.assertEqual(store.attrs['valid_time'], '2026-11-12T21:14:36Z')
                self.assertEqual(store.attrs['lon_min'], -99.5 if style == 'rotation' else -100)
                self.assertTrue((output / '.zmetadata').is_file())
                self.assertEqual(convert_file(path, root / 'out'), (output, False))
                path.touch()
                self.assertFalse(convert_file(path, root / 'out')[1])
                path.write_bytes(path.read_bytes() + b'changed')
                with self.assertRaises(FileExistsError):
                    convert_file(path, root / 'out')

    def test_rotation_maximum_preserves_peaks_missing_blocks_and_cell_centers(self):
        values = np.array([[1,9,np.nan,np.nan], [3,4,np.nan,np.nan],
                           [np.nan,8,2,30], [7,6,5,np.nan]], dtype='f4')
        encoded, lat, lon, meta = prepare_display(values, np.arange(4.)+30, np.arange(4.)-100, PRODUCTS['RotationTrack60min'])
        np.testing.assert_array_equal(encoded, [[9,np.nan],[8,30]])
        np.testing.assert_array_equal(lat, [30.5,32.5])
        np.testing.assert_array_equal(lon, [-99.5,-97.5])
        self.assertEqual(meta['spatial_aggregation'], 'maximum')
        self.assertEqual((meta['dx'],meta['dy']), (2,2))
        self.assertEqual(encoded.nbytes, values.size * 2 // 4)

    def test_odd_rotation_edges_keep_peaks_without_inventing_valid_cells(self):
        values = np.array([[np.nan,np.nan,9],[np.nan,np.nan,3],[7,2,np.nan]], dtype='f4')
        encoded, lat, lon, meta = prepare_display(values, np.arange(3.), np.arange(3.), PRODUCTS['RotationTrack60min'])
        np.testing.assert_array_equal(encoded, [[np.nan,9],[7,np.nan]])
        np.testing.assert_array_equal(lat, [.5,2.5])
        np.testing.assert_array_equal(lon, [.5,2.5])

    def test_precision_limits_overflow_and_native_grid_preservation(self):
        coords = np.arange(2.)
        for name, values, expected_dtype in [
            ('MergedBaseReflectivityQC', [[-.5,20],[55.5,np.nan]], '<f2'),
            ('PrecipFlag', [[0,3],[91,96]], '<f2'),
            ('MultiSensor_QPE_24H_Pass1', [[1000.1,0],[5,np.nan]], '<f4'),
            ('EchoTop_30', [[1.001,16.1],[0,np.nan]], '<f2'),
            ('VIL', [[70000.,0],[5,np.nan]], '<f4'),
        ]:
            values = np.array(values, dtype='f4')
            encoded, lat, lon, meta = prepare_display(values, coords, coords, PRODUCTS[name])
            self.assertEqual(encoded.dtype, np.dtype(expected_dtype), name)
            self.assertTrue(np.isfinite(encoded[np.isfinite(values)]).all())
            self.assertLessEqual(float(np.nanmax(abs(encoded.astype('f4')-values))), PRODUCTS[name]['float16_error_limit'])
            np.testing.assert_array_equal(lat, coords)
            np.testing.assert_array_equal(lon, coords)
            np.testing.assert_array_equal(np.isnan(encoded), np.isnan(values))

    def test_new_encoding_uses_new_store_names_and_keeps_old_stores(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); path, _ = grib(root)
            parent = root/'out/raster/mrms/CONUS/MESH'; parent.mkdir(parents=True)
            legacy = parent/'data_20261112.211436.zarr'; legacy.mkdir()
            (legacy/'marker').write_text('untouched')
            output, _ = convert_file(path, root/'out')
            self.assertTrue(output.name.endswith('_mrms2.zarr'))
            self.assertEqual((legacy/'marker').read_text(), 'untouched')
            with patch.object(imagery, 'DATA_ROOT', root/'out'):
                source = imagery._mrms_source('CONUS','MESH','MESH','MESH')
            times = asyncio.run(source.list_times())
            self.assertEqual([t.key for t in times], ['20261112_211436_mrms2'])
            self.assertNotIn('scale_factor', zarr.open_group(str(output), mode='r')['MESH'].attrs)
            self.assertTrue(source.zarr_preserve_native_dtype)

    def test_sparse_flags_and_unknown_categories(self):
        with tempfile.TemporaryDirectory() as tmp:
            path, _ = grib(tmp, 'PrecipFlag', [-3,-1,0,1,3,6,7,10,91,96,2,5])
            output, _ = convert_file(path, Path(tmp) / 'out')
            array = zarr.open_group(str(output), mode='r')['PrecipFlag']
            valid = array[:][np.isfinite(array[:])]
            self.assertEqual(set(valid), set(PRECIP_FLAGS))
            self.assertEqual(array.attrs['flag_values'], list(PRECIP_FLAGS))

    def test_scanning_directions_and_gzip(self):
        for reverse_x in [False, True]:
            for positive_y in [False, True]:
                with tempfile.TemporaryDirectory() as tmp:
                    path, raw = grib(tmp, values=[1,2,3,4,5,6], reverse_x=reverse_x, positive_y=positive_y)
                    zipped = Path(str(path) + '.gz'); zipped.write_bytes(gzip.compress(path.read_bytes()))
                    output, _ = convert_file(zipped, Path(tmp) / 'out')
                    expected = raw if positive_y else raw[::-1]
                    expected = expected[:, ::-1] if reverse_x else expected
                    store = zarr.open_group(str(output), mode='r')
                    np.testing.assert_allclose(store['MESH'][:], expected)
                    self.assertEqual((store.attrs['lat_min'], store.attrs['lon_min']), (30, -100))

    def test_invalid_identity_time_level_truncation_and_multiple_messages_never_publish(self):
        for failure in ['identity','time','level','truncated','multiple']:
            with self.subTest(failure=failure), tempfile.TemporaryDirectory() as tmp:
                path, _ = grib(tmp, **({'parameterNumber': 27} if failure == 'identity' else {}))
                if failure == 'time':
                    changed = path.with_name(path.name.replace('211436','211437')); path.rename(changed);path=changed
                elif failure == 'level':
                    changed = path.with_name(path.name.replace('00.50','00.00'));path.rename(changed);path=changed
                elif failure == 'truncated':
                    path.write_bytes(path.read_bytes()[:80])
                elif failure == 'multiple':
                    path.write_bytes(path.read_bytes() * 2)
                with self.assertRaises(Exception):
                    convert_file(path, Path(tmp) / 'out')
                self.assertFalse(list((Path(tmp) / 'out').rglob('data_*.zarr')))
                self.assertFalse(list((Path(tmp) / 'out').rglob('.mrms-staging-*')))

    def test_spool_settles_skips_success_and_retries_partial_inputs(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); path, _ = grib(root)
            payload = path.read_bytes(); seen = {}
            self.assertEqual(scan_once(root, root/'out', 60, seen), 0)
            self.assertFalse(seen)
            path.write_bytes(payload[:80])
            with self.assertLogs('mrms_zarr_ingest', level='ERROR'):
                self.assertEqual(scan_once(root, root/'out', 0, seen), 1)
            self.assertFalse(seen)
            path.write_bytes(payload)
            self.assertEqual(scan_once(root, root/'out', 0, seen), 0)
            with patch('backend.ingest_pipelines.imagery.mrms.run.convert_file', side_effect=AssertionError('redecoded')):
                self.assertEqual(scan_once(root, root/'out', 0, seen), 0)
            path.unlink();scan_once(root, root/'out', 0, seen)
            self.assertFalse(seen)

    def test_catalog_generated_metadata_and_pqact_match(self):
        root = Path(__file__).resolve().parents[3]
        generated = json.loads((root/'frontend/src/config/mrmsProducts.generated.json').read_text())
        self.assertEqual(generated['products'], list(PRODUCTS.values()))
        self.assertEqual(generated['precip_flags'], {str(k):v for k,v in PRECIP_FLAGS.items()})
        rule = (root/'deploy/ldm_rules/mrms.pqact.conf').read_text().splitlines()[1]
        pattern = re.compile(rule.split('\t', 1)[1])
        for name, product in PRODUCTS.items():
            identifier = f'/data/ldm/pub/native/radar/MRMS/Radar/CONUS/MRMS_{name}_{product["level"]}_20261112-211436.grib2'
            self.assertEqual(pattern.fullmatch(identifier)[1], identifier.rsplit('/',1)[1])
            self.assertEqual(parse_filename(identifier)[0], product)

    def test_inventory_keeps_seconds_and_proxy_delivers_browser_readable_chunk(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for second in [36, 48]:
                path, _ = grib(root, second=second)
                output, _ = convert_file(path, root/'out')
            with patch.object(imagery, 'DATA_ROOT', root/'out'):
                source = imagery._mrms_source('CONUS','MESH','MESH','Maximum Estimated Hail Size')
            self.assertTrue(source.zarr_chunk_cache_enabled)
            self.assertEqual(source.zarr_chunk_cache_max_bytes, 768 * 1024 * 1024)
            self.assertEqual(source.zarr_chunk_cache_ttl_ms, 24 * 60 * 60 * 1000)
            self.assertFalse(source.zarr_cache_decoded)
            with redirect_stdout(io.StringIO()):
                times = asyncio.run(source.list_times())
            self.assertEqual([t.key for t in times], ['20261112_211448_mrms2', '20261112_211436_mrms2'])
            reader = ZarrReader()
            with redirect_stdout(io.StringIO()):
                grid = asyncio.run(reader.read_grid_info(output))
            self.assertEqual((grid.ni, grid.nj, grid.lat_min, grid.lon_min), (3, 2, 30, -100))
            with patch.dict(os.environ, {'TIMESCALE_CONN':'postgresql+asyncpg://unused:unused@localhost/unused'}):
                from backend.api.routers.zarr_proxy import zarr_chunk
            with patch('backend.api.routers.zarr_proxy.get_source', return_value=source):
                metadata = asyncio.run(zarr_chunk(source.source_id, times[0].key, 'MESH/.zarray'))
                attrs = asyncio.run(zarr_chunk(source.source_id, times[0].key, '.zattrs'))
                chunk = asyncio.run(zarr_chunk(source.source_id, times[0].key, 'MESH/0.0'))
            self.assertEqual(json.loads(metadata.body)['zarr_format'], 2)
            self.assertEqual(json.loads(attrs.body)['valid_time'], '2026-11-12T21:14:48Z')
            decoded = np.frombuffer(Blosc().decode(chunk.body), dtype='<f2').reshape(2,3)
            np.testing.assert_allclose(decoded, np.array([[12.7,25.4,50.8],[np.nan,np.nan,0]], dtype='f2'), atol=0, equal_nan=True)


class MRMSLiveIntegrationTests(unittest.TestCase):
    def test_atomic_store_move_is_announced_only_after_publication(self):
        from types import SimpleNamespace
        from watchdog.events import DirMovedEvent
        with patch.dict(os.environ, {'TIMESCALE_CONN':'postgresql+asyncpg://unused:unused@localhost/unused'}):
            from backend.api import watcher
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); path, _ = grib(root)
            output, _ = convert_file(path, root/'out')
            with patch.object(imagery, 'DATA_ROOT', root/'out'):
                source = imagery._mrms_source('CONUS','MESH','MESH','MESH')
            handler = watcher.NewFileHandler(source.source_id, source)
            with patch.object(handler, '_emit') as emit, patch.object(watcher.threading, 'Timer',
                    side_effect=lambda delay, callback: SimpleNamespace(start=callback)):
                handler.on_moved(DirMovedEvent(str(root/'temporary'), str(root/'.mrms-staging-hidden')))
                emit.assert_not_called()
                handler.on_moved(DirMovedEvent(str(root/'.mrms-staging-hidden'), str(output)))
                self.assertEqual(emit.call_args.args[0], output)
                self.assertEqual(emit.call_args.args[1].second, 36)
                handler.on_moved(DirMovedEvent(str(root/'.mrms-staging-hidden'), str(output)))
                self.assertEqual(emit.call_count, 1)

    def test_catalog_and_time_matching_preserve_seconds_and_legacy_keys(self):
        from datetime import datetime, timezone
        with patch.dict(os.environ, {'TIMESCALE_CONN':'postgresql+asyncpg://unused:unused@localhost/unused'}):
            from backend.api.routers.catalog import _parse_key as catalog_key
            from backend.api.routers.timematch import _parse_key as matching_key
        from backend.api.utils.time_helper import _parse_key_to_dt
        for parse in [catalog_key, matching_key]:
            for key, minute, second in [('20261112_211436_mrms2',14,36),('20261112_211436',14,36),('20261112211436',14,36),('20261112_2114',14,0),('2026111221',0,0)]:
                self.assertEqual(parse(key), datetime(2026,11,12,21,minute,second,tzinfo=timezone.utc))
            self.assertIsNone(parse('20261112_216536'))
        self.assertEqual(_parse_key_to_dt('20261112_211436_mrms2').second, 36)
