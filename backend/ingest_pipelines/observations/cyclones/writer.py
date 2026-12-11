#!/usr/bin/env python3
"""Ingest ATCF A-deck records into the `atcf_tracks` TimescaleDB hypertable.

This script reads ATCF `.dat` files (for example files downloaded by
`backend/ingest_pipelines/observations/cyclones/run.py`), parses forecast points, and writes rows
into `atcf_tracks` with `source_id = ATCF_TRACKS` by default.

ATCF parsing notes
------------------
The parser uses the standard comma-separated A-deck layout:
  0 basin, 1 storm number, 2 cycle yyyymmddhh, 3 advisory/tech number,
  4 model/technique, 5 forecast hour (tau), 6 lat token, 7 lon token,
  8 max wind (kt), 9 min pressure (mb), and remaining fields are preserved
  in `raw_record` JSONB.

Deduplication strategy
----------------------
Validated downloads replace only their own source/file snapshot. Legacy callers
without file provenance replace represented model-cycle groups. Radius records
are combined without losing their original lines.

Usage
-----
  python -m backend.ingest_pipelines.observations.cyclones.writer --input-dir /data/gempak/atcf
  python -m backend.ingest_pipelines.observations.cyclones.writer --input-file backend/ingest_pipelines/tests/fixtures/atcf/aal102026.txt --dry-run
"""
from __future__ import annotations

import argparse
import asyncio
import json
import math
import re
from dataclasses import replace
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Iterable

from sqlalchemy import text

from backend.data_access.postgres.engine import get_engine
from backend.weather_definitions.atcf import technique_info, track_snapshot_id
from backend.ingest_pipelines.common import telemetry


DEFAULT_SOURCE_ID = "ATCF_TRACKS"
DEFAULT_INPUT_DIR = Path("/data/gempak/atcf")
DEFAULT_GLOB = "*.dat"
BATCH_SIZE = 2000


@dataclass(frozen=True)
class AtcfPoint:
    """Represent atcf point."""
    source_id: str
    basin: str
    storm_id: str
    storm_name: str | None
    cycle_time: datetime
    valid_time: datetime
    fhr: int
    model: str
    advisory_num: int | None
    max_wind_kt: int | None
    min_pressure_mb: int | None
    lat: float
    lon: float
    raw_record: dict


def _to_int(value: str | None) -> int | None:
    """Convert the input to int."""
    if value is None:
        return None
    s = value.strip()
    if not s:
        return None
    try:
        return int(s)
    except ValueError:
        return None


def _parse_cycle(value: str) -> datetime | None:
    """Parse cycle."""
    s = value.strip()
    if len(s) != 10 or not s.isdigit():
        return None
    try:
        return datetime.strptime(s, "%Y%m%d%H").replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def _parse_latlon(token: str) -> float | None:
    """Parse latlon."""
    s = token.strip().upper()
    if len(s) < 2:
        return None
    hemi = s[-1]
    numeric = s[:-1]
    if hemi not in {"N", "S", "E", "W"}:
        return None
    try:
        if "." in numeric:
            value = float(numeric)
        else:
            value = float(int(numeric)) / 10.0
    except ValueError:
        return None

    if hemi in {"S", "W"}:
        value = -value
    return value


