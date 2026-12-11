"""Single-pass scheduling/readiness gates around the existing full REFS ingest.

Invoke through spc_refs --scheduled. No sleeping polling loop or field subsetting.
The observed provider latency is a scheduling hint, not a completeness guarantee.
"""
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
import fcntl
import hashlib
import json
import logging
from pathlib import Path
import re

import requests

from .spc_http import CLIENT

LOG = logging.getLogger(__name__)
MINIMUM_AGE = timedelta(hours=3, minutes=40)
QUIET_PERIOD = timedelta(minutes=10)
LOOKBACK = timedelta(hours=48)
COMPLETED_RECHECK = timedelta(hours=6)


def _date(cycle):
    return datetime.strptime(cycle, '%Y%m%d%H').replace(tzinfo=timezone.utc)


def _state_path(directory, cycle):
    return directory / f'{cycle[:8]}_{cycle[8:]}00.json'


def _load(path):
    return json.loads(path.read_text()) if path.exists() else {}


def _cadence(cycle, now):
    return timedelta(minutes=15) if now - _date(cycle) < timedelta(hours=4, minutes=30) else timedelta(hours=1)


def _modified(headers):
    try:
        value = parsedate_to_datetime(headers.get('last-modified', ''))
        return value.astimezone(timezone.utc) if value.tzinfo else value.replace(tzinfo=timezone.utc)
    except (ValueError, TypeError, OverflowError):
        return None


def _validators(headers):
    return {key: headers[key] for key in ('etag', 'last-modified', 'content-length') if headers.get(key)}


def _unchanged(previous, headers):
    if previous.get('etag') and headers.get('etag'):
        return previous['etag'] == headers['etag']
    return bool(previous.get('last-modified') and previous['last-modified'] == headers.get('last-modified')
                and previous.get('content-length') == headers.get('content-length'))


def _archive(root, cycle):
    target = root / 'native_spc_refs' / f'{cycle}.zarr'
    marker = target / 'webnmap-archive.json'
    if not target.exists():
        return None
    saved = _load(marker)
    # Missing/corrupt published metadata is an error, never a reason to replace
    # an immutable publication or to claim a successful ingest.
    raw = (target / '.zmetadata').read_bytes()
    return {
        'sha256': hashlib.sha256(raw).hexdigest(),
        'complete': saved.get('cycle') == cycle and saved.get('missing_chunks') == 0
                    and saved.get('views_complete') is True,
    }


