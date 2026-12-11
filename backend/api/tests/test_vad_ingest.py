"""VAD regression tests using an actual NOAA NVW product from the LDM archive."""

import asyncio
import contextlib
import io
import json
import os
import tempfile
import unittest
import uuid
from dataclasses import replace
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from backend.ingest_pipelines.observations.vad.run import (
    DEFAULT_VAD_DIR, _build_dataset, _dataset_to_profile_rows, _normalize_prod_time,
    _recent_files, _time_from_filename, get_vad_groups, parse_vad_output,
)
from backend.ingest_pipelines.observations.vad.writer import _ingest_rows, _validate_row
from backend.ingest_pipelines.common.profiles import vad_profile_to_vertical_profile

FIXTURE = Path(__file__).parent / 'fixtures/vad/NVW_FWS_20261112_0306.nids'
UTC = timezone.utc
SCAN_TIME = datetime(2026, 11, 12, 3, 6, 17, tzinfo=UTC)


def fixture_rows():
    with contextlib.redirect_stdout(io.StringIO()):
        groups = get_vad_groups(files=[FIXTURE])
    sites, stamp = groups[0]
    return _dataset_to_profile_rows(_build_dataset(sites, stamp), 'VAD_PROFILE')


class VadFileSelectionTests(unittest.TestCase):
    def test_default_directory_and_full_filename(self):
        self.assertEqual(DEFAULT_VAD_DIR, '/data/nexrad/NVW')
        self.assertEqual(_time_from_filename(FIXTURE), SCAN_TIME.replace(second=0))
        self.assertIsNone(_time_from_filename('NVW_FWS_20260230_1200.nids'))

    def test_legacy_filename_across_year_boundary(self):
        self.assertEqual(_time_from_filename('FWS_312355', datetime(2027, 1, 1, tzinfo=UTC)),
                         datetime(2026, 12, 31, 23, 55, tzinfo=UTC))

    def test_recency_and_limit_per_site(self):
        now = datetime(2026, 11, 12, 3, 20, 59, tzinfo=UTC)
        names = ['NVW_FWS_20261112_0259.nids', 'NVW_FWS_20261112_0300.nids',
                 'NVW_FWS_20261112_0306.nids', 'NVW_FWS_20261112_0321.nids',
                 'NVW_LWX_20261112_0304.nids', 'irrelevant.nids']
        self.assertEqual(_recent_files(names, 20, 1, now),
                         ['NVW_FWS_20261112_0306.nids', 'NVW_LWX_20261112_0304.nids'])

    def test_scans_nested_site_directories(self):
        with tempfile.TemporaryDirectory() as name:
            path = Path(name) / 'FWS' / FIXTURE.name
            path.parent.mkdir()
            path.write_bytes(FIXTURE.read_bytes())
            now = SCAN_TIME.replace(minute=15)
            with patch('backend.ingest_pipelines.observations.vad.run._recent_files',
                       side_effect=lambda paths, minutes, cap: _recent_files(paths, minutes, cap, now)), contextlib.redirect_stdout(io.StringIO()):
                groups = get_vad_groups(name)
            self.assertEqual(len(groups), 1)
            self.assertIn('FWS', groups[0][0])

    def test_missing_directory_and_invalid_options(self):
        with self.assertRaises(ValueError):
            get_vad_groups('/nonexistent/webnmap-vad')
        with self.assertRaises(ValueError):
            _recent_files([], lookback_minutes=-1)
        with self.assertRaises(ValueError):
            _recent_files([], files_per_station=0)


