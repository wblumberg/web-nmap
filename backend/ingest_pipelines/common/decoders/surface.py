"""Decode text METAR/SPECI, FM-13 SHIP, CMAN and FM-18 BUOY reports.

No GEMPAK runtime or tables are used. MetPy supplies METAR decoding and
station metadata; pymetdecoder supplies FM-13 decoding. FM-18 surface groups
are decoded here. Full source reports and library output are retained.
"""

import csv
import logging
import math
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path

UTC = timezone.utc
HEADER = re.compile(r"(?m)^[ \t]*([A-Z]{4}\d{2})[ \t]+([A-Z0-9]{4})[ \t]+(\d{6})(?:[ \t]+([A-Z]{3}))?[ \t]*\n")
METAR_START = re.compile(r"(?<!\S)(?:(?:METAR|SPECI)\s+)?(?:COR\s+)?[A-Z0-9]{4}\s+(?:COR\s+)?(?:\d{6}Z?|NIL)\b")
MARKER = "python-surface-v1"
LOG = logging.getLogger(__name__)


def utc_time(value: str) -> datetime:
    dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if dt.tzinfo is None:
        raise ValueError("time must include a UTC offset or Z")
    return dt.astimezone(UTC)


def report_time(day: int, hour: int, minute: int, reference: datetime) -> datetime:
    """Resolve day-only WMO dates across month/year boundaries."""
    candidates = []
    for offset in (-1, 0, 1):
        month_index = reference.year * 12 + reference.month - 1 + offset
        year, month0 = divmod(month_index, 12)
        try:
            candidates.append(datetime(year, month0 + 1, day, hour, minute, tzinfo=UTC))
        except ValueError:
            continue
    if not candidates:
        raise ValueError("invalid report date/time")
    return min(candidates, key=lambda dt: abs(dt - reference))


def clean(value):
    if isinstance(value, dict):
        return {str(k): clean(v) for k, v in value.items()}
    if isinstance(value, (tuple, list)):
        return [clean(v) for v in value]
    if isinstance(value, float) and (not math.isfinite(value) or value == -9999):
        return None
    if hasattr(value, "item"):
        return clean(value.item())
    return value


def load_stations(path: Path | None) -> dict:
    """CSV overrides: station_id,latitude,longitude,elevation (meters; blank means unknown)."""
    if path is None:
        return {}
    from types import SimpleNamespace
    stations = {}
    with path.open(newline="") as stream:
        for row in csv.DictReader(stream):
            lat, lon = float(row["latitude"]), float(row["longitude"])
            if not (-90 <= lat <= 90 and -180 <= lon <= 180):
                raise ValueError(f"invalid coordinates for {row['station_id']}")
            elevation = row.get('elevation')
            altitude = float(elevation) if elevation not in (None, '') else None
            if altitude is not None and not math.isfinite(altitude):
                raise ValueError(f"invalid elevation for {row['station_id']}")
            stations[row["station_id"].strip().upper()] = SimpleNamespace(
                latitude=lat, longitude=lon, altitude=altitude)
    return stations


def _get(data, *keys):
    for key in keys:
        if not isinstance(data, dict):
            return None
        data = data.get(key)
    return data


def _number(group: str, scale=1):
    return int(group) * scale if group.isdigit() else None


def _signed(group: str):
    if len(group) != 4 or group[0] not in "01" or not group[1:].isdigit():
        return None
    return int(group[1:]) / 10 * (-1 if group[0] == "1" else 1)


def _sky(value):
    return f"{int(value)}/8" if value is not None and 0 <= value <= 8 else ("obsc" if value == 9 else None)


