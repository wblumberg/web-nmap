"""Incremental NHC and NOMADS ATCF ingestion; one validated transaction per file."""
from __future__ import annotations

import argparse
import asyncio
from dataclasses import dataclass
from contextvars import copy_context
from functools import partial
from datetime import datetime, timedelta, timezone
import gzip
import hashlib
import json
import logging
import os
from pathlib import Path
import re
import tempfile
import time
from urllib.parse import urljoin

from bs4 import BeautifulSoup
import requests

from backend.weather_definitions.atcf import FAMILIES, NHC_SOURCE, TRACKER_SOURCE, parse_techniques
from backend.ingest_pipelines.common import telemetry
from .writer import _parse_line, _ingest_points
from backend.data_access.postgres.engine import get_engine

LOG = logging.getLogger(__name__)
NHC_URL = 'https://ftp.nhc.noaa.gov/atcf/aid_public/'
TRACKER_URL = 'https://nomads.ncep.noaa.gov/pub/data/nccf/com/ens_tracker/prod/'
TECHNIQUES_URL = 'https://ftp.nhc.noaa.gov/atcf/docs/nhc_techlist.dat'
TRACKER_FAMILIES = tuple(key for key in FAMILIES if key not in {'hafs', 'other'})


@dataclass(frozen=True)
class RemoteFile:
    url: str
    family: str | None = None
    cycle: str | None = None
    season: int | None = None


def links(session, url):
    response = session.get(url, timeout=30)
    response.raise_for_status()
    # Only immediate children of the requested directory, not parent/foreign links.
    return sorted(set(a['href'] for a in BeautifulSoup(response.text, 'html.parser').find_all('a', href=True)
                      if re.fullmatch(r'[\w.\-]+/?', a['href'])))


def track_variants(names):
    """Prefer extended diagnostics (a000p/agfsp) over the duplicate compact file."""
    names = set(name for name in names if re.fullmatch(r'[\w]+\.t\d{2}z\.cyclone\.trackatcfunix', name))
    return sorted(name for name in names if re.sub(r'\.t', 'p.t', name, count=1) not in names)


def discover(session, args, now=None):
    base = args.base_url.rstrip('/') + '/'
    if args.feed == 'nhc':
        for name in links(session, base):
            match = re.fullmatch(r'a([a-z]{2})(\d{2})(\d{4})\.dat\.gz', name)
            if not match or (args.year and int(match[3]) != args.year):
                continue
            if args.storm and (match[1]+match[2]+match[3]).upper() != args.storm.upper():
                continue
            yield RemoteFile(urljoin(base, name), season=int(match[3]))
        return
    now = now or datetime.now(timezone.utc)
    since = now - timedelta(hours=args.lookback_hours)
    families = args.families.split(',') if args.families else TRACKER_FAMILIES
    directories = links(session, base)
    for directory in directories:
        match = re.fullmatch(r'(\w+)\.(\d{8})/', directory)
        if not match or match[1] not in families:
            continue
        family, date = match.groups()
        if args.cycle and date != args.cycle[:8]:
            continue
        if not args.cycle and datetime.strptime(date, '%Y%m%d').replace(tzinfo=timezone.utc) + timedelta(days=1) < since:
            continue
        for hour in links(session, urljoin(base, directory)):
            if not re.fullmatch(r'(00|06|12|18)/', hour):
                continue
            cycle = date + hour[:2]
            if args.cycle and cycle != args.cycle:
                continue
            dt = datetime.strptime(cycle, '%Y%m%d%H').replace(tzinfo=timezone.utc)
            if not args.cycle and not since <= dt <= now:
                continue
            url = urljoin(base, directory + hour + 'tctrack/')
            try:
                names = track_variants(links(session, url))
            except requests.HTTPError as error:
                if error.response.status_code == 404:
                    LOG.info('%s is not published yet', url)
                    continue
                raise
            for name in names:
                if f'.t{hour[:2]}z.' in name:
                    yield RemoteFile(urljoin(url, name), family, cycle)