def _parse_line(line: str, source_id: str, *, family=None, origin=None, season=None, labels=None) -> AtcfPoint | None:
    # Keep raw comma tokenization because optional trailing fields are common.
    """Parse line."""
    cols = [c.strip() for c in line.split(",")]
    if len(cols) < 8:
        return None

    basin = cols[0].upper()
    storm_num = cols[1].zfill(2)
    cycle_time = _parse_cycle(cols[2])
    advisory_num = _to_int(cols[3])
    model = cols[4].upper() if len(cols) > 4 and cols[4] else "UNKNOWN"
    fhr = _to_int(cols[5])
    lat = _parse_latlon(cols[6])
    lon = _parse_latlon(cols[7])
    max_wind_kt = _to_int(cols[8]) if len(cols) > 8 else None
    min_pressure_mb = _to_int(cols[9]) if len(cols) > 9 else None
    storm_name = cols[27].strip() if len(cols) > 27 and cols[27].strip() else None

    if (cycle_time is None or fhr is None or lat is None or lon is None
            or not re.fullmatch(r'[A-Z]{2}', basin) or not storm_num.isdigit()
            or len(storm_num) != 2 or model == 'UNKNOWN'
            or cols[6][-1:].upper() not in {'N', 'S'} or cols[7][-1:].upper() not in {'E', 'W'}
            or not math.isfinite(lat) or not math.isfinite(lon)
            or abs(lat) > 90 or abs(lon) > 360 or abs(fhr) > 1000):
        return None

    valid_time = cycle_time + timedelta(hours=fhr)
    storm_id = f"{basin}{storm_num}"

    lon = (lon + 180) % 360 - 180
    max_wind_kt = max_wind_kt if max_wind_kt and max_wind_kt > 0 else None
    min_pressure_mb = min_pressure_mb if min_pressure_mb and min_pressure_mb > 0 else None
    info = technique_info(model, family, labels)
    # A tracker identifier is local to its family and initialization. Never
    # silently equate it to an NHC storm or infer a southern season from year.
    storm_uid = f'{basin}{storm_num}{season}' if season else f"{info['family']}:{cols[2]}:{basin}{storm_num}"
    raw_record = {
        **info, 'origin': origin, 'snapshot_id': track_snapshot_id(origin), 'season': season, 'storm_uid': storm_uid,
        "line": line.rstrip("\n"),
        "columns": cols,
    }

    return AtcfPoint(
        source_id=source_id,
        basin=basin,
        storm_id=storm_id,
        storm_name=storm_name,
        cycle_time=cycle_time,
        valid_time=valid_time,
        fhr=fhr,
        model=model,
        advisory_num=advisory_num,
        max_wind_kt=max_wind_kt,
        min_pressure_mb=min_pressure_mb,
        lat=lat,
        lon=lon,
        raw_record=raw_record,
    )


def _iter_files(input_dir: Path, glob_pattern: str, explicit_files: list[Path]) -> list[Path]:
    """Iterate over files."""
    files = []
    for p in explicit_files:
        if p.exists() and p.is_file():
            files.append(p)
    if input_dir.exists() and input_dir.is_dir():
        files.extend(sorted(input_dir.glob(glob_pattern)))

    # Keep deterministic order while removing duplicates.
    deduped = []
    seen = set()
    for f in files:
        rp = f.resolve()
        if rp in seen:
            continue
        seen.add(rp)
        deduped.append(rp)
    return deduped


def _parse_files(files: Iterable[Path], source_id: str) -> tuple[list[AtcfPoint], int]:
    """Parse files."""
    points: list[AtcfPoint] = []
    bad_lines = 0

    for path in files:
        with path.open("r", encoding="utf-8", errors="ignore") as fh:
            for line in fh:
                s = line.strip()
                if not s:
                    continue
                p = _parse_line(s, source_id)
                if p is None:
                    bad_lines += 1
                    continue
                points.append(p)

    return points, bad_lines


def consolidate_points(points):
    """One position per technique/lead; retain every distinct radius/raw row."""
    groups = {}
    for point in points:
        key = (point.source_id, point.cycle_time, point.basin, point.storm_id, point.model, point.fhr)
        groups.setdefault(key, []).append(point)
    result = []
    for rows in groups.values():
        records = list(dict.fromkeys(p.raw_record['line'] for p in rows))
        last = rows[-1]
        radii = {}
        for point in rows:
            cols = point.raw_record['columns']
            if len(cols) >= 17 and _to_int(cols[11]) is not None:
                radii[cols[11] + ':' + cols[12]] = {
                    'threshold_kt': _to_int(cols[11]), 'quadrant_code': cols[12],
                    'radii_nm': [_to_int(value) if _to_int(value) is not None and _to_int(value) >= 0 else None
                                 for value in cols[13:17]],
                }
        raw = {**last.raw_record, 'records': records, 'wind_radii': list(radii.values())}
        result.append(replace(last, raw_record=raw))
    return result


