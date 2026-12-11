"""Surface decoding, LDM handoff and transaction regression tests.

Run from the repository root. SURFACE_TEST_DSN enables a disposable-DB test.
"""
import asyncio
import io
import json
import os
import tempfile
import subprocess
import sys
import unittest
import uuid
from argparse import Namespace
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from backend.ingest_pipelines.observations.surface.run import insert_rows, process, read_spooled, spool_product
from backend.api.readers.surface_reports import decode_product, load_stations, report_time, utc_time

RECEIVED = utc_time('2026-11-11T12:00:00Z')
STATIONS = {'KOUN': SimpleNamespace(latitude=35.22, longitude=-97.45, altitude=357),
            'TEST1': SimpleNamespace(latitude=35.25, longitude=-75.5, altitude=10)}
METAR = b'METAR KOUN 111155Z 18010G20KT 10SM FEW020 BKN050 20/10 A2992 RMK SLP132 T02010102 P0001='
SHIP = b'BBXX 46042 11121 99368 71224 46/// /2705 10150 20120 30130 40133 22200 00160 10802 70010='
BUOY = b'ZZYY 44500 11116 11551 736800 122400 61111 11101 02705 10150 20120 40133 22201 00160 10802 20085 21012='


def bulletin(payload, header=b'SAUS70 KWBC 111200'):
    return b'\x01\r\r\n001\r\r\n' + header + b'\r\r\n' + payload + b'\r\r\n\x03'