def parse_document(content, source_id, remote, labels=None):
    if content.startswith(b'\x1f\x8b'):
        content = gzip.decompress(content)  # verifies gzip CRC/truncation before writing
    text = content.decode('utf-8', errors='strict')
    if not text.strip():
        return [], 0
    if not text.endswith('\n'):
        raise ValueError('Incomplete ATCF file: final record has no newline')
    points, skipped = [], 0
    for number, line in enumerate(text.splitlines(), 1):
        if not line.strip():
            continue
        point = _parse_line(line, source_id, family=remote.family, origin=remote.url,
                            season=remote.season, labels=labels)
        if point is None:
            cols = [s.strip() for s in line.split(',')]
            # Intensity-only aids can legitimately omit both position fields.
            if len(cols) >= 10 and cols[6] in {'', '0'} and cols[7] in {'', '0'}:
                skipped += 1
                continue
            raise ValueError(f'Invalid ATCF position record at line {number}: {line[:120]}')
        if remote.cycle and point.cycle_time.strftime('%Y%m%d%H') != remote.cycle:
            raise ValueError(f'ATCF cycle mismatch at line {number}: expected {remote.cycle}')
        points.append(point)
    return points, skipped


def atomic_write(path, content):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as handle:
        temporary = Path(handle.name)
        try:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
            handle.close()
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)


@telemetry.work
def ingest_file(session, remote, args, labels, engine=None, runner=None):
    identity = hashlib.sha256((args.source_id + '\0' + remote.url).encode()).hexdigest()
    state_path = args.state_root / 'files' / (identity + '.json')
    state = json.loads(state_path.read_text()) if state_path.exists() else {}
    if args.dry_run:
        LOG.info('[dry-run] Would fetch and validate %s', remote.url)
        return 0
    headers = {}
    if not args.force:
        if state.get('etag'):
            headers['If-None-Match'] = state['etag']
        if state.get('last_modified'):
            headers['If-Modified-Since'] = state['last_modified']
    with telemetry.Transfer() as measured, session.get(remote.url, headers=headers, stream=True, timeout=60) as response:
        if response.status_code == 304:
            return 0
        response.raise_for_status()
        chunks, size = [], 0
        for chunk in response.iter_content(65536):
            if chunk:
                measured.add(len(chunk))
                size += len(chunk)
                if size > args.max_file_mb * 1024 * 1024:
                    raise ValueError(f'ATCF file exceeds {args.max_file_mb} MiB limit')
                chunks.append(chunk)
        content = b''.join(chunks)
        digest = hashlib.sha256(content).hexdigest()
        if not args.force and digest == state.get('sha256'):
            return 0
        points, skipped = parse_document(content, args.source_id, remote, labels)
        if not points:
            LOG.info('%s has no track positions yet; retaining existing data', remote.url)
            return 0
        execute = partial(runner.run, context=copy_context()) if runner else asyncio.run
        count, duplicates = execute(_ingest_points(points, False, engine=engine, origin=remote.url))
        # Neither a failed download nor a rolled-back transaction advances state.
        if args.persist_files:
            atomic_write(args.state_root / 'inputs' / (identity + ('.dat.gz' if content[:2] == b'\x1f\x8b' else '.dat')), content)
        atomic_write(state_path, json.dumps({
            'url': remote.url, 'sha256': digest, 'etag': response.headers.get('ETag'),
            'last_modified': response.headers.get('Last-Modified'), 'source_id': args.source_id,
            'family': remote.family, 'cycle': remote.cycle, 'rows': len(points)-duplicates,
            'updated_at': datetime.now(timezone.utc).isoformat(),
        }, indent=2).encode())
        telemetry.input_bytes(len(content))
        LOG.info('%s: wrote %s positions, combined %s radius records, skipped %s intensity-only records',
                 remote.url, count, duplicates, skipped)
        return count


def parser(feed):
    p = argparse.ArgumentParser(description=f'Ingest {"NHC A-decks" if feed == "nhc" else "NOMADS Ensemble Tracker tracks"}')
    p.set_defaults(feed=feed)
    p.add_argument('--base-url', default=NHC_URL if feed == 'nhc' else TRACKER_URL)
    p.add_argument('--source-id', default=NHC_SOURCE if feed == 'nhc' else TRACKER_SOURCE)
    p.add_argument('--state-root', type=Path, default=Path(os.environ.get('WEBNMAP_STATE_ROOT', '/data/store/state')) / ('atcf-nhc' if feed == 'nhc' else 'ensemble-tracker'))
    p.add_argument('--input-file', type=Path, action='append', default=[])
    p.add_argument('--input-dir', type=Path)
    p.add_argument('--family', choices=TRACKER_FAMILIES, help='Model family for local tracker files')
    p.add_argument('--families', help='Comma-separated tracker families; all supported families by default')
    p.add_argument('--cycle', help='Explicit tracker initialization YYYYMMDDHH')
    p.add_argument('--lookback-hours', type=float, default=48)
    p.add_argument('--year', type=int, help='NHC deck season')
    p.add_argument('--storm', help='NHC storm identifier, e.g. AL102026')
    p.add_argument('--min-age-hours', type=float, default=0, help='Compatibility option: skip files modified more recently than this')
    p.add_argument('--max-file-mb', type=int, default=64)
    p.add_argument('--request-interval', type=float, default=0.25)
    p.add_argument('--max-files', type=int, default=0, help='Bound a manual backfill; 0 means all discovered files')
    p.add_argument('--persist-files', action='store_true')
    p.add_argument('--dry-run', action='store_true')
    p.add_argument('--force', action='store_true', help='Revalidate downloaded content even if previously imported')
    return p


