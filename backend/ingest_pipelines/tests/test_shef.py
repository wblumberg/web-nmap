"""SHEF ingestion in mixed marine archives, including sparse corrections."""
from datetime import datetime, timedelta, timezone
import json
from types import SimpleNamespace
from unittest.mock import patch

import pytest

pytest.importorskip('shef.shef_parser')

from backend.ingest_pipelines.common.decoders.shef import merge_properties
from backend.ingest_pipelines.common.decoders.surface import decode_product


RECEIVED = datetime(2026, 11, 23, 23, 5, tzinfo=timezone.utc)
STATIONS = {'TEST1': SimpleNamespace(latitude=41.0, longitude=-85.0, altitude=None)}


def decode(body, **kwargs):
    return decode_product(body.encode('ascii'), 'marine', RECEIVED,
                          shef_stations=STATIONS, skip_unsupported=True, **kwargs)


def test_marine_skip_option_keeps_shef_measurements_and_metadata():
    body = 'SXUS23 KWOH 232300\nRRSIWX\n.A TEST1 20261123 Z DH2300/HGIRG 2.5/TWIRA 48.02\n'
    row, = decode(body)
    assert row['source_id'] == 'SHEF'
    assert row['valid_time'] == RECEIVED.replace(minute=0)
    assert (row['lat'], row['lon']) == (41.0, -85.0)
    props = row['properties']
    assert props['stage_ft'] == 2.5
    assert props['sstc'] == pytest.approx(8.9)
    assert set(props['shef']) == {'HGIRGZZ_0', 'TWIRAZZ_0'}
    stage = props['shef']['HGIRGZZ_0']
    assert stage['units'] == 'ft'
    assert stage['original_code'] == 'HGIRG'
    assert stage['bulletin_header'] == 'SXUS23 KWOH 232300'
    assert '/HGIRG 2.5/TWIRA 48.02' in stage['raw_report']
    json.dumps(props, allow_nan=False)


def test_unknown_shef_station_is_strict_or_explicitly_quarantined():
    body = ('.A UNKNOWN 20261123 Z DH2300/HGIRG 2.5\n'
            '.A TEST1 20261123 Z DH2300/HGIRG 3.5\n')
    with pytest.raises(ValueError, match='SHEF station UNKNOWN'):
        decode(body)
    rejected = []
    row, = decode(body, on_error=rejected.append)
    assert row['station_id'] == 'TEST1'
    assert len(rejected) == 1
    assert rejected[0]['raw_report'].startswith('.A UNKNOWN ')
    assert '--shef-stations' in rejected[0]['error']


def test_missing_parser_fails_even_with_quarantine_enabled():
    rejected = []
    with patch.dict('sys.modules', {'shef.shef_parser': None}):
        with pytest.raises(ValueError, match='shef-parser==1.11.0'):
            decode('.A TEST1 20261123 Z DH2300/HGIRG 2.5\n', on_error=rejected.append)
    assert rejected == []


def test_sparse_revision_preserves_other_sensors_and_survives_original_replay():
    header = 'SXUS23 KWOH 232300\n'
    original_body = header + '.A TEST1 20261123 Z DH2300/HGIRG 2.5/TWIRA 48.02\n'
    original, = decode(original_body)
    revision, = decode(header + '.AR TEST1 20261123 Z DH2300/HGIRG 3.5\n')
    merged = merge_properties(original['properties'], revision['properties'])
    assert merged['stage_ft'] == 3.5
    assert merged['water_tmpf'] == 48.02
    assert merged['shef']['HGIRGZZ_0']['revised'] is True
    replay, = decode_product(original_body.encode('ascii'),
                             'marine', RECEIVED + timedelta(hours=1), shef_stations=STATIONS)
    assert merge_properties(merged, replay['properties']) == merged


def test_si_temperature_and_missing_values_retain_explicit_units():
    row, = decode('.A TEST1 20261123 Z DH2300/DUS/TAIRZ 20/HGIRG M\n')
    props = row['properties']
    assert props['tmpc'] == pytest.approx(20)
    assert props['shef']['TAIRZZZ_0']['units'] == 'F'
    assert props['shef']['TAIRZZZ_0']['value'] == pytest.approx(68)
    assert props['shef']['HGIRGZZ_0']['value'] is None
    assert 'stage_ft' not in props
