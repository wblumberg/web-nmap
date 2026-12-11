#!/usr/bin/env python3
"""Decode raw LDM surface products into WebNMAP without a GEMPAK runtime.

Run from the repository root using ``python -m backend.ingest_pipelines.observations.surface.run``.
Subcommands: spool, ingest, drain, archives (poll hourly METAR/marine files).
See the adjacent README.md for pqact rules, dependencies, and schema setup.
"""

from backend.ingest_pipelines.common import telemetry
import argparse
import asyncio
import fcntl
import hashlib
import json
import logging
import os
import sys
import tempfile
import uuid
from datetime import datetime, timezone
from pathlib import Path

LOG = logging.getLogger("surface_ingest")
MAX_PRODUCT = 16 * 1024 * 1024
INSERT_SQL = """
INSERT INTO points (source_id, station_id, valid_time, geom, properties)
VALUES (:source_id, :station_id, :valid_time,
        ST_SetSRID(ST_MakePoint(:lon, :lat), 4326), CAST(:properties AS jsonb))
ON CONFLICT (source_id, station_id, valid_time)
WHERE properties->>'ingest_decoder' = 'python-surface-v1'
DO UPDATE SET geom = EXCLUDED.geom, properties = EXCLUDED.properties
WHERE (points.properties->>'raw_report' IS DISTINCT FROM EXCLUDED.properties->>'raw_report'
       OR CAST(EXCLUDED.properties->>'correction_revision' AS integer)
        > CAST(points.properties->>'correction_revision' AS integer))
  AND (CAST(EXCLUDED.properties->>'correction_revision' AS integer),
       CAST(EXCLUDED.properties->>'received_at' AS timestamptz))
   >= (CAST(points.properties->>'correction_revision' AS integer),
       CAST(points.properties->>'received_at' AS timestamptz))
"""


def utc_time(value: str) -> datetime:
    # Keep CLI/spool imports independent of readers/__init__.py, which imports
    # scientific readers eagerly. Decoder imports happen only inside process().
    dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if dt.tzinfo is None:
        raise ValueError("time must include a UTC offset or Z")
    return dt.astimezone(timezone.utc)


def read_payload(stream) -> bytes:
    payload = stream.read(MAX_PRODUCT + 1)
    if not payload or len(payload) > MAX_PRODUCT:
        raise ValueError("empty product or product exceeds 16 MiB")
    return payload


def sync_directory(directory: Path):
    fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def spool_product(stream, directory: Path, kind: str, received=None) -> Path:
    """Publish one raw PIPE -close product with its receipt time, atomically."""
    received = received or datetime.now(timezone.utc)
    payload = read_payload(stream)
    header = {"version": 1, "kind": kind, "received_at": received.isoformat(),
              "size": len(payload), "sha256": hashlib.sha256(payload).hexdigest()}
    fd, name = tempfile.mkstemp(prefix=".surface-", suffix=".part", dir=directory)
    temporary = Path(name)
    try:
        with os.fdopen(fd, "wb") as output:
            output.write(json.dumps(header).encode("ascii") + b"\n")
            output.write(payload)
            output.flush()
            os.fsync(output.fileno())
        ready = directory / f"{received.strftime('%Y%m%dT%H%M%S%f')}-{uuid.uuid4().hex}.ready"
        os.replace(temporary, ready)
        sync_directory(directory)
        return ready
    finally:
        temporary.unlink(missing_ok=True)


def read_spooled(path: Path):
    with path.open("rb") as stream:
        header = json.loads(stream.readline(4096))
        payload = read_payload(stream)
    if (header.get("version") != 1 or header.get("kind") not in ("metar", "marine", "shef")
            or header.get("size") != len(payload)
            or header.get("sha256") != hashlib.sha256(payload).hexdigest()):
        raise ValueError("invalid/truncated spool envelope")
    return payload, header["kind"], utc_time(header["received_at"])