def run(args, session=None, engine=None):
    # One event loop owns the asyncpg pool across all file transactions.
    # Per-file asyncio.run() would leave pooled connections on closed loops.
    owned_engine = engine is None and not args.dry_run
    if owned_engine:
        engine = get_engine()
    with asyncio.Runner() as runner:
        try:
            return _run(args, session, engine, runner)
        finally:
            if owned_engine:
                runner.run(engine.dispose())


def _run(args, session, engine, runner):
    if args.cycle:
        datetime.strptime(args.cycle, '%Y%m%d%H')
        if args.feed == 'nhc' and not args.input_file and not args.input_dir:
            raise ValueError('--cycle applies to tracker files; use --storm/--year for NHC decks')
    if args.families and set(args.families.split(',')) - set(TRACKER_FAMILIES):
        raise ValueError(f'Unknown tracker family; choose from {", ".join(TRACKER_FAMILIES)}')
    if args.lookback_hours <= 0 or args.request_interval < 0 or args.max_file_mb <= 0 or args.max_files < 0:
        raise ValueError('Invalid ingest bounds')
    files = list(args.input_file)
    if args.input_dir:
        files.extend(sorted(p for p in args.input_dir.iterdir() if p.is_file() and
                            (p.name.endswith(('.dat', '.dat.gz', '.trackatcfunix')))))
    labels_path = args.state_root / 'techniques.json'
    labels = json.loads(labels_path.read_text()) if labels_path.exists() else {}
    if files:
        total = 0
        for path in files[:args.max_files or None]:
            match = re.fullmatch(r'a[a-z]{2}\d{2}(\d{4})\.dat(?:\.gz)?', path.name, flags=re.I)
            remote = RemoteFile(path.resolve().as_uri(), args.family, args.cycle, int(match[1]) if match else args.year)
            with telemetry.Work():
                points, _ = parse_document(path.read_bytes(), args.source_id, remote, labels)
                count, _ = runner.run(_ingest_points(points, args.dry_run, engine=engine, origin=remote.url),
                                      context=copy_context())
                total += count
                LOG.info('%s: %s %s positions', path, 'would write' if args.dry_run else 'wrote', count)
        return 0
    owned_session = session is None
    session = session or requests.Session()
    try:
        # Technique metadata improves labels; its absence must not block raw codes.
        if not args.dry_run:
            try:
                response = session.get(TECHNIQUES_URL, timeout=30)
                response.raise_for_status()
                labels = parse_techniques(response.text)
                if labels:
                    atomic_write(labels_path, json.dumps(labels).encode())
            except requests.RequestException as error:
                LOG.warning('Technique names unavailable; retaining cached names/raw codes: %s', error)
        errors, count = [], 0
        for index, remote in enumerate(discover(session, args)):
            if args.max_files and index >= args.max_files:
                break
            try:
                if args.min_age_hours:
                    from email.utils import parsedate_to_datetime
                    response = session.head(remote.url, timeout=30)
                    response.raise_for_status()
                    modified = response.headers.get('Last-Modified')
                    if modified and datetime.now(timezone.utc)-parsedate_to_datetime(modified) < timedelta(hours=args.min_age_hours):
                        continue
                count += ingest_file(session, remote, args, labels, engine, runner)
            except Exception as error:
                LOG.error('%s: %s', remote.url, error)
                errors.append(f'{remote.url}: {error}')
                if isinstance(error, requests.HTTPError) and error.response.status_code in {403, 429}:
                    break
            time.sleep(args.request_interval)
        if errors:
            telemetry.report(failure_reason='; '.join(errors)[:2000])
            return 1
        LOG.info('Track ingestion complete: %s positions written', count)
        return 0
    finally:
        if owned_session:
            session.close()


def main(feed):
    logging.basicConfig(level=logging.INFO, format='%(levelname)s %(message)s')
    args = parser(feed).parse_args()
    try:
        return run(args)
    except Exception as error:
        LOG.error('%s', error)
        telemetry.report(failure_reason=str(error))
        return 1