class SurfaceDecoderTests(unittest.TestCase):
    def decode(self, payload=METAR, kind='metar', received=RECEIVED):
        return decode_product(payload, kind, received, STATIONS)

    def test_metar_units_remarks_and_symbols(self):
        row = self.decode()[0]
        p = row['properties']
        self.assertEqual(row['source_id'], 'SAO')
        self.assertEqual(row['station_id'], 'KOUN')
        self.assertEqual(row['valid_time'], utc_time('2026-11-11T11:55:00Z'))
        self.assertAlmostEqual(p['tmpc'], 20.1)
        self.assertAlmostEqual(p['dwpc'], 10.2)
        self.assertEqual(p['sknt'], 10)
        self.assertEqual(p['gust'], 20)
        self.assertEqual(p['skyc'], '6/8')
        self.assertEqual(p['ceil'], 50)
        self.assertEqual(p['p01i'], .01)
        self.assertAlmostEqual(p['pmsl'], 1013.2)
        self.assertAlmostEqual(p['vsby'], 10)
        json.dumps(row['properties'], allow_nan=False)

    def test_wmo_framing_does_not_consume_first_metar_as_bbb(self):
        row = self.decode(bulletin(METAR))[0]
        self.assertEqual(row['station_id'], 'KOUN')
        self.assertEqual(row['properties']['correction_revision'], 0)
        self.assertEqual(self.decode(bulletin(METAR, b'SAUS70 KWBC 111200 CCB'))[0]
                         ['properties']['correction_revision'], 2)

    def test_concatenated_bulletins_multiline_and_no_equals(self):
        rows = self.decode(bulletin(METAR.replace(b' FEW020 ', b'\n FEW020 ')) + bulletin(
            b'SPECI KOUN 111210Z VRB03KT 9999 NSC 21/11 Q1013'))
        self.assertEqual(len(rows), 2)
        self.assertIsNone(rows[1]['properties']['drct'])
        self.assertEqual(rows[1]['properties']['skyc'], '0/8')
        self.assertAlmostEqual(rows[1]['properties']['alti'], 29.914, places=2)

    def test_month_year_and_leap_boundaries(self):
        for reference, expected in [('2027-01-01T00:05:00Z', '2026-12-31T23:55:00Z'),
                                    ('2024-03-01T00:05:00Z', '2024-02-29T23:55:00Z')]:
            day = int(expected[8:10])
            self.assertEqual(report_time(day, 23, 55, utc_time(reference)), utc_time(expected))

    def test_missing_station_fails_whole_product(self):
        with self.assertRaisesRegex(ValueError, 'station position'):
            self.decode(METAR + b'\nZZZZ 111200Z 00000KT CAVOK 20/10 Q1013=')

    def test_mps_wind_obscuration_and_missing_values(self):
        row = self.decode(b'KOUN 111155Z 18010MPS 1000 VV002 M02/M04 Q1000=')[0]
        self.assertAlmostEqual(row['properties']['sknt'], 19.43844, places=4)
        self.assertEqual(row['properties']['skyc'], 'obsc')
        self.assertEqual(row['properties']['tmpc'], -2)

    def test_nil_and_unknown_format(self):
        self.assertEqual(self.decode(bulletin(b'METAR KOUN 111200Z NIL=')), [])
        with self.assertRaises(ValueError):
            self.decode(b'not a report')
        with self.assertRaises(ValueError):
            self.decode(b'BUFR binary-ish', 'marine')

    def test_concatenated_wmo_sequences_and_station_nil_preserve_valid_reports(self):
        content = (bulletin(METAR) + bulletin(b'METAR LIBA NIL=\nLIBE NIL=')
                   + bulletin(b'NIL=') + bulletin(METAR))
        rows = self.decode(content)
        self.assertEqual(len(rows), 2)
        self.assertTrue(all(row['station_id'] == 'KOUN' for row in rows))
        # A station NIL appended to a valid report must not discard that report.
        self.assertEqual(len(self.decode(METAR + b'\nLIBA NIL=')), 1)

    def test_legacy_canadian_sa_skip_is_explicit_and_does_not_skip_bad_metars(self):
        content = bulletin(METAR) + bulletin(
            b'WQS SA 1800 AUTO8 M M M 110/09/03/1409/M/M=', b'SACN94 CWAO 111800 RRB')
        with self.assertRaisesRegex(ValueError, 'unsupported Canadian SA'):
            self.decode(content)
        with self.assertLogs('backend.ingest_pipelines.common.decoders.surface', level='WARNING') as captured:
            rows = decode_product(content, 'metar', RECEIVED, STATIONS, skip_unsupported=True)
        self.assertEqual(len(rows), 1)
        self.assertIn('SACN94 CWAO', captured.output[0])
        with self.assertRaisesRegex(ValueError, 'station position'):
            decode_product(bulletin(METAR.replace(b'KOUN', b'ZZZZ')), 'metar', RECEIVED,
                           STATIONS, skip_unsupported=True)
        with self.assertRaises(ValueError):
            decode_product(bulletin(b'not a report'), 'metar', RECEIVED,
                           STATIONS, skip_unsupported=True)

    def test_canadian_sa_collections_with_nil_records_are_recognized(self):
        legacy = bulletin(b'CPY NIL=\nVXY SA 1200 AUTO8 M M M 091/03/-02/1706/M/='
                          b'\nCPBT RMK NIL=\nABT NIL=', b'SACN54 CWAO 111200')
        with self.assertRaisesRegex(ValueError, 'unsupported Canadian SA'):
            self.decode(legacy)
        with self.assertLogs('backend.ingest_pipelines.common.decoders.surface', level='WARNING') as captured:
            rows = decode_product(legacy + bulletin(METAR), 'metar', RECEIVED,
                                  STATIONS, skip_unsupported=True)
        self.assertEqual([row['station_id'] for row in rows], ['KOUN'])
        self.assertIn('(1 reports)', captured.output[0])
        # NIL-only collections have no observations even without the skip option.
        self.assertEqual(self.decode(bulletin(b'CPBT RMK NIL=\nCPY NIL=',
                                             b'SACN59 KWBC 111200')), [])
        # A valid METAR sharing a Canadian header must never be excluded.
        with self.assertRaisesRegex(ValueError, 'station position'):
            decode_product(bulletin(METAR.replace(b'KOUN', b'ZZZZ'), b'SACN54 CWAO 111200'),
                           'metar', RECEIVED, STATIONS, skip_unsupported=True)

    def test_missing_reference_error_explains_quarantine_with_csv_already_supplied(self):
        with self.assertRaisesRegex(ValueError, '--quarantine-dir'):
            self.decode(METAR.replace(b'KOUN', b'ZZZZ'))

    def test_ship_and_fixed_buoy_groups(self):
        row = self.decode(SHIP, 'marine')[0]
        self.assertEqual((row['lat'], row['lon']), (36.8, -122.4))
        self.assertEqual(row['properties']['sped'], 5)
        self.assertAlmostEqual(row['properties']['sknt'], 9.71922, places=4)
        self.assertEqual(row['properties']['sstc'], 16)
        self.assertEqual(row['properties']['whgt'], 1)
        self.assertEqual(row['properties']['wper'], 8)
        self.assertEqual(row['source_id'], 'SHIP')

    def test_land_synop_in_marine_archive_requires_explicit_skip(self):
        land = bulletin(b'AAXX 11124\n78550 42480 60904 10286 20244 30129 40134 84202='
                        b'\n333 84818 83076=', b'SNVG01 TUPJ 111200')
        content = bulletin(SHIP, b'SMVD20 KWNB 111200') + land + bulletin(BUOY)
        with self.assertRaisesRegex(ValueError, 'unsupported land SYNOP AAXX.*SNVG01 TUPJ'):
            self.decode(content, 'marine')
        with self.assertLogs('backend.ingest_pipelines.common.decoders.surface', level='WARNING') as captured:
            rows = decode_product(content, 'marine', RECEIVED, STATIONS, skip_unsupported=True)
        self.assertEqual([row['station_id'] for row in rows], ['46042', '44500'])
        self.assertIn('SNVG01 TUPJ', captured.output[0])
        self.assertIn('AAXX', captured.output[0])
        # The exclusion does not hide unknown text or mixed supported content.
        for body in (b'not a report', b'AAXX invalid date', b'AAXX 11124\nBBXX malformed'):
            with self.subTest(body=body), self.assertRaises(ValueError):
                decode_product(bulletin(body), 'marine', RECEIVED, STATIONS, skip_unsupported=True)

    def test_ship_inherited_marker_knots_and_exact_minutes(self):
        report = SHIP.replace(b'11121', b'11124').replace(b' 22200', b' 91150 22200').replace(b'=', b' 555 11150=')
        rows = self.decode(report + report.replace(b'BBXX ', b''), 'marine')
        self.assertEqual(len(rows), 2)
        self.assertAlmostEqual(rows[0]['properties']['sknt'], 5)
        self.assertEqual(rows[0]['valid_time'].minute, 50)
        self.assertAlmostEqual(rows[0]['properties']['wind_10m_ms'], 150 * 0.514444444444)

    def test_partial_ship_cloud_types_keep_amount_and_meteorological_fields(self):
        from pymetdecoder.synop import observations
        from pymetdecoder import code_tables
        import warnings
        # Exercise the missing-import case regardless of earlier tests or the
        # installed package's import fix, without permanently changing its namespace.
        with patch.dict(observations.__dict__), patch.dict(code_tables.__dict__):
            observations.__dict__.pop('pymetdecoder', None)
            code_tables.__dict__.pop('warnings', None)
            with warnings.catch_warnings(record=True) as captured:
                warnings.simplefilter('always')
                rows = self.decode(b'BBXX V7A6073 11124 99122 70803 41397 60714 '
                                   b'10290 20277 40215 50000 71011 86/// 22243 00280 20205 348// 40205 80280=', 'marine')
        row = rows[0]
        self.assertEqual(row['station_id'], 'V7A6073')
        self.assertEqual(row['properties']['tmpc'], 29)
        self.assertEqual(row['properties']['skyc'], '6/8')
        self.assertEqual(row['properties']['sknt'], 14)
        self.assertEqual(row['properties']['decoded']['cloud_types']['cloud_amount']['value'], 6)
        self.assertIn('86///', row['properties']['raw_report'])
        self.assertTrue(any('Cloud cover' in str(w.message) for w in captured))
        self.assertTrue(any('not a valid code' in str(w.message) for w in captured))
        self.assertFalse(any('not defined' in str(w.message) for w in captured))

    def test_special_ship_prefix_preserves_real_callsign_and_raw_modifier(self):
        raw = (b'BBXX SPREP UWBR5ZS 11124 99348 11397 43/// /2534 10109 20016 '
               b'40128 51003 7//// 8//// 91830 22221 0//// 2//// =')
        row = self.decode(raw, 'marine')[0]
        self.assertEqual(row['station_id'], 'UWBR5ZS')
        self.assertEqual((row['lat'], row['lon']), (34.8, 139.7))
        self.assertEqual(row['properties']['tmpc'], 10.9)
        self.assertEqual(row['properties']['report_modifier'], 'SPREP')
        self.assertIn('BBXX SPREP UWBR5ZS', row['properties']['raw_report'])
        storm = self.decode(raw.replace(b'SPREP', b'STORM'), 'marine')[0]
        self.assertEqual(storm['station_id'], 'UWBR5ZS')
        self.assertEqual(storm['properties']['report_modifier'], 'STORM')
        # SPREP can also be a callsign; only strip it when another callsign and
        # complete position/date groups follow it.
        ordinary = self.decode(SHIP.replace(b'46042', b'SPREP'), 'marine')[0]
        self.assertEqual(ordinary['station_id'], 'SPREP')
        self.assertNotIn('report_modifier', ordinary['properties'])

    def test_shef_skip_is_explicit_and_keeps_supported_marine_reports(self):
        shef = bulletin(b'RRSIWX\n:&&HADS SOR REPORT FOR USER IWX\n.A NILM4 20261111 DH1200/TWIRA 48.02\n',
                        b'SXUS23 KWOH 111200')
        content = bulletin(SHIP, b'SMVD20 KWNB 111200') + shef
        with self.assertRaisesRegex(ValueError, 'unsupported SHEF'):
            self.decode(content, 'marine')
        with self.assertLogs('backend.ingest_pipelines.common.decoders.surface', level='WARNING') as captured:
            rows = decode_product(content, 'marine', RECEIVED, STATIONS, skip_unsupported=True)
        self.assertEqual([row['station_id'] for row in rows], ['46042'])
        self.assertIn('SHEF', captured.output[0])
        self.assertIn('RRSIWX', captured.output[0])
        with self.assertRaises(ValueError):
            decode_product(bulletin(b'RRSIWX\nnot a SHEF record', b'SXUS23 KWOH 111200'),
                           'marine', RECEIVED, STATIONS, skip_unsupported=True)
        with self.assertRaisesRegex(ValueError, 'CSV'):
            decode_product(b'CMAN 11124 UNKNOWN 46/// /2705 10150=',
                           'marine', RECEIVED, STATIONS, skip_unsupported=True)
        from pymetdecoder import DecodeError
        with self.assertRaises(DecodeError):
            decode_product(b'BBXX malformed report', 'marine', RECEIVED,
                           STATIONS, skip_unsupported=True)

    def test_shef_revised_records_and_continuations_require_explicit_skip(self):
        for marker in ('.A', '.AR', '.B', '.BR', '.E', '.ER', '.A1', '.AR1', '.B1', '.BR1', '.E1', '.ER1'):
            with self.subTest(marker=marker):
                shef = bulletin((f'RRSIWX\n:&&HADS SOR REPORT FOR USER IWX\n'
                                 f'{marker} COMI3 20261111 DH1130/HGIRG/DIN15/M/M/M\n'
                                 ':END OF REPORT\n').encode('ascii'), b'SXUS23 KWOH 111200')
                with self.assertRaisesRegex(ValueError, 'unsupported SHEF'):
                    self.decode(shef, 'marine')
                rejected = []
                with self.assertLogs('backend.ingest_pipelines.common.decoders.surface', level='WARNING') as captured:
                    rows = decode_product(shef + bulletin(SHIP), 'marine', RECEIVED,
                                          STATIONS, skip_unsupported=True, on_error=rejected.append)
                self.assertEqual([row['station_id'] for row in rows], ['46042'])
                self.assertEqual(rejected, [])
                self.assertIn('SHEF', captured.output[0])
        # A near-match to a revision marker must not hide an unrecognized format.
        with self.assertRaises(ValueError):
            decode_product(bulletin(b'RRSIWX\n.ERROR not a SHEF record', b'SXUS23 KWOH 111200'),
                           'marine', RECEIVED, STATIONS, skip_unsupported=True)

    def test_cman_uses_csv_position(self):
        report = b'CMAN 11121 TEST1 46/// /2705 10150 20120 40133 22200 00160='
        row = self.decode(report, 'marine')[0]
        self.assertEqual((row['lat'], row['lon']), (35.25, -75.5))
        self.assertEqual(row['properties']['elevation'], 10)
        with self.assertRaisesRegex(ValueError, 'CSV'):
            decode_product(report, 'marine', RECEIVED)

    def test_exact_marine_time_rolls_back_at_midnight(self):
        raw = SHIP.replace(b'11121', b'11001').replace(b' 22200', b' 92350 22200')
        row = self.decode(raw, 'marine')[0]
        self.assertEqual(row['valid_time'], utc_time('2026-11-10T23:50:00Z'))

    def test_drifting_buoy_surface_and_high_precision_waves(self):
        row = self.decode(BUOY, 'marine')[0]
        self.assertEqual((row['lat'], row['lon']), (36.8, -122.4))
        self.assertEqual(row['valid_time'], utc_time('2026-11-11T11:55:00Z'))
        self.assertEqual(row['properties']['tmpc'], 15)
        self.assertEqual(row['properties']['sstc'], 16)
        self.assertEqual(row['properties']['wper'], 8.5)
        self.assertAlmostEqual(row['properties']['whgt'], 1.2)
        with self.assertRaisesRegex(ValueError, 'position'):
            self.decode(BUOY.replace(b'736800', b'7/////'), 'marine')

    def test_station_csv(self):
        with tempfile.TemporaryDirectory() as name:
            path = Path(name) / 'stations.csv'
            path.write_text('station_id,latitude,longitude,elevation\nKOUN,35.22,-97.45,357\n')
            self.assertEqual(load_stations(path)['KOUN'].altitude, 357)

    def test_cman_unknown_elevation_is_not_assumed_to_be_sea_level(self):
        with tempfile.TemporaryDirectory() as name:
            path = Path(name) / 'stations.csv'
            path.write_text('station_id,latitude,longitude,elevation\nNKLA2,52.972,-168.855,\n')
            stations = load_stations(path)
            row = decode_product(b'CMAN 11124 NKLA2 46/// /2705 10150 20120 40133=',
                                 'marine', RECEIVED, stations)[0]
            self.assertEqual((row['lat'], row['lon']), (52.972, -168.855))
            self.assertIsNone(row['properties']['elevation'])

    def test_international_complete_time_without_z_is_preserved_and_normalized(self):
        stations = {'HAAB': SimpleNamespace(latitude=8.9779, longitude=38.7993, altitude=2334)}
        raw = b'METAR HAAB 111200 06009KT 9999 SCT024 16/09 Q1031 NOSIG='
        row = decode_product(raw, 'metar', RECEIVED, stations)[0]
        self.assertEqual(row['valid_time'], RECEIVED)
        self.assertEqual(row['properties']['tmpc'], 16)
        self.assertEqual(row['properties']['drct'], 60)
        self.assertEqual(row['properties']['sknt'], 9)
        self.assertIn('111200 ', row['properties']['raw_report'])
        self.assertTrue(row['properties']['decoder_notes'])

    def test_global_metars_keep_mexico_and_alaska_identifiers(self):
        stations = {'MMGA': SimpleNamespace(latitude=27.725133, longitude=-107.652015, altitude=2479),
                    'PAAC': SimpleNamespace(latitude=61.9615, longitude=-162.9424, altitude=134)}
        raw = METAR.replace(b'KOUN', b'MMGA') + b'\n' + METAR.replace(b'KOUN', b'PAAC')
        rows = decode_product(raw, 'metar', RECEIVED, stations)
        self.assertEqual([row['station_id'] for row in rows], ['MMGA', 'PAAC'])
        self.assertEqual(rows[0]['lon'], -107.652015)
        self.assertEqual(rows[1]['lat'], 61.9615)

    def test_administrative_check_text_requires_explicit_exclusion(self):
        raw = bulletin(b'METAR\nCHECK\nTEXT\nNEW ENDING ADDED HAABYFYX', b'SAAO20 DRRN 111200 CCA')
        with self.assertRaisesRegex(ValueError, 'CHECK TEXT'):
            self.decode(raw)
        with self.assertLogs('backend.ingest_pipelines.common.decoders.surface', level='WARNING'):
            self.assertEqual(decode_product(raw, 'metar', RECEIVED, STATIONS, skip_unsupported=True), [])

    def test_ship_missing_weather_indicator_still_decodes_reported_weather(self):
        raw = (b'BBXX VRBX7 11121 99395 71450 4/698 53099 00395 10120 20012 '
               b'40196 51010 70211 84466 22225 00080 20304 316// 40504 80070=')
        row = self.decode(raw, 'marine')[0]
        self.assertEqual(row['station_id'], 'VRBX7')
        self.assertEqual(row['properties']['tmpc'], 12)
        # Preserve the extended 00fff speed in the report's declared m/s units;
        # do not invent a decimal point in its three-digit encoded value.
        self.assertEqual(row['properties']['sped'], 395)
        self.assertEqual(row['properties']['wwmo'], 2)
        self.assertIsNone(row['properties']['decoded']['weather_indicator'])
        self.assertIn('4/698', row['properties']['raw_report'])

    def test_invalid_position_report_is_retained_by_explicit_error_handler(self):
        invalid = SHIP.replace(b'71224', b'77210')
        with self.assertRaises(ValueError):
            self.decode(invalid + SHIP, 'marine')
        rejected = []
        rows = decode_product(invalid + SHIP, 'marine', RECEIVED, STATIONS, on_error=rejected.append)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]['lon'], -122.4)
        self.assertEqual(len(rejected), 1)
        self.assertIn('77210', rejected[0]['raw_report'])
        self.assertIn('station position', rejected[0]['error'])


