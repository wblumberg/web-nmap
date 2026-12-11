"""Regression cases for the text upper-air observation adapter."""

from datetime import datetime, timezone
import json
import subprocess
import sys

import pytest

from backend.ingest_pipelines.observations.sounding.temp import (
    decode_temp_bulletins,
    decode_vertical_profile_bulletins,
)


REFERENCE = datetime(2026, 12, 10, 12, 5, tzinfo=timezone.utc)
TTAA = "TTAA 10121 72357 99986 20050 27010 92800 15030 28020 85570 10020 29025 77999="
TTBB = "TTBB 10121 72357 00986 20050 11950 18040 22880 13030 21212 11900 27020="
TTCC = "TTCC 10123 72357 70865 71568 15020 50064 67574 12519 30380 58383 08535 88906 77162 26018="
TTDD = "TTDD 1012/ 72357 11906 77162 22585 70370 33542 70970 21212 11935 27020="


def bulletin(text, bbb=""):
    return f"USUS01 KAAA 101200 {bbb}\n{text}\n"


def test_merges_four_parts_preserving_native_measurements_and_units():
    profile, = decode_temp_bulletins(bulletin(" ".join((TTAA, TTBB, TTCC, TTDD))), REFERENCE)
    rows = {level["pressure"]: level for level in profile["levels"]}
    assert profile["station_id"] == "72357"
    assert profile["observation_time"] == "2026-12-10T12:00:00+00:00"
    assert {report["part"] for report in profile["reports"]} == {"TTAA", "TTBB", "TTCC", "TTDD"}
    assert rows[98600]["temperature"] == pytest.approx(293.15)
    assert rows[98600]["dewpoint"] == pytest.approx(288.15)
    assert rows[92500]["height"] == 800
    assert rows[95000]["wind_speed"] is None
    assert rows[90000]["temperature"] is None
    assert rows[90000]["wind_speed"] == 20
    assert "height_m" in rows[95000]["derived"]
    assert rows[7000]["height"] == 18650
    assert rows[9060]["temperature"] == pytest.approx(196.05)
    assert rows[5850]["wind_speed"] is None
    assert [row["pressure"] for row in profile["levels"]] == sorted(rows, reverse=True)
    json.dumps(profile, allow_nan=False)


def test_exact_off_hours_and_month_rollover_do_not_merge():
    source = "TTBB 31121 72357 00986 20050= TTBB 31131 72357 00986 21050="
    profiles = decode_temp_bulletins(source, datetime(2027, 1, 2, tzinfo=timezone.utc))
    assert [p["observation_time"] for p in profiles] == [
        "2026-12-31T12:00:00+00:00", "2026-12-31T13:00:00+00:00"
    ]
    assert profiles[0]["reports"][0]["obs_time"].startswith("2026-12-31")


def test_corrections_are_order_independent_and_create_new_revision():
    corrected = TTAA.replace("20050", "22050")
    original = bulletin(TTAA)
    correction_a = bulletin(corrected, "CCA")
    correction_b = bulletin(TTAA.replace("20050", "24050"), "CCB")
    one, = decode_temp_bulletins(original, REFERENCE)
    a, = decode_temp_bulletins(original + correction_a + correction_b, REFERENCE)
    b, = decode_temp_bulletins(correction_b + original + correction_a, REFERENCE)
    assert a["revision"] == b["revision"] != one["revision"]
    assert next(row for row in a["levels"] if row["pressure"] == 98600)["temperature"] == pytest.approx(297.15)


def test_ambiguous_duplicates_and_bad_reports_fail_explicitly():
    with pytest.raises(ValueError, match="ambiguous"):
        decode_temp_bulletins(bulletin(TTAA) + bulletin(TTAA.replace("20050", "22050")), REFERENCE)
    with pytest.raises(ValueError):
        decode_temp_bulletins("TTAA BAD HEADER=", REFERENCE)
    with pytest.raises(ValueError, match="no TEMP"):
        decode_temp_bulletins("unrecognized data", REFERENCE)
    with pytest.raises(ValueError, match="UTC offset"):
        decode_temp_bulletins(TTAA, REFERENCE.replace(tzinfo=None))


def test_nil_correction_does_not_restore_original_part():
    profiles = decode_temp_bulletins(bulletin(TTAA) + bulletin("TTAA 10121 72357 NIL=", "CCA"), REFERENCE)
    assert profiles[0]["levels"] == []
    assert profiles[0]["reports"][0]["nil"] is True


def test_missing_layers_and_knots_are_retained():
    message = (
        "TTBB 60121 72357 00951 16805 11900 14420 22/// ///// 33700 02041 "
        "21212 00951 09017 11940 08543 22850 10020 33/// ///// 44600 27030="
    )
    profile, = decode_temp_bulletins(message, REFERENCE)
    assert len(profile["missing_layers"]) == 2
    row = next(row for row in profile["levels"] if row["pressure"] == 94000)
    assert row["temperature"] is None
    assert row["wind_speed"] == pytest.approx(43 * 0.5144444444)
    assert profile["reports"][0]["wind_unit"] == "kt"


def test_pilot_height_winds_remain_when_no_pressure_profile_exists():
    message = "PPBB 10120 72357 90023 09004 09011 08020="
    profile, = decode_temp_bulletins(message, REFERENCE)
    assert profile["levels"] == []
    assert [level["height"] for level in profile["height_winds"]] == [0, 609.6, 914.4]
    assert profile["height_winds"][1]["wind_speed"] == 11


def test_cli_reads_bulletins_from_stdin():
    result = subprocess.run(
        [sys.executable, "-m", "backend.ingest_pipelines.observations.sounding.run",
         "--reference-time", "2026-12-10T12:05:00Z"],
        input=bulletin(TTAA + " " + TTBB), text=True, capture_output=True, check=True,
    )
    assert json.loads(result.stdout)[0]["station_id"] == "72357"


def test_canonical_profile_contract_preserves_units_and_separate_sample_sets():
    collection = decode_vertical_profile_bulletins(
        bulletin(" ".join((TTAA, TTBB, TTCC, TTDD))), REFERENCE
    )

    assert collection["schema_version"] == "vertical-profile-v1"
    assert collection["completeness"] == "complete"
    assert len(collection["profiles"]) == 1

    profile = collection["profiles"][0]
    assert profile["identity"]["kind"] == "observed"
    assert profile["identity"]["source_id"] == "observed-temp"
    assert profile["times"]["observation_time"] == "2026-12-10T12:00:00+00:00"
    assert profile["location"]["station_id"] == "72357"
    assert profile["location"]["latitude"] is None
    assert profile["location"]["longitude"] is None
    assert profile["provenance"]["decoder"] == "fm35-decoder-2.0.2"
    assert len(profile["provenance"]["input_sha256"]) == 64

    sets = {item["name"]: item for item in profile["sample_sets"]}
    thermodynamic = sets["thermodynamic"]
    pressure_wind = sets["wind-pressure"]

    assert thermodynamic["coordinate"]["unit"] == "Pa"
    assert thermodynamic["variables"]["temperature"]["unit"] == "K"
    assert thermodynamic["variables"]["dewpoint"]["unit"] == "K"
    assert thermodynamic["variables"]["geopotential_height"]["unit"] == "m geopotential"
    assert pressure_wind["variables"]["wind_speed"]["unit"] == "m/s"
    assert pressure_wind["variables"]["wind_direction"]["unit"] == "degree"