def decode_metar(raw: str, reference: datetime, stations: dict) -> tuple:
    from collections import ChainMap
    from metpy.io import station_info
    from metpy.io.metar import parse_metar
    date = re.search(r"\b(\d{2})(\d{2})(\d{2})Z?\b", raw)
    if date is None:
        raise ValueError("METAR has no observation time")
    valid = report_time(*(int(g) for g in date.groups()), reference)
    # MetPy's grammar accepts the standard COR position after the date.
    normalized = re.sub(r"^(METAR|SPECI)\s+", "", raw)
    normalized = re.sub(r"^COR\s+", "", normalized)
    normalized = re.sub(r"^([A-Z0-9]{4})\s+COR\s+", r"\1 ", normalized)
    # Some international bulletins omit the UTC suffix while still supplying
    # all six DDHHMM digits. Retain the original text and make that UTC explicit.
    missing_utc_suffix = not date[0].endswith('Z')
    if missing_utc_suffix:
        normalized = re.sub(r'^(\S+\s+\d{6})(?=\s|$)', r'\1Z', normalized, count=1)
    obs = parse_metar(normalized, valid.year, valid.month,
                      station_metadata=ChainMap(stations, station_info))
    props = {
        "tmpc": obs.temperature, "dwpc": obs.dewpoint,
        "sknt": obs.wind_speed, "drct": obs.wind_direction, "gust": obs.wind_gust,
        "alti": obs.altimeter, "vsby": obs.visibility / 1609.344,
        "wnum": obs.current_wx1_symbol, "skyc": _sky(obs.cloudcover),
        "elevation": obs.elevation, "remarks": obs.remarks,
        "weather": [obs.current_wx1, obs.current_wx2, obs.current_wx3],
        "cloud_layers": [{"cover": getattr(obs, f"skyc{i}"),
                          "height_ft": getattr(obs, f"skylev{i}")} for i in range(1, 5)],
    }
    if missing_utc_suffix:
        props['decoder_notes'] = ['UTC suffix Z supplied for complete DDHHMM group']
    if any(layer["cover"] == "VV" for layer in props["cloud_layers"]):
        props["skyc"] = "obsc"
    ceiling = [layer["height_ft"] for layer in props["cloud_layers"]
               if layer["cover"] in ("BKN", "OVC", "VV") and math.isfinite(layer["height_ft"])]
    props["ceil"] = min(ceiling) / 100 if ceiling else None
    # Standard US remark groups; retain unparsed remarks for other extensions.
    for group in obs.remarks.split():
        if re.fullmatch(r"SLP\d{3}", group):
            value = int(group[3:]) / 10
            props["pmsl"] = value + (1000 if value < 50 else 900)
        elif re.fullmatch(r"T[01]\d{3}[01]\d{3}", group):
            props["tmpc"], props["dwpc"] = _signed(group[1:5]), _signed(group[5:9])
        elif re.fullmatch(r"P\d{4}", group):
            props["p01i"] = int(group[1:]) / 100
            props["p01i_trace"] = group == "P0000"
        elif re.fullmatch(r"[67]\d{4}", group):
            key = "p24i" if group[0] == "7" else ("p03i" if valid.hour % 6 else "p06i")
            props[key] = int(group[1:]) / 100
        elif re.fullmatch(r"[12][01]\d{3}", group):
            props["t6xc" if group[0] == "1" else "t6nc"] = _signed(group[1:])
    return obs.station_id, valid, obs.latitude, obs.longitude, props


