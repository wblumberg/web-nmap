"""Insert ACAD lightning files or drain a durable LDM spool into TimescaleDB."""

from backend.ingest_pipelines.common import telemetry
import argparse
import asyncio
import fcntl
import hashlib
import json
import logging
import os
from pathlib import Path

from sqlalchemy import text

from backend.data_access.postgres.engine import get_engine
from backend.ingest_pipelines.common.decoders.acad import read_records, strike_time

LOG = logging.getLogger("lightning_ingest")
BATCH_SIZE = 1000
INSERT = text("""
    INSERT INTO points (source_id, valid_time, geom, properties, station_id)
    VALUES ('LIGHTNING', :valid_time, ST_SetSRID(ST_MakePoint(:lon, :lat), 4326),
            CAST(:properties AS jsonb), NULL)
    ON CONFLICT (source_id, valid_time, (properties->>'lightning_id'))
    WHERE source_id = 'LIGHTNING' AND properties ? 'lightning_id'
    DO NOTHING
""")


def rows_from_file(path: Path) -> list[dict]:
    """Validate all records before producing database rows."""
    with path.open(encoding="ascii", newline="") as stream:
        points = read_records(stream)
    rows = []
    for point in points:
        # Hash all normalized source fields, including nanoseconds. Database
        # timestamps have only microsecond precision.
        identity = hashlib.sha256(json.dumps(
            point, sort_keys=True, separators=(",", ":"), allow_nan=False,
        ).encode("ascii")).hexdigest()
        properties = {key: value for key, value in point.items()
                      if key not in ("lat", "lon")}
        properties["lightning_id"] = identity
        properties["polarity"] = "+" if point["peak_current"] >= 0 else "-"
        rows.append({
            "valid_time": strike_time(point), "lon": point["lon"],
            "lat": point["lat"], "properties": json.dumps(properties, allow_nan=False),
        })
    return rows


async def insert_rows(engine, rows: list[dict]) -> None:
    """Commit a whole product atomically; duplicate records are ignored."""
    changed = 0
    async with engine.begin() as conn:
        for offset in range(0, len(rows), BATCH_SIZE):
            # asyncpg executemany does not return a reliable affected-row
            # count. One bounded, parameterized multi-row INSERT does, while
            # retaining the same atomic transaction and conflict identity.
            batch = rows[offset:offset + BATCH_SIZE]
            values = []
            parameters = {}
            for index, row in enumerate(batch):
                values.append(f"('LIGHTNING', :valid_time_{index}, ST_SetSRID(ST_MakePoint(:lon_{index}, :lat_{index}), 4326), CAST(:properties_{index} AS jsonb), NULL)")
                parameters.update({f'{key}_{index}': row[key] for key in ('valid_time', 'lon', 'lat', 'properties')})
            prefix, rest = str(INSERT).split('VALUES', 1)
            conflict = rest[rest.index('ON CONFLICT'):]
            result = await conn.execute(text(prefix + 'VALUES ' + ','.join(values) + '\n' + conflict), parameters)
            if isinstance(getattr(result, 'rowcount', None), int) and result.rowcount > 0:
                changed += result.rowcount
    telemetry.changed_rows(changed)


def sync_directory(path: Path) -> None:
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


@telemetry.work
async def process(paths: list[Path], *, spool: bool, dry_run: bool) -> int:
    telemetry.enable('changed_rows')
    telemetry.enable('input_bytes')
    engine = None if dry_run else get_engine()
    failures = 0
    try:
        for path in paths:
            try:
                telemetry.input_file(path)
                rows = rows_from_file(path)
            except (OSError, UnicodeError, ValueError) as exc:
                LOG.error("%s: invalid or unreadable product; retained: %s", path, exc)
                failures += 1
                continue
            try:
                if engine is not None:
                    await insert_rows(engine, rows)
            except Exception:
                LOG.exception("%s: database transaction failed; stopping with product retained", path)
                failures += 1
                break
            try:
                if spool and not dry_run:
                    path.unlink()
                    sync_directory(path.parent)
            except OSError:
                LOG.exception("%s: transaction committed but spool cleanup failed", path)
                failures += 1
                continue
            LOG.info("%s: validated %d records%s", path, len(rows),
                     " (dry run)" if dry_run else "; transaction committed")
    finally:
        if engine is not None:
            await engine.dispose()
    return 1 if failures else 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("path", nargs="?", type=Path,
                       help="ACAD file or directory of .txt files")
    group.add_argument("--spool", type=Path, help="directory containing .ready products")
    parser.add_argument("--dry-run", action="store_true",
                        help="validate without connecting to the DB or deleting files")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    try:
        if args.spool:
            if not args.spool.is_dir():
                raise ValueError(f"spool directory not found: {args.spool}")
            with (args.spool / ".drain.lock").open("a") as lock:
                try:
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    LOG.error("another lightning spool drain is running")
                    return 1
                return asyncio.run(process(sorted(args.spool.glob("*.ready")),
                                           spool=True, dry_run=args.dry_run))
        if args.path.is_dir():
            paths = sorted(args.path.glob("*.txt"))
        elif args.path.is_file():
            paths = [args.path]
        else:
            raise ValueError(f"input not found: {args.path}")
        return asyncio.run(process(paths, spool=False, dry_run=args.dry_run))
    except (OSError, ValueError, RuntimeError) as exc:
        LOG.error("%s", exc)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