class VadDecodeTests(unittest.TestCase):
    def test_real_file_all_pages_scan_time_and_units(self):
        row = fixture_rows()[0]
        profile = json.loads(row.profile_json)
        metadata = json.loads(row.metadata_json)
        variables = profile['variables']
        self.assertEqual(row.valid_time, SCAN_TIME)
        self.assertEqual(row.station_id, 'FWS')
        self.assertEqual(len(variables['altitude']['values']), 22)
        self.assertAlmostEqual(variables['altitude']['values'][0], .3048)
        self.assertAlmostEqual(variables['altitude']['values'][-1], 3.6576)
        self.assertAlmostEqual(metadata['station_elevation_m'], 776 * .3048)
        self.assertAlmostEqual(variables['s_range']['values'][0], 4 * 1.852)
        self.assertAlmostEqual(variables['u_wind']['values'][0], 1.6)
        self.assertAlmostEqual(variables['v_wind']['values'][-1], -20.7)
        self.assertIsNone(variables['w_wind']['values'][0])
        self.assertEqual(metadata['product_time'], '2026-11-12T03:13:13+00:00')
        self.assertEqual(metadata['profile_format'], 'nexrad-vad-v2')
        self.assertEqual(variables['s_range']['units'], 'km')

    def test_non_algorithm_pages_and_empty_table(self):
        self.assertIsNone(parse_vad_output('ADAPTABLE PARAMETERS\nALTITUDES SELECTED'))
        frame = parse_vad_output('ALT U V W DIR SPD RMS DIV SRNG ELEV\n'
                                 '100ft m/s m/s cm/s deg kts kts E-3/s nm deg\n')
        self.assertTrue(frame.empty)

    def test_invalid_units_and_malformed_numeric_rows_fail(self):
        header = 'ALT U V W DIR SPD RMS DIV SRNG ELEV\n'
        units = '100ft m/s m/s cm/s deg kts kts E-3/s nm deg\n'
        with self.assertRaises(ValueError):
            parse_vad_output(header + units.replace('100ft', 'm'))
        with self.assertRaises(ValueError):
            parse_vad_output(header + units + '010 1.6 garbage NA 348 015 6.8 NA 4.00 0.5')

    def test_corrupt_product_fails_visibly(self):
        with tempfile.TemporaryDirectory() as name:
            bad = Path(name) / 'invalid.nids'
            bad.write_bytes(b'incomplete radar product')
            with self.assertRaises(ValueError), contextlib.redirect_stdout(io.StringIO()):
                get_vad_groups(files=[FIXTURE, bad])

    def test_time_normalization_and_no_wall_clock_fallback(self):
        self.assertEqual(_normalize_prod_time(datetime(2026, 11, 12, 3, 6, 17)), SCAN_TIME)
        self.assertIsNone(_normalize_prod_time('invalid'))
        with contextlib.redirect_stdout(io.StringIO()):
            sites, stamp = get_vad_groups(files=[FIXTURE])[0]
        ds = _build_dataset(sites, stamp)
        del ds.attrs['time_matching']
        with self.assertRaises(ValueError):
            _dataset_to_profile_rows(ds, 'VAD_PROFILE')

    def test_dry_run_deduplicates_without_database(self):
        row = fixture_rows()[0]
        with patch('backend.ingest_pipelines.observations.vad.writer.get_engine', side_effect=AssertionError('DB touched')):
            self.assertEqual(asyncio.run(_ingest_rows([row, row], dry_run=True)), 1)

    def test_invalid_coordinates_and_nonfinite_json_fail_before_database(self):
        row = fixture_rows()[0]
        for bad in (replace(row, lat=float('nan')), replace(row, lon=181),
                    replace(row, profile_json='{"altitude": NaN}')):
            with self.assertRaises(ValueError):
                _validate_row(bad)

    def test_canonical_profile_and_backend_wind_diagnostics(self):
        row = fixture_rows()[0]
        profile = json.loads(row.profile_json)
        metadata = json.loads(row.metadata_json)
        canonical = vad_profile_to_vertical_profile(
            profile,
            station_id=row.station_id,
            valid_time=row.valid_time.isoformat(),
            latitude=row.lat,
            longitude=row.lon,
            station_elevation_m=metadata["station_elevation_m"],
            metadata=metadata,
        )
        payload = canonical.to_dict()

        self.assertEqual(payload["schema_version"], "vertical-profile-v1")
        self.assertEqual(payload["identity"]["kind"], "observed")
        self.assertEqual(payload["identity"]["source_id"], "VAD_PROFILE")
        self.assertEqual(payload["location"]["station_elevation_m"], metadata["station_elevation_m"])
        self.assertEqual(payload["capabilities"]["thermodynamics"], False)

        wind = next(item for item in payload["sample_sets"] if item["name"] == "wind-height")
        self.assertEqual(wind["coordinate"]["unit"], "m MSL")
        self.assertEqual(wind["variables"]["u_wind"]["unit"], "m/s")
        self.assertEqual(wind["variables"]["wind_speed"]["unit"], "m/s")
        self.assertEqual(len(payload["diagnostic_sets"]), 6)
        names = {item["name"] for item in payload["diagnostic_sets"]}
        self.assertEqual(names, {
            "vad_mean_wind_0_1km_agl",
            "vad_bulk_shear_0_1km_agl",
            "vad_mean_wind_0_3km_agl",
            "vad_bulk_shear_0_3km_agl",
            "vad_mean_wind_0_6km_agl",
            "vad_bulk_shear_0_6km_agl",
        })
        self.assertTrue(all(item["units"] == "m/s" for item in payload["diagnostic_sets"]))
        self.assertTrue(all(item["recipe"].startswith("vad.wind.") for item in payload["diagnostic_sets"]))
        self.assertTrue(all(item["kind"] == "derived_local" for item in payload["diagnostic_sets"]))
        self.assertTrue(all(item["status"] in {"ok", "insufficient_coverage"} for item in payload["diagnostic_sets"]))
        self.assertTrue(all("computed_at" in item for item in payload["diagnostic_sets"]))
        self.assertTrue(all(item["provenance"]["source_id"] == "VAD_PROFILE" for item in payload["diagnostic_sets"]))
        self.assertEqual(payload["identity"]["profile_id"], metadata["profile_id"])
        self.assertEqual(payload["identity"]["revision"], metadata["revision"])

    def test_surface_anchor_enables_low_level_shear_when_zero_agl_missing(self):
        profile = {
            "variables": {
                "altitude": {"units": "km", "values": [1.0, 3.0]},
                "u_wind": {"values": [8.0, 12.0]},
                "v_wind": {"values": [4.0, 7.0]},
            }
        }
        canonical = vad_profile_to_vertical_profile(
            profile,
            station_id="TEST",
            valid_time="2026-11-12T03:06:00Z",
            latitude=35.0,
            longitude=-97.0,
            station_elevation_m=0.0,
            metadata={"revision": "abc"},
            surface_wind_anchor={
                "source": "SAO",
                "station_id": "KOUN",
                "valid_time": "2026-11-12T03:00:00Z",
                "u_ms": 2.0,
                "v_ms": 1.0,
            },
        )
        payload = canonical.to_dict()
        shear_0_1 = next(item for item in payload["diagnostic_sets"] if item["name"] == "vad_bulk_shear_0_1km_agl")
        self.assertEqual(shear_0_1["status"], "ok")
        self.assertEqual(shear_0_1["anchors"]["bottom"], "surface_anchor")
        self.assertEqual(shear_0_1["anchors"]["surface_anchor_source"], "SAO")