def decode_ship(raw: str, reference: datetime, stations: dict, cman_time=None) -> tuple:
    import warnings
    import pymetdecoder
    from pymetdecoder import code_tables
    from pymetdecoder.synop import SYNOP, observations
    # pymetdecoder 0.2.1 omitted this import in observations.py. Valid partial
    # cloud groups (e.g. 86///) reach a warning branch referencing that name.
    # Upstream has added the import; supply it only when missing, preserving
    # the original decoder and warnings without changing the installed package.
    if not hasattr(observations, 'pymetdecoder'):
        observations.pymetdecoder = pymetdecoder
    # The same installed release also references warnings without importing it
    # in code_tables.py. Keep invalid optional codes as explicit warnings.
    if not hasattr(code_tables, 'warnings'):
        code_tables.warnings = warnings
    if not getattr(observations.WeatherIndicator, '_webnmap_missing_guard', False):
        original_indicator = observations.WeatherIndicator

        class MissingSafeWeatherIndicator(original_indicator):
            # SYNOP unconditionally subscripts this optional result when group
            # 7 is present. Preserve an unknown value instead of inventing ix.
            _webnmap_missing_guard = True

            def decode(self, raw, **kwargs):
                result = super().decode(raw, **kwargs)
                return result if result is not None else {'value': None}

        observations.WeatherIndicator = MissingSafeWeatherIndicator
    parts = raw.split()
    special_report = (len(parts) >= 6 and parts[0] == 'BBXX' and parts[1] in ('SPREP', 'STORM')
                      and re.fullmatch(r'[A-Z0-9]{3,}', parts[2])
                      and re.fullmatch(r'\d{5}', parts[3])
                      and re.fullmatch(r'99[\d/]{3}', parts[4])
                      and re.fullmatch(r'[1357][\d/]{4}', parts[5]))
    modifier = None
    if special_report:
        # The CWAO special-report marker precedes the real ship callsign.
        # Keep it in raw_report and identify it explicitly in properties.
        modifier = parts.pop(1)
    if cman_time is not None:
        station = stations.get(parts[0])
        if station is None:
            raise ValueError(f"CMAN station {parts[0]} needs a station CSV entry")
        lat, lon = station.latitude, station.longitude
        quadrant = 1 if lat >= 0 and lon >= 0 else 7 if lat >= 0 else 3 if lon >= 0 else 5
        # FM-13 has the same surface sections as CMAN; supply its omitted position.
        parts = ["BBXX", parts[0], cman_time, f"99{round(abs(lat)*10):03d}",
                 f"{quadrant}{round(abs(lon)*10):04d}", *parts[1:]]
    data = SYNOP().decode(" ".join(parts))
    if not data.get('weather_indicator') or data['weather_indicator'].get('value') is None:
        data['weather_indicator'] = None
    station_id = _get(data, "callsign", "value")
    valid = report_time(_get(data, "obs_time", "day", "value"),
                        _get(data, "obs_time", "hour", "value"), 0, reference)
    lat, lon = _get(data, "station_position", "latitude"), _get(data, "station_position", "longitude")
    if cman_time is not None:
        lat, lon = station.latitude, station.longitude
    speed = _get(data, "surface_wind", "speed", "value")
    unit = _get(data, "surface_wind", "speed", "unit")
    if speed is not None and unit not in ("KT", "m/s"):
        raise ValueError(f"unknown wind unit: {unit}")
    sped = speed * 0.514444444444 if speed is not None and unit == "KT" else speed
    props = {"decoded": data, "tmpc": _get(data, "air_temperature", "value"),
             "dwpc": _get(data, "dewpoint_temperature", "value"),
             "pres": _get(data, "station_pressure", "value"),
             "pmsl": _get(data, "sea_level_pressure", "value"),
             "sstc": _get(data, "sea_surface_temperature", "value"),
             "sped": sped, "sknt": sped / 0.514444444444 if sped is not None else None,
             "drct": _get(data, "surface_wind", "direction", "value"),
             "skyc": _sky(_get(data, "cloud_cover", "value")),
             "wwmo": _get(data, "present_weather", "value"),
             "wnum": _get(data, "present_weather", "value"),
             "elevation": station.altitude if cman_time is not None else 0}
    if modifier:
        props['report_modifier'] = modifier
    visibility = _get(data, "visibility", "value")
    props["vsby"] = visibility / 1609.344 if visibility is not None else None
    waves = data.get("wind_waves", [])
    if waves:
        wave = next((w for w in waves if w.get("instrumental")), waves[0])
        props["wper"] = _get(wave, "period", "value")
        props["whgt"] = _get(wave, "height", "value")
    exact_hour = _get(data, "exact_obs_time", "hour", "value")
    exact_minute = _get(data, "exact_obs_time", "minute", "value")
    if exact_hour is not None and exact_minute is not None:
        # The 9GGgg group in section 1 can refer to the preceding day.
        base = valid - timedelta(days=int(exact_hour > valid.hour))
        valid = base.replace(hour=exact_hour, minute=exact_minute)
    gusts = []
    for gust in data.get("highest_gust", []):
        value = _get(gust, "speed", "value")
        gust_unit = _get(gust, "speed", "unit")
        if value is not None and gust_unit in ("KT", "m/s"):
            gusts.append(value if gust_unit == "KT" else value / 0.514444444444)
    props["gust"] = max(gusts) if gusts else None
    # Preserve national extensions. 11fff and 22fff are extrapolated wind
    # speeds, not observation times. They use tenths of m/s or whole knots.
    if "555" in parts:
        extensions = parts[parts.index("555") + 1:]
        props["national_groups"] = extensions
        for group in extensions:
            if re.fullmatch(r"(?:11|22)\d{3}", group):
                value = int(group[2:]) * (0.514444444444 if unit == "KT" else 0.1)
                props["wind_10m_ms" if group[:2] == "11" else "wind_20m_ms"] = value
    return station_id, valid, lat, lon, props