def quarantine_product(directory, source, payload, kind, received, rejected):
    """Durably save the original input and rejected-report diagnostics before writes."""
    directory.mkdir(parents=True, exist_ok=True)
    record = {'version': 1, 'source': str(source), 'kind': kind,
              'received_at': received.isoformat(), 'sha256': hashlib.sha256(payload).hexdigest(),
              'raw_product': payload.decode('latin-1'), 'rejected_reports': rejected}
    if not payload.isascii():
        record['raw_product_encoding'] = 'latin-1'  # Lossless byte-for-byte recovery.
    fd, name = tempfile.mkstemp(prefix='.surface-quarantine-', suffix='.part', dir=directory)
    temporary = Path(name)
    try:
        with os.fdopen(fd, 'w') as stream:
            json.dump(record, stream, ensure_ascii=True, allow_nan=False)
            stream.write('\n')
            stream.flush()
            os.fsync(stream.fileno())
        ready = directory / f'{uuid.uuid4().hex}.ready.json'
        os.replace(temporary, ready)
        sync_directory(directory)
        return ready
    finally:
        temporary.unlink(missing_ok=True)


async def insert_rows(engine, rows):
    from sqlalchemy import text
    # Sort station/time locks consistently, and use sequential upserts so a
    # corrected report later in the same bulletin can replace its original.
    changed = 0
    async with engine.begin() as conn:
        if any(row['source_id'] == 'SHEF' for row in rows):
            # SHEF merges issue parameterized UPDATEs by id/valid_time. A
            # generic plan can retain unrelated compressed chunks as update
            # targets and Timescale rejects the properties update before
            # runtime pruning. Use the actual time to prune at planning time.
            # SET LOCAL lasts only for this input's transaction.
            await conn.execute(text('SET LOCAL plan_cache_mode = force_custom_plan'))
        for row in sorted(rows, key=lambda r: (r["source_id"], r["station_id"], r["valid_time"])):
            if row['source_id'] == 'SHEF':
                changed += await insert_shef_row(conn, row)
                continue
            params = {**row, "properties": json.dumps(row["properties"], allow_nan=False)}
            if row['properties'].get('surface_bin_minutes'):
                from .binning import insert_sql
                result = await conn.execute(text(insert_sql(INSERT_SQL)), params)
            else:
                result = await conn.execute(text(INSERT_SQL), params)
            if isinstance(getattr(result, 'rowcount', None), int) and result.rowcount > 0:
                changed += result.rowcount
    telemetry.changed_rows(changed)


async def insert_shef_row(conn, row):
    """Serialize sparse sensor merges using the existing surface identity index.

    INSERT waits for a concurrent insert; SELECT FOR UPDATE then sees the
    committed row at READ COMMITTED. Every surface transaction takes locks in
    the same order. SHEF shares the surface writer marker and migration 013.
    """
    from sqlalchemy import text
    from backend.ingest_pipelines.common.decoders.shef import merge_properties
    params = {**row, 'properties': json.dumps(row['properties'], allow_nan=False)}
    insert = INSERT_SQL[:INSERT_SQL.index('DO UPDATE')] + 'DO NOTHING RETURNING id'
    inserted = (await conn.execute(text(insert), params)).scalar_one_or_none()
    if inserted is not None:
        return 1
    existing = (await conn.execute(text("""
        SELECT id, properties FROM points
        WHERE source_id=:source_id AND station_id=:station_id AND valid_time=:valid_time
          AND properties->>'ingest_decoder' = 'python-surface-v1'
        FOR UPDATE
    """), params)).one()
    old = existing.properties
    if isinstance(old, str):
        old = json.loads(old)
    merged = merge_properties(old, row['properties'])
    if merged == old:
        return 0
    await conn.execute(text("""
        UPDATE points SET properties=CAST(:properties AS jsonb),
            geom=ST_SetSRID(ST_MakePoint(:lon, :lat),4326)
        WHERE id=:id AND valid_time=:valid_time
    """), {**params, 'id': existing.id, 'properties': json.dumps(merged, allow_nan=False)})
    return 1