def _candidates(ingest, root, directory, now):
    eligible = now - MINIMUM_AGE
    newest = eligible.replace(hour=eligible.hour // 6 * 6, minute=0, second=0, microsecond=0)
    cycles = {newest.strftime('%Y%m%d%H')}
    # Do not bootstrap by downloading eight 42-GB stores. Revisit only cycles
    # already observed by this scheduler or known to be incomplete locally.
    for path in directory.glob('????????_????.json'):
        if re.fullmatch(r'\d{8}_(00|06|12|18)00\.json', path.name):
            cycles.add(path.name[:8] + path.name[9:11])
    cycles.update(ingest.incomplete_recent_cycles(root, now))
    return sorted((cycle for cycle in cycles if MINIMUM_AGE <= now - _date(cycle) < LOOKBACK), reverse=True)


def _poll(ingest, args, cycle, state, now, clock):
    origin = ingest.cycle_url(cycle)
    archive = _archive(args.root, cycle)
    completed = bool(archive and archive['complete'] and archive['sha256'] == state.get('completed_sha256'))
    headers = {'Cache-Control': 'no-cache'}
    old_headers = state.get('validators', {})
    if completed:
        if old_headers.get('etag'):
            headers['If-None-Match'] = old_headers['etag']
        elif old_headers.get('last-modified'):
            headers['If-Modified-Since'] = old_headers['last-modified']
    try:
        status, response_headers = CLIENT.head(ingest.session, origin + '.zmetadata', headers=headers)
    except requests.HTTPError as exc:
        if exc.response is not None and exc.response.status_code == 404:
            state['status'] = 'not_ready'
            return False
        raise
    response_headers = {key.lower(): value for key, value in response_headers.items()}
    if completed and (status == 304 or status == 200 and _unchanged(old_headers, response_headers)):
        state.update(status='complete', next_check=(now + COMPLETED_RECHECK).timestamp())
        return False
    if status not in (200, 405, 501):
        raise ValueError(f'{cycle}: unexpected metadata HEAD status {status}')
    modified = _modified(response_headers)
    if modified and timedelta(0) <= now - modified < QUIET_PERIOD:
        state['status'] = 'settling'
        return False

    # HEAD unavailable or missing validators: a small consolidated metadata GET
    # is enough. Never GET the root listing or crawl per-variable metadata.
    raw, metadata = ingest.read_metadata(origin)
    digest = hashlib.sha256(raw).hexdigest()
    if state.get('observed_sha256') != digest:
        state.update(observed_sha256=digest, stable_since=now.timestamp())
    state['validators'] = _validators(response_headers)
    if archive and archive['sha256'] != digest:
        state.update(status='revision_pending', revision_sha256=digest,
                     next_check=(now + COMPLETED_RECHECK).timestamp())
        LOG.error('%s: provider metadata changed after publication; preserving the existing archive. '
                  'Inspect/reingest the revision into a separate --root; immutable cycles are not overwritten.', cycle)
        return False
    if archive and archive['complete']:
        state.update(status='complete', completed_sha256=digest,
                     next_check=(now + COMPLETED_RECHECK).timestamp())
        return False
    # Without a trustworthy Last-Modified, require the exact metadata bytes to
    # remain unchanged across two invocations at least ten minutes apart.
    if (modified is None or modified > now) and now.timestamp() - state['stable_since'] < QUIET_PERIOD.total_seconds():
        state['status'] = 'settling'
        return False
    if not ingest.remote_archive_ready(metadata, _date(cycle), ingest.np.arange(1, ingest.REMOTE_FORECAST_HOURS + 1)):
        state['status'] = 'incomplete_metadata'
        return False
    ingest.validate_metadata(metadata)
    # Persist the observation before the long transfer. A crash leaves a
    # resumable, incomplete cycle, never a completed-cycle marker.
    state['status'] = 'ingesting'
    ingest.write_archive_manifest(_state_path(args.schedule_state_dir, cycle), state)
    ingest.publish(origin, args.root, workers=args.workers, expected_cycle=cycle,
                   incremental=args.incremental, archive_all=True, metadata_snapshot=(raw, metadata))
    archive = _archive(args.root, cycle)
    finished = clock()
    if archive and archive['complete'] and archive['sha256'] == digest:
        state.update(status='complete', completed_sha256=digest, completed_at=finished.isoformat(),
                     next_check=(finished + COMPLETED_RECHECK).timestamp())
    else:
        state.update(status='incomplete', next_check=(finished + _cadence(cycle, finished)).timestamp())
    return True


def run_scheduled(args, *, clock=None):
    from . import spc_refs as ingest
    from . import spc_refs_guidance as guidance

    clock = clock or (lambda: datetime.now(timezone.utc))
    args.root = Path(args.root)
    directory = args.schedule_state_dir = Path(args.schedule_state_dir or args.root / '.spc-refs-schedule')
    now = clock()
    native_cycles = set(_candidates(ingest, args.root, directory, now))
    companion_cycles = set()
    if getattr(args, 'include_guidance', False):
        for path in (args.root / '.spc-refs-guidance').glob('??????????.json'):
            if re.fullmatch(r'\d{8}(00|06|12|18)', path.stem) and MINIMUM_AGE <= now - _date(path.stem) < LOOKBACK:
                companion_cycles.add(path.stem)
    candidates = sorted(native_cycles | companion_cycles, reverse=True)
    if args.dry_run:
        result = [{'cycle': cycle, 'status': 'planned', 'url': ingest.cycle_url(cycle)}
                  for cycle in candidates]
        if getattr(args, 'include_guidance', False):
            for item in result:
                item['guidance'] = guidance.sync_cycle(item['cycle'], args.root, dry_run=True,
                    input_root=getattr(args, 'guidance_input_root', None))
        return result
    if remaining := CLIENT.gate.cooldown_remaining():
        return [{'status': 'cooldown', 'retry_after_seconds': round(remaining)}]
    directory.mkdir(parents=True, exist_ok=True)
    with (directory / 'scheduler.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return [{'status': 'already_running'}]
        result = []
        for cycle in candidates:
            now = clock()
            path = _state_path(directory, cycle)
            state = _load(path)
            base_due = cycle in native_cycles and state.get('next_check', 0) <= now.timestamp()
            guidance_due = getattr(args, 'include_guidance', False) and guidance.due(args.root, cycle, now)
            if not base_due and not guidance_due:
                continue
            ingested = False
            if base_due:
                state.update(cycle=cycle, checked_at=now.isoformat(),
                             next_check=(now + _cadence(cycle, now)).timestamp())
                try:
                    ingested = _poll(ingest, args, cycle, state, now, clock)
                    state.pop('error', None)
                except (OSError, ValueError, KeyError, requests.RequestException) as exc:
                    state.update(status='failed', error=str(exc),
                                 next_check=(clock() + timedelta(hours=1)).timestamp())
                    raise
                finally:
                    ingest.write_archive_manifest(path, state)
                LOG.info('%s scheduler: %s; next check %s', cycle, state['status'],
                         datetime.fromtimestamp(state['next_check'], timezone.utc).isoformat())
            item = {'cycle': cycle, 'status': state.get('status', 'not_ready')}
            if guidance_due:
                item['guidance'] = guidance.sync_cycle(cycle, args.root, workers=args.workers, now=clock(),
                    input_root=getattr(args, 'guidance_input_root', None))
                if any(part['status'] == 'failed' for part in item['guidance']):
                    problems = '; '.join(f'{part["family"]}: {part["error"]}' for part in item['guidance'] if part['status'] == 'failed')
                    raise ValueError(f'{cycle}: companion guidance failed: {problems}')
            result.append(item)
            if ingested:
                break  # At most one bulk transfer per invocation; no polling loop.
        return result