def decode_buoy(raw: str, reference: datetime) -> tuple:
    """FM-18 section 0 plus surface sections 1/2; preserve other groups."""
    parts = raw.split()
    if len(parts) < 6 or not re.fullmatch(r"\d{5}", parts[2]) or not re.fullmatch(r"\d{5}", parts[3]):
        raise ValueError("invalid FM-18 date/time groups")
    station_id, date, time, latitude, longitude = parts[1:6]
    years = [year for year in range(reference.year - 10, reference.year + 2)
             if year % 10 == int(date[4])]
    candidates = []
    for year in years:
        try:
            candidates.append(datetime(year, int(date[2:4]), int(date[:2]),
                                       int(time[:2]), int(time[2:4]), tzinfo=UTC))
        except ValueError:
            pass
    if not candidates:
        raise ValueError("invalid FM-18 date/time")
    valid = min(candidates, key=lambda dt: abs(reference - dt))
    if not re.fullmatch(r"[1357]\d{3}(?:\d{2}|\d/|//)", latitude) or not re.fullmatch(r"\d{4}(?:\d{2}|\d/|//)", longitude):
        raise ValueError("invalid FM-18 position groups")
    lat = float(latitude[1:].replace("/", "0")) / 1000
    lon = float(longitude.replace("/", "0")) / 1000
    if latitude[0] in "35":
        lat = -lat
    if latitude[0] in "57":
        lon = -lon
    props = {"elevation": 0, "fm18_groups": parts[6:], "decoder_scope": "FM18-surface"}
    section = None
    for group in parts[6:]:
        if re.fullmatch(r"(111|222|333|444|555)[\d/]{2}", group):
            section = group[:3]
            continue
        if len(group) != 5:
            continue
        prefix = group[0]
        if section == "111":
            if prefix == "0":
                direction, speed = _number(group[1:3], 10), _number(group[3:])
                props["drct"] = direction if direction is not None and direction <= 360 else None
                factor = 0.514444444444 if time[4] in "34" else 1 if time[4] in "01" else None
                props["sped"] = speed * factor if speed is not None and factor is not None else None
                props["sknt"] = props["sped"] / 0.514444444444 if props["sped"] is not None else None
            elif prefix in "12" and group[1] in "01":
                props["tmpc" if prefix == "1" else "dwpc"] = _signed(group[1:])
            elif prefix == "2" and group[1] == "9":
                props["relh"] = _number(group[2:])
            elif prefix in "34":
                pressure = _number(group[1:], 0.1)
                props["pres" if prefix == "3" else "pmsl"] = (pressure + (1000 if pressure < 500 else 0)) if pressure is not None else None
        elif section == "222":
            if prefix == "0":
                props["sstc"] = (int(group[2:]) / 10 * (-1 if int(group[1]) % 2 else 1)) if group[1] in "01234567" and group[2:].isdigit() else None
            elif prefix == "1":
                props["wper"], props["whgt"] = _number(group[1:3]), _number(group[3:], 0.5)
            elif group[:2] == "20":
                props["wper"] = _number(group[2:], 0.1)
            elif group[:2] == "21":
                props["whgt"] = _number(group[2:], 0.1)
    return station_id, valid, lat, lon, props