@unittest.skipUnless(os.environ.get('VAD_TEST_DSN'), 'set VAD_TEST_DSN to a disposable profiles database')
class VadDatabaseTests(unittest.TestCase):
    def test_live_payload_concurrent_insert_replay_and_rollback(self):
        async def run():
            # Distinct engines model independent cron invocations.
            def engine_factory():
                return create_async_engine(os.environ['VAD_TEST_DSN'])
            station = 'vad-test-' + uuid.uuid4().hex
            row = replace(fixture_rows()[0], station_id=station)
            try:
                with patch('backend.ingest_pipelines.observations.vad.writer.get_engine', side_effect=engine_factory):
                    inserted = await asyncio.gather(_ingest_rows([row]), _ingest_rows([row]))
                    self.assertEqual(sorted(inserted), [0, 1])
                    self.assertEqual(await _ingest_rows([row]), 0)
                    # Invalid JSONB Unicode escapes fail at the database and
                    # roll back the whole batch, including preceding good rows.
                    good = replace(row, station_id=station + '-rollback')
                    bad = replace(row, station_id=station + '-rollback2', profile_json='{"bad":"\\u0000"}')
                    with self.assertRaises(Exception):
                        await _ingest_rows([good, bad])
                engine = engine_factory()
                try:
                    async with engine.connect() as conn:
                        found = (await conn.execute(text('SELECT profile, metadata FROM profiles WHERE station_id=:s'), {'s': station})).one()
                        self.assertEqual(len(found.profile['variables']['altitude']['values']), 22)
                        self.assertAlmostEqual(found.metadata['station_elevation_m'], 236.5248)
                        count = (await conn.execute(text('SELECT count(*) FROM profiles WHERE station_id IN (:a,:b)'),
                            {'a': station + '-rollback', 'b': station + '-rollback2'})).scalar()
                        self.assertEqual(count, 0)
                finally:
                    await engine.dispose()
            finally:
                engine = engine_factory()
                try:
                    async with engine.begin() as conn:
                        await conn.execute(text('DELETE FROM profiles WHERE station_id IN (:a,:b,:c)'),
                            {'a': station, 'b': station + '-rollback', 'c': station + '-rollback2'})
                finally:
                    await engine.dispose()
        asyncio.run(run())