def database_failure_details(exc):
    """Report actionable PostgreSQL diagnostics without SQL, parameters or DSNs."""
    original = getattr(exc, 'orig', exc)
    state = getattr(original, 'sqlstate', None) or getattr(original, 'pgcode', None)
    if not isinstance(state, str) or len(state) != 5 or any(
            character not in '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ' for character in state):
        state = 'unknown'
    hints = {
        '42P10': 'surface identity index missing or mismatched; apply migration 013_surface_identity.sql to the target database',
        '42P01': 'points table unavailable; check the target database, search_path and base schema migration 001',
        '42703': 'points schema does not match the writer; check migrations 001 and 004',
        '42883': 'required database function unavailable; check PostGIS installation and search_path',
        '42501': 'check ingest role permissions on points and its sequence',
        '0A000': 'database operation unsupported; for SHEF updates check custom query planning and TimescaleDB chunk compression',
    }
    return state, hints.get(state, 'check database schema, role permissions and server diagnostics')


@telemetry.work
async def process(paths, args):
    telemetry.enable('changed_rows')
    from backend.ingest_pipelines.common.decoders.surface import decode_product, load_stations
    engine = None
    failures = 0
    telemetry.enable('input_bytes')
    stations = load_stations(args.stations)
    shef_stations = None
    try:
        for path in paths:
            rejected = []
            quarantine_dir = getattr(args, 'quarantine_dir', None)
            try:
                if args.command == "drain":
                    payload, kind, received = read_spooled(path)
                else:
                    if str(path) == "-":
                        payload = read_payload(sys.stdin.buffer)
                    else:
                        with path.open("rb") as stream:
                            payload = read_payload(stream)
                    kind, received = args.type, args.received or datetime.now(timezone.utc)
                telemetry.input_bytes(len(payload))
                if kind in ('marine', 'shef') and shef_stations is None:
                    from backend.paths import REFERENCE_ROOT
                    shef_stations = load_stations(getattr(args, 'shef_stations', None)
                                                 or REFERENCE_ROOT / 'shef-stations.csv')
                rows = decode_product(payload, kind, received, stations,
                                      skip_unsupported=getattr(args, 'skip_unsupported', False),
                                      on_error=rejected.append if quarantine_dir is not None else None,
                                      shef_stations=shef_stations)
                if getattr(args, 'bin_minutes', None):
                    from .binning import bin_rows
                    original_count = len(rows)
                    rows = bin_rows(rows, args.bin_minutes,
                        reference=getattr(args, 'reference_time', None) or received,
                        max_age_hours=getattr(args, 'max_age_hours', None),
                        future_minutes=getattr(args, 'future_minutes', 15))
                    LOG.info('%s: nominal %d-minute bins; %d outside acceptance window',
                             path, args.bin_minutes, original_count-len(rows))
            except Exception as exc:
                LOG.error("%s: decode failed; input retained: %s", path, exc)
                failures += 1
                continue
            if args.dry_run:
                if rejected:
                    LOG.warning('%s: %d invalid reports would be quarantined; no quarantine files written (dry run)', path, len(rejected))
                for row in rows:
                    print(json.dumps(row, default=str, allow_nan=False))
            else:
                if rejected:
                    try:
                        artifact = quarantine_product(quarantine_dir, path, payload, kind, received, rejected)
                    except (OSError, ValueError):
                        LOG.error('%s: quarantine write failed; input retained; no database writes attempted', path)
                        failures += 1
                        break
                    LOG.warning('%s: %d invalid reports quarantined in %s', path, len(rejected), artifact)
                try:
                    if rows:
                        if engine is None:
                            from backend.data_access.postgres.engine import get_engine
                            engine = get_engine()
                        await insert_rows(engine, rows)
                except Exception as exc:
                    # Do not print a DSN, SQL parameter dumps, or credentials.
                    state, hint = database_failure_details(exc)
                    LOG.error("%s: database write failed (%s; SQLSTATE %s); %s; input retained; ingestion stopped",
                              path, type(exc).__name__, state, hint)
                    failures += 1
                    break
                if args.command == "drain":
                    try:
                        path.unlink()
                        sync_directory(path.parent)
                    except OSError as exc:
                        LOG.error("%s: committed but spool cleanup failed: %s", path, exc)
                        failures += 1
            LOG.info("%s: %d decoded observations%s", path, len(rows),
                     " (dry run)" if args.dry_run else "; committed")
    finally:
        if engine is not None:
            await engine.dispose()
    return int(bool(failures))