class SurfaceSpoolTests(unittest.TestCase):
    def test_non_ascii_report_is_quarantined_losslessly_before_valid_reports_commit(self):
        bad = METAR.replace(b'FEW020', b'FEW020 \xfe')
        payload = bulletin(bad + METAR)
        with self.assertRaises(UnicodeDecodeError):
            decode_product(payload, 'metar', RECEIVED, STATIONS)
        with tempfile.TemporaryDirectory() as name:
            directory = Path(name)
            path = spool_product(io.BytesIO(payload), directory, 'metar', RECEIVED)
            quarantine = directory / 'quarantine'
            args = Namespace(command='drain', dry_run=False, stations=None, quarantine_dir=quarantine)
            engine = SimpleNamespace(dispose=AsyncMock())
            async def saved_before_insert(engine_arg, rows):
                saved = json.loads(next(quarantine.glob('*.ready.json')).read_text())
                self.assertEqual(saved['raw_product'].encode(saved['raw_product_encoding']), payload)
                self.assertEqual(len(saved['rejected_reports']), 1)
                self.assertIn('\xfe', saved['rejected_reports'][0]['raw_report'])
                self.assertEqual(len(rows), 1)
                self.assertNotIn('\xfe', rows[0]['properties']['raw_report'])
            with patch('backend.api.readers.surface_reports.load_stations', return_value=STATIONS), patch(
                    'backend.data_access.postgres.engine.get_engine', return_value=engine), patch(
                    'backend.ingest_pipelines.observations.surface.run.insert_rows', side_effect=saved_before_insert) as insert:
                self.assertEqual(asyncio.run(process([path], args)), 0)
            insert.assert_awaited_once()

    def test_quarantine_is_durable_before_commit_and_keeps_original_bytes(self):
        with tempfile.TemporaryDirectory() as name:
            directory = Path(name)
            payload = bulletin(METAR + METAR.replace(b'KOUN', b'ZZZZ'))
            path = spool_product(io.BytesIO(payload), directory, 'metar', RECEIVED)
            quarantine = directory / 'quarantine'
            args = Namespace(command='drain', dry_run=False, stations=None, quarantine_dir=quarantine)
            engine = SimpleNamespace(dispose=AsyncMock())

            async def saved_before_insert(engine_arg, rows):
                artifacts = list(quarantine.glob('*.ready.json'))
                self.assertEqual(len(artifacts), 1)
                saved = json.loads(artifacts[0].read_text())
                self.assertEqual(saved['raw_product'].encode('ascii'), payload)
                self.assertEqual(len(saved['rejected_reports']), 1)
                self.assertIn('ZZZZ', saved['rejected_reports'][0]['raw_report'])
                self.assertEqual(len(rows), 1)

            with patch('backend.api.readers.surface_reports.load_stations', return_value=STATIONS), patch(
                    'backend.data_access.postgres.engine.get_engine', return_value=engine), patch(
                    'backend.ingest_pipelines.observations.surface.run.insert_rows', side_effect=saved_before_insert) as insert:
                self.assertEqual(asyncio.run(process([path], args)), 0)
            insert.assert_awaited_once()
            self.assertFalse(path.exists())

    def test_quarantine_failure_prevents_database_write_and_retains_input(self):
        with tempfile.TemporaryDirectory() as name:
            directory = Path(name)
            path = spool_product(io.BytesIO(METAR + METAR.replace(b'KOUN', b'ZZZZ')), directory, 'metar', RECEIVED)
            args = Namespace(command='drain', dry_run=False, stations=None, quarantine_dir=directory/'rejected')
            with patch('backend.api.readers.surface_reports.load_stations', return_value=STATIONS), patch(
                    'backend.ingest_pipelines.observations.surface.run.quarantine_product', side_effect=OSError('disk full')), patch(
                    'backend.data_access.postgres.engine.get_engine') as engine:
                self.assertEqual(asyncio.run(process([path], args)), 1)
            engine.assert_not_called()
            self.assertTrue(path.exists())

    def test_quarantine_dry_run_writes_no_artifacts(self):
        with tempfile.TemporaryDirectory() as name:
            directory = Path(name)
            path = spool_product(io.BytesIO(METAR + METAR.replace(b'KOUN', b'ZZZZ')), directory, 'metar', RECEIVED)
            args = Namespace(command='drain', dry_run=True, stations=None, quarantine_dir=directory/'rejected')
            with patch('backend.api.readers.surface_reports.load_stations', return_value=STATIONS), patch('builtins.print'), patch(
                    'backend.data_access.postgres.engine.get_engine') as engine:
                self.assertEqual(asyncio.run(process([path], args)), 0)
            engine.assert_not_called()
            self.assertTrue(path.exists())
            self.assertFalse(args.quarantine_dir.exists())

    def test_spool_cli_runs_without_third_party_packages(self):
        with tempfile.TemporaryDirectory() as name:
            result = subprocess.run([sys.executable, '-S', '-m',
                'backend.ingest_pipelines.observations.surface.run', 'spool', '--type', 'metar',
                '--spool', name], input=METAR, capture_output=True,
                cwd=Path(__file__).resolve().parents[3])
            self.assertEqual(result.returncode, 0, result.stderr)
            paths = list(Path(name).glob('*.ready'))
            self.assertEqual(len(paths), 1)
            self.assertEqual(read_spooled(paths[0])[0], METAR)

    def test_roundtrip_and_integrity(self):
        with tempfile.TemporaryDirectory() as name:
            directory = Path(name)
            path = spool_product(io.BytesIO(METAR), directory, 'metar', RECEIVED)
            self.assertEqual(read_spooled(path), (METAR, 'metar', RECEIVED))
            self.assertFalse(list(directory.glob('*.part')))
            path.write_bytes(path.read_bytes()[:-1])
            with self.assertRaisesRegex(ValueError, 'truncated'):
                read_spooled(path)

    def test_empty_input_never_published(self):
        with tempfile.TemporaryDirectory() as name:
            with self.assertRaises(ValueError):
                spool_product(io.BytesIO(b''), Path(name), 'metar')
            self.assertEqual(list(Path(name).iterdir()), [])

    def test_dry_run_and_failure_retain_product(self):
        with tempfile.TemporaryDirectory() as name:
            path = spool_product(io.BytesIO(METAR), Path(name), 'metar', RECEIVED)
            args = Namespace(command='drain', dry_run=True, stations=None)
            with patch('backend.api.readers.surface_reports.load_stations', return_value=STATIONS), patch('builtins.print'):
                self.assertEqual(asyncio.run(process([path], args)), 0)
            self.assertTrue(path.exists())
            args.dry_run = False
            with patch('backend.api.readers.surface_reports.load_stations', return_value=STATIONS), patch(
                    'backend.data_access.postgres.engine.get_engine', side_effect=RuntimeError('offline')):
                self.assertEqual(asyncio.run(process([path], args)), 1)
            self.assertTrue(path.exists())

    def test_committed_product_removed_and_nil_needs_no_database(self):
        with tempfile.TemporaryDirectory() as name:
            path = spool_product(io.BytesIO(b'METAR KOUN 111200Z NIL='), Path(name), 'metar', RECEIVED)
            args = Namespace(command='drain', dry_run=False, stations=None)
            self.assertEqual(asyncio.run(process([path], args)), 0)
            self.assertFalse(path.exists())

    def test_missing_identity_index_is_actionable_without_leaking_database_details(self):
        from sqlalchemy.exc import ProgrammingError
        secret = 'postgresql+asyncpg://private:password@database/private'
        error = ProgrammingError('private statement', {'connection': secret},
                                 SimpleNamespace(sqlstate='42P10'))
        with tempfile.TemporaryDirectory() as name:
            path = spool_product(io.BytesIO(METAR), Path(name), 'metar', RECEIVED)
            args = Namespace(command='drain', dry_run=False, stations=None)
            with patch('backend.api.readers.surface_reports.load_stations', return_value=STATIONS), patch(
                    'backend.data_access.postgres.engine.get_engine', side_effect=error), self.assertLogs('surface_ingest', level='ERROR') as captured:
                self.assertEqual(asyncio.run(process([path], args)), 1)
            self.assertTrue(path.exists())
            message = '\n'.join(captured.output)
            self.assertIn('SQLSTATE 42P10', message)
            self.assertIn('013_surface_identity.sql', message)
            self.assertNotIn(secret, message)
            self.assertNotIn('private statement', message)