@telemetry.work
async def _ingest_points(points: list[AtcfPoint], dry_run: bool, *, engine=None, origin=None) -> tuple[int, int]:
    """Atomically replace a validated file snapshot, independently of other feeds.

    Legacy callers without an origin retain model-cycle replacement semantics.
    Identical snapshots return zero and do not report productive ingest time.
    """
    if not points:
        return 0, 0
    dedup_points = consolidate_points(points)
    skipped = len(points) - len(dedup_points)
    if dry_run:
        return len(dedup_points), skipped
    engine = engine or get_engine()
    source_id = dedup_points[0].source_id
    if any(p.source_id != source_id for p in dedup_points):
        raise ValueError('A track transaction must contain only one source')
    groups = {(p.source_id, p.cycle_time, p.basin, p.storm_id, p.model) for p in dedup_points}
    params = [{
        'source_id': p.source_id, 'cycle_time': p.cycle_time, 'valid_time': p.valid_time,
        'fhr': p.fhr, 'basin': p.basin, 'storm_id': p.storm_id, 'storm_name': p.storm_name,
        'model': p.model, 'advisory_num': p.advisory_num, 'max_wind_kt': p.max_wind_kt,
        'min_pressure_mb': p.min_pressure_mb, 'lon': p.lon, 'lat': p.lat,
        'raw_record': json.dumps(p.raw_record, sort_keys=True),
    } for p in dedup_points]
    insert_sql = text("""
        INSERT INTO atcf_tracks (
          source_id, cycle_time, valid_time, fhr, basin, storm_id, storm_name,
          model, advisory_num, max_wind_kt, min_pressure_mb, geom, raw_record
        ) VALUES (
          :source_id, :cycle_time, :valid_time, :fhr, :basin, :storm_id, :storm_name,
          :model, :advisory_num, :max_wind_kt, :min_pressure_mb,
          ST_SetSRID(ST_MakePoint(:lon, :lat), 4326), CAST(:raw_record AS JSONB)
        )
    """)
    async with engine.begin() as conn:
        # Serialize writers of this source, including compatibility entry points.
        await conn.execute(text('SELECT pg_advisory_xact_lock(hashtext(:source_id))'), {'source_id': source_id})
        if origin:
            identity = {'source_id': source_id, 'origin': origin, 'snapshot_id': track_snapshot_id(origin)}
            old = await conn.execute(text("""SELECT raw_record FROM atcf_tracks
                WHERE source_id = :source_id AND (COALESCE(raw_record->>'snapshot_id',raw_record->>'origin') = :snapshot_id
                    OR raw_record->>'origin' = :origin)"""), identity)
            previous = sorted(json.dumps(row[0] if isinstance(row[0], dict) else json.loads(row[0]), sort_keys=True)
                              for row in old)
            if previous == sorted(p['raw_record'] for p in params):
                return 0, skipped
            await conn.execute(text("""DELETE FROM atcf_tracks
                WHERE source_id = :source_id AND (COALESCE(raw_record->>'snapshot_id',raw_record->>'origin') = :snapshot_id
                    OR raw_record->>'origin' = :origin)"""), identity)
        for sid, cycle, basin, storm, model in groups:
            # Migrate legacy rows for represented groups without deleting another
            # file's records. New sources never collide with ATCF_TRACKS.
            await conn.execute(text("""DELETE FROM atcf_tracks WHERE source_id = :source_id
                AND cycle_time = :cycle_time AND basin = :basin AND storm_id = :storm_id AND model = :model
                """ + (" AND raw_record->>'origin' IS NULL" if origin else '')),
                dict(source_id=sid, cycle_time=cycle, basin=basin, storm_id=storm, model=model))
        for offset in range(0, len(params), BATCH_SIZE):
            await conn.execute(insert_sql, params[offset:offset+BATCH_SIZE])
    telemetry.changed_rows(len(params))
    return len(params), skipped


def _build_parser() -> argparse.ArgumentParser:
    """Build parser."""
    p = argparse.ArgumentParser(description="Ingest ATCF A-deck .dat files into atcf_tracks")
    p.add_argument("--input-dir", type=Path, default=DEFAULT_INPUT_DIR)
    p.add_argument("--glob", default=DEFAULT_GLOB, help="Glob within --input-dir (default: %(default)s)")
    p.add_argument("--input-file", action="append", type=Path, default=[], help="Explicit file path(s)")
    p.add_argument("--source-id", default=DEFAULT_SOURCE_ID)
    p.add_argument("--dry-run", action="store_true")
    p.add_argument("--max-files", type=int, default=0, help="Limit number of files processed (0 = no limit)")
    return p


async def _run(args: argparse.Namespace) -> int:
    """Run ATCF parsing and ingestion with parsed CLI arguments."""
    files = _iter_files(args.input_dir, args.glob, args.input_file)
    if args.max_files and args.max_files > 0:
        files = files[:args.max_files]

    if not files:
        print("No input files found.")
        return 1

    print(f"Processing {len(files)} file(s) ...")
    points, bad_lines = _parse_files(files, args.source_id)
    print(f"Parsed {len(points)} point records; skipped {bad_lines} unparseable line(s).")

    inserted, skipped = await _ingest_points(points, args.dry_run)
    if args.dry_run:
        print(f"[dry-run] Would insert {inserted} rows (in-memory skipped duplicates: {skipped}).")
    else:
        print(f"Inserted {inserted} rows (in-memory skipped duplicates: {skipped}).")

    return 0


def main() -> None:
    """Run the command-line entry point."""
    args = _build_parser().parse_args()
    raise SystemExit(asyncio.run(_run(args)))


if __name__ == "__main__":
    main()