def build_parser():
    parser = argparse.ArgumentParser(description=__doc__)
    subs = parser.add_subparsers(dest="command", required=True)
    spool = subs.add_parser("spool", help="durably save one LDM PIPE -close product")
    spool.add_argument("--type", required=True, choices=("metar", "marine", "shef"))
    spool.add_argument("--spool", required=True, type=Path)
    for command in ("ingest", "drain", "archives"):
        sub = subs.add_parser(command)
        if command == "ingest":
            sub.add_argument("--type", required=True, choices=("metar", "marine", "shef"))
            sub.add_argument("--received", type=utc_time,
                             help="original receipt time in ISO UTC (required for old archives)")
            sub.add_argument("files", nargs="+", type=Path, help="raw bulletin files, or - for stdin")
        elif command == 'drain':
            sub.add_argument("--spool", required=True, type=Path)
        else:
            sub.add_argument('--input-root', type=Path, default=Path('/data/surface'))
            sub.add_argument('--state-dir', type=Path,
                             default=Path('/data/store/state/surface-archives'))
            sub.add_argument('--lookback-hours', type=int, default=6,
                             help='poll current UTC hour and this many preceding hours (default: 6)')
        sub.add_argument("--stations", type=Path, help="station CSV overrides (required for CMAN)")
        sub.add_argument('--shef-stations', type=Path,
                         help='SHEF station CSV (default: reference_data/shef-stations.csv)')
        sub.add_argument('--skip-unsupported', action='store_true',
                         help='Skip recognized Canadian SA, administrative CHECK TEXT or land SYNOP AAXX bulletins with warnings; SHEF is ingested in marine mode; invalid reports still fail unless quarantine is enabled')
        sub.add_argument('--quarantine-dir', type=Path,
                         help='Opt in to saving invalid supported reports and original input here before ingesting valid reports; strict rejection is the default')
        sub.add_argument("--dry-run", action="store_true", help="print rows; no DB writes or deletions")
        sub.add_argument('--bin-minutes', type=int, choices=(5, 10, 20, 60),
                         help='Opt in to nearest UTC nominal bins for METAR/marine reports (halfway rounds forward)')
        sub.add_argument('--reference-time', type=utc_time, help='Acceptance-window reference in ISO UTC; default: original receipt time')
        sub.add_argument('--max-age-hours', type=float, help='With binning, reject reports older than this many hours before the reference')
        sub.add_argument('--future-minutes', type=float, default=15,
                         help='With max-age-hours, accepted minutes after reference (default: 15)')
    return parser


def main():
    args = build_parser().parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    try:
        if args.command != 'spool' and (args.max_age_hours is not None or args.reference_time is not None) and not args.bin_minutes:
            raise ValueError('acceptance-window options require --bin-minutes')
        if args.command == "spool":
            path = spool_product(sys.stdin.buffer, args.spool, args.type)
            LOG.info("spooled %s", path)
            return 0
        if args.command == 'archives':
            from .archives import ingest_archives
            if args.lookback_hours < 1:
                raise ValueError('--lookback-hours must be at least 1')
            if args.dry_run:
                return asyncio.run(ingest_archives(args))
            args.state_dir.mkdir(parents=True, exist_ok=True)
            with (args.state_dir / '.archives.lock').open('a') as lock:
                try:
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    LOG.info('another surface archive poll is running; skipped')
                    return 0
                return asyncio.run(ingest_archives(args))
        if args.command == "drain":
            with (args.spool / ".drain.lock").open("a") as lock:
                try:
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    LOG.error("another surface spool drain is running")
                    return 1
                return asyncio.run(process(sorted(args.spool.glob("*.ready")), args))
        return asyncio.run(process(args.files, args))
    except (OSError, ValueError, RuntimeError) as exc:
        LOG.error("%s", exc)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