@unittest.skipUnless(os.environ.get('SURFACE_TEST_DSN'), 'requires a disposable Timescale/PostGIS database')
class SurfaceDatabaseTests(unittest.TestCase):
    def test_concurrent_retransmission_correction_and_rollback(self):
        from sqlalchemy import text
        from sqlalchemy.ext.asyncio import create_async_engine
        async def run():
            engine = create_async_engine(os.environ['SURFACE_TEST_DSN'])
            station = 'test-' + uuid.uuid4().hex
            rows = decode_product(METAR, 'metar', RECEIVED, STATIONS)
            rows[0]['station_id'] = station
            try:
                await asyncio.gather(insert_rows(engine, rows), insert_rows(engine, rows))
                corrected = {**rows[0], 'properties': {**rows[0]['properties'], 'tmpc': 22,
                            'raw_report': 'corrected', 'correction_revision': 1}}
                await insert_rows(engine, [corrected])
                # Identical content carrying a stronger correction must still
                # advance correction priority.
                stronger = {**corrected, 'properties': {**corrected['properties'], 'correction_revision': 2}}
                await insert_rows(engine, [stronger])
                obsolete = {**corrected, 'properties': {**corrected['properties'], 'tmpc': 24, 'raw_report': 'obsolete'}}
                await insert_rows(engine, [obsolete])
                await insert_rows(engine, rows)  # older original must not overwrite COR
                async with engine.connect() as conn:
                    result = (await conn.execute(text('SELECT properties FROM points WHERE station_id=:s'), {'s': station})).scalars().all()
                    self.assertEqual(len(result), 1)
                    self.assertEqual(result[0]['tmpc'], 22)
                    self.assertEqual(result[0]['correction_revision'], 2)
                broken = {**rows[0], 'station_id': station + '-rollback'}
                with self.assertRaises(Exception):
                    await insert_rows(engine, [broken, {**broken, 'valid_time': RECEIVED, 'lon': 'bad'}])
                async with engine.connect() as conn:
                    self.assertEqual((await conn.execute(text('SELECT count(*) FROM points WHERE station_id=:s'), {'s': station + '-rollback'})).scalar(), 0)
            finally:
                async with engine.begin() as conn:
                    await conn.execute(text('DELETE FROM points WHERE station_id IN (:s, :r)'), {'s': station, 'r': station + '-rollback'})
                await engine.dispose()
        asyncio.run(run())
