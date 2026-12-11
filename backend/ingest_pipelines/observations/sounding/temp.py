"""Decode and reconstruct land TEMP/PILOT soundings from text bulletins."""

from __future__ import annotations

from dataclasses import asdict
from datetime import datetime, timedelta, timezone
from enum import Enum
import hashlib
import json
import math

from fm35_decoder import Platform, iter_bulletins, iter_reports, merge_parts, parse_report
from fm35_decoder.bulletin import nominal_time

from backend.ingest_pipelines.common.decoders.surface import report_time


DECODER_VERSION = "fm35-decoder-2.0.2"


def _jsonable(value):
    if isinstance(value, Enum):
        return value.value
    if isinstance(value, datetime):
        return value.isoformat()
    if isinstance(value, dict):
        return {key: _jsonable(item) for key, item in value.items()}
    if isinstance(value, (tuple, list)):
        return [_jsonable(item) for item in value]
    if isinstance(value, float) and not math.isfinite(value):
        raise ValueError("decoder returned a non-finite value")
    return value


def _revision_rank(report):
    bbb = report.header.bbb if report.header else ""
    if not bbb or bbb.startswith("RR"):
        return None
    if len(bbb) == 3 and bbb[:2] in ("CC", "AA") and bbb[2].isalpha():
        return bbb[:2], bbb[2]
    raise ValueError(f"unsupported bulletin revision indicator: {bbb}")


def _select_part(previous, candidate):
    old, new = _revision_rank(previous), _revision_rank(candidate)
    if previous.header and candidate.header:
        if (previous.header.ttaaii, previous.header.cccc) != (
            candidate.header.ttaaii, candidate.header.cccc
        ):
            raise ValueError("conflicting reports from different bulletin origins")
    if old is None and new is not None:
        return candidate
    if new is None and old is not None:
        return previous
    if old is not None and new is not None and old[0] == new[0] and old[1] != new[1]:
        return candidate if new[1] > old[1] else previous
    if previous.text == candidate.text:
        return previous
    raise ValueError("ambiguous conflicting reports for the same sounding part")


def decode_temp_bulletins(source: str, reference_time: datetime) -> list[dict]:
    """Return reconstructed profiles for a batch of land TEMP/PILOT bulletins.

    The caller must retain and replay all parts for a sounding when another part
    or correction arrives. Observation times are grouped exactly, not rounded.
    """
    if reference_time.tzinfo is None or reference_time.utcoffset() is None:
        raise ValueError("reference_time must include a UTC offset")
    reference_time = reference_time.astimezone(timezone.utc)
    groups = {}
    found = False
    for bulletin in iter_bulletins(source):
        for text in iter_reports(bulletin.text):
            found = True
            report = parse_report(text, bulletin.header, reference_time)
            if report.platform is not Platform.LAND:
                raise ValueError("only land TEMP/PILOT reports are supported")
            if not 0 <= report.obs_hour <= 24:
                raise ValueError("invalid observation hour")
            report.obs_time = report_time(
                report.obs_day, report.obs_hour % 24, 0, reference_time
            ) + timedelta(days=report.obs_hour // 24)
            report.nominal_time = nominal_time(report.obs_time)
            key = (report.station_id, report.obs_time)
            parts = groups.setdefault(key, {})
            if report.part in parts:
                parts[report.part] = _select_part(parts[report.part], report)
            else:
                parts[report.part] = report
    if not found:
        raise ValueError("no TEMP/PILOT reports found")

    result = []
    for (station, obs_time), parts in sorted(groups.items()):
        selected = sorted(parts.values(), key=lambda report: report.part.value)
        merged = merge_parts(selected, interpolate=False)
        reports = [_jsonable(asdict(report)) for report in selected]
        identity = json.dumps(reports, sort_keys=True, separators=(",", ":"), allow_nan=False)
        result.append({
            "station_id": station,
            "observation_time": obs_time.isoformat(),
            "revision": hashlib.sha256(identity.encode("utf-8")).hexdigest(),
            "decoder": DECODER_VERSION,
            "source_sha256": hashlib.sha256(source.encode("utf-8")).hexdigest(),
            "units": {
                "pressure": "Pa", "height": "m geopotential",
                "temperature": "K", "dewpoint": "K",
                "wind_direction": "degree", "wind_speed": "m/s",
                "missing_layer_pressure": "hPa",
            },
            "levels": [_level(level) for level in merged.profile],
            "height_winds": [_level(level) for level in merged.height_winds],
            "missing_layers": _jsonable([asdict(layer) for layer in merged.missing_layers]),
            "reports": reports,
        })
    return _jsonable(result)


def _level(level):
    return {
        "pressure": None if level.pressure_hpa is None else level.pressure_hpa * 100,
        "height": level.height_m,
        "temperature": None if level.temp_c is None else level.temp_c + 273.15,
        "dewpoint": None if level.dewpoint_c is None else level.dewpoint_c + 273.15,
        "wind_direction": level.wind_dir_deg,
        "wind_speed": level.wind_speed_ms,
        "level_type": level.level_type.value,
        "derived": list(level.derived),
    }


def decode_vertical_profile_bulletins(source: str, reference_time: datetime) -> dict:
    """Decode TEMP/PILOT text and return a vertical-profile-v1 collection."""
    from backend.ingest_pipelines.common.profiles import (
        ProfileCollection,
        temp_profile_to_vertical_profile,
    )

    decoded = decode_temp_bulletins(source, reference_time)
    profiles = tuple(temp_profile_to_vertical_profile(profile) for profile in decoded)
    revisions = tuple(profile.identity.revision for profile in profiles)
    return ProfileCollection(
        resolved_input_revisions=revisions,
        completeness="complete" if profiles else "no_profiles",
        profiles=profiles,
    ).to_dict()