def decode_product(payload: bytes, kind: str, received: datetime, stations=None, *, skip_unsupported=False, on_error=None,
                   shef_stations=None) -> list[dict]:
    """Decode a complete product; fail atomically on a malformed report.

    Empty/NIL-only bulletins return no rows. Unknown nonempty formats fail so
    a spool worker retains their original bytes for inspection and replay.
    An explicit on_error callback collects invalid supported reports; the CLI
    must durably quarantine those reports and the original input before writes.
    """
    stations = stations or {}
    if kind not in ('metar', 'marine', 'shef'):
        raise ValueError(f'unknown surface report type: {kind}')
    # In explicit quarantine mode, retain each byte one-to-one so a corrupted
    # report can be isolated without discarding the rest of an hourly archive.
    content = payload.decode('latin-1' if on_error is not None else 'ascii').replace("\r", "\n")
    # Remove each WMO transmission envelope before separating concatenated
    # bulletins, so the next transmission's sequence number is not report text.
    content = re.sub(r"\x01[ \t\n]*(?:\d{3}[ \t]*\n+)?", "", content)
    content = re.sub(r"[\x00-\x09\x0b-\x1f]", "", content)
    headers = list(HEADER.finditer(content))
    blocks = [(content[h.end():headers[i+1].start() if i+1 < len(headers) else len(content)],
               report_time(int(h[3][:2]), int(h[3][2:4]), int(h[3][4:]), received),
               h[0].strip(), h[4] or "") for i, h in enumerate(headers)]
    if not headers:
        blocks = [(content, received, "", "")]
    rows = []
    for body, reference, header, bbb in blocks:
        from .shef import START, decode_shef
        has_shef = START.search(body) is not None
        if has_shef and (kind == 'shef' or (kind == 'marine' and shef_stations is not None)):
            rows.extend(decode_shef(body, received, shef_stations or {},
                                    reference=reference, header=header, on_error=on_error))
            continue
        if kind == 'shef':
            # SHEF-only backfills can read the same mixed archives as marine.
            # Unknown content still fails rather than reporting a false success.
            if re.match(r'\s*(?:BBXX|ZZYY|CMAN)\b', body):
                continue
            raise ValueError(f'no recognizable SHEF messages in bulletin {header}')
        # Global marine archive selectors also receive land SYNOP bulletins.
        # Their AAXX date group and station positions need a separate decoder;
        # do not interpret them as ships or silently discard them by default.
        if (kind == 'marine' and re.match(r'\s*AAXX\s+\d{5}\b', body)
                and not re.search(r'(?m)^\s*(?:BBXX|ZZYY|CMAN)\b', body)):
            if skip_unsupported:
                LOG.warning('Skipping unsupported land SYNOP AAXX bulletin %s', header)
                continue
            raise ValueError(f'unsupported land SYNOP AAXX bulletin {header}; '
                             'use --skip-unsupported to exclude it explicitly')
        mode = "metar" if kind == "metar" else None
        cman_time = None
        if (kind == 'metar' and not METAR_START.search(body)
                and re.match(r'\s*(?:METAR\s+)?CHECK\s+TEXT\b', body)):
            if skip_unsupported:
                LOG.warning('Skipping unsupported administrative CHECK TEXT bulletin %s', header)
                continue
            raise ValueError(f'unsupported administrative CHECK TEXT bulletin {header}; use --skip-unsupported to exclude it explicitly')
        shef_product = re.match(r'\s*(RRS[A-Z0-9]{3})\b', body)
        if (kind == 'marine' and shef_product
                and re.search(r'(?m)^\s*\.[ABE]R?(?:\d+)?(?:\s|$)', body)
                and not re.search(r'(?m)^\s*(?:BBXX|CMAN|ZZYY)\b', body)):
            if skip_unsupported:
                LOG.warning('Skipping unsupported SHEF bulletin %s (%s)', header, shef_product[1])
                continue
            raise ValueError(f'unsupported SHEF bulletin {header}; use --skip-unsupported to exclude it explicitly')
        if kind == "metar":
            starts = list(METAR_START.finditer(body))
            legacy_reports = [" ".join(report.split()) for report in body.split("=") if report.strip()]
            # Canadian SA collections mix 3-character SA identifiers with
            # station NIL/RMK NIL records. NIL entries are not weather reports
            # and must not prevent recognizing the surrounding legacy format.
            legacy_weather = [report for report in legacy_reports
                              if not re.fullmatch(r'[A-Z0-9]{3,4}(?:\s+RMK)?\s+NIL', report)]
            if header.startswith('SACN') and legacy_reports and not legacy_weather:
                continue
            legacy_sa = (header.startswith('SACN') and legacy_weather
                         and all(re.match(r"^[A-Z0-9]{3,4}\s+SA\s+\d{4}\b", report)
                                 for report in legacy_weather))
            if legacy_sa:
                if skip_unsupported:
                    LOG.warning('Skipping unsupported Canadian SA bulletin %s (%d reports)', header, len(legacy_weather))
                    continue
                raise ValueError(f'unsupported Canadian SA bulletin {header}; use --skip-unsupported to exclude it explicitly')
            reports = [body[m.start():starts[i+1].start() if i+1 < len(starts) else len(body)]
                       for i, m in enumerate(starts)]
            if not reports and re.sub(r"\b(METAR|SPECI|NIL)\b|[\s=]", "", body):
                raise ValueError("no recognizable METAR/SPECI reports")
        else:
            reports = body.split("=")
        for report in reports:
            if not report.isascii():
                if on_error is None:
                    raise ValueError('surface report contains non-ASCII bytes')
                on_error({'kind': kind, 'format': mode, 'station_id': None,
                          'raw_report': report.strip('= \n'), 'bulletin_header': header,
                          'error': 'surface report contains non-ASCII bytes'})
                continue
            raw = " ".join(report.strip("= \n").split())
            if not raw:
                continue
            if kind == "marine":
                match = re.match(r"^(BBXX|ZZYY|CMAN)\b\s*", raw)
                if match:
                    mode = match[1]
                    raw = raw[match.end():]
                    if mode == "CMAN":
                        cman_time, _, raw = raw.partition(" ")
                        if not re.fullmatch(r"\d{5}", cman_time):
                            raise ValueError("invalid CMAN YYGGiw group")
                if raw in ("", "NIL"):
                    continue
                if mode is None:
                    raise ValueError(f"unsupported marine format in bulletin {header or '(no header)'} "
                                     "(expected BBXX, ZZYY or CMAN)")
                raw = f"{mode} {raw}" if mode != "CMAN" else raw
            if re.search(r"\bNIL\b", raw):
                continue
            station = None
            try:
                if mode == "metar":
                    station, valid, lat, lon, props = decode_metar(raw, reference, stations)
                elif mode == "ZZYY":
                    station, valid, lat, lon, props = decode_buoy(raw, reference)
                else:
                    station, valid, lat, lon, props = decode_ship(raw, reference, stations, cman_time if mode == "CMAN" else None)
                if not station or lat is None or lon is None or not (-90 <= lat <= 90 and -180 <= lon <= 180):
                    if mode in ('metar', 'CMAN'):
                        detail = 'no valid reference position found; add a verified entry to the station CSV'
                    else:
                        detail = f'invalid position encoded in report (latitude={lat}, longitude={lon})'
                    raise ValueError(f"missing/invalid station position: {station}; {detail}; "
                                     'or use --quarantine-dir PATH to retain this report and ingest the others')
                if abs((valid - received).total_seconds()) > 32 * 86400:
                    raise ValueError(f"report date too far from receipt date: {valid}")
                correction = re.fullmatch(r"CC([A-Z])", bbb)
                revision = ord(correction[1]) - ord("A") + 1 if correction else int(bbb == "COR" or bool(re.search(r"\bCOR\b", raw)))
                props.update(station_id=station, raw_report=raw, bulletin_header=header,
                             received_at=received.isoformat(), correction_revision=revision,
                             ingest_decoder=MARKER)
                rows.append({"source_id": "SAO" if kind == "metar" else "SHIP",
                             "station_id": station, "valid_time": valid,
                             "lat": lat, "lon": lon, "properties": clean(props)})
            except Exception as exc:
                if on_error is None:
                    raise
                on_error({'kind': kind, 'format': mode, 'station_id': station,
                          'raw_report': raw, 'bulletin_header': header,
                          'error_type': type(exc).__name__, 'error': str(exc)})
    return rows
