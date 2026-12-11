"""Poll growing hourly LDM archives without rereading unchanged files."""
import argparse
from datetime import datetime, timedelta, timezone
import json
import logging
import os
from pathlib import Path
import re
import tempfile

LOG = logging.getLogger('surface_ingest')


def signature(path):
    info = path.stat()
    return [info.st_size, info.st_mtime_ns, info.st_ino]


def recent_archives(root, now, lookback_hours):
    end = now.astimezone(timezone.utc).replace(minute=0, second=0, microsecond=0)
    start = end - timedelta(hours=lookback_hours)
    found = []
    for kind, suffix in [('metar', 'metar'), ('marine', 'buoy')]:
        directory = root / kind
        if not directory.is_dir():
            raise ValueError(f'Hourly {kind} archive directory is missing: {directory}')
        for path in directory.glob(f'*_{suffix}.wmo'):
            match = re.fullmatch(rf'(\d{{10}})_{suffix}\.wmo', path.name)
            if not match:
                continue
            try:
                received = datetime.strptime(match[1], '%Y%m%d%H').replace(tzinfo=timezone.utc)
            except ValueError:
                continue
            if start <= received <= end and path.is_file():
                found.append((received, kind, path))
    return sorted(found)


def save_checkpoint(path, files, policy=None):
    temporary = None
    try:
        with tempfile.NamedTemporaryFile('w', dir=path.parent, delete=False) as stream:
            temporary = Path(stream.name)
            json.dump({'version': 1, 'files': files, 'binning_policy': policy}, stream)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


async def ingest_archives(args, now=None):
    from .run import process
    candidates = recent_archives(args.input_root, now or datetime.now(timezone.utc), args.lookback_hours)
    checkpoint = args.state_dir / 'checkpoint.json'
    files = {}
    reference = getattr(args, 'reference_time', None)
    policy = {'minutes': getattr(args, 'bin_minutes', None),
              'reference': reference.isoformat() if reference else None,
              'max_age_hours': getattr(args, 'max_age_hours', None),
              'future_minutes': getattr(args, 'future_minutes', 15)}
    if not args.dry_run and checkpoint.exists():
        state = json.loads(checkpoint.read_text())
        if state.get('version') != 1 or not isinstance(state.get('files'), dict):
            raise ValueError(f'Invalid surface archive checkpoint: {checkpoint}')
        if state.get('binning_policy', policy if not policy['minutes'] else None) == policy:
            files = state['files']
    current = {str(path.resolve()) for _, _, path in candidates}
    files = {key: value for key, value in files.items() if key in current}
    processed = unchanged = failures = 0
    for received, kind, path in candidates:
        try:
            key = str(path.resolve())
            before = signature(path)
            if files.get(key) == before:
                unchanged += 1
                continue
            # Anchor day-only WMO times to the original UTC archive hour.
            options = argparse.Namespace(**{**vars(args), 'command': 'ingest',
                                           'type': kind, 'received': received})
            result = await process([path], options)
            if result:
                failures += 1
                continue
            processed += 1
            if not args.dry_run:
                if signature(path) == before:
                    files[key] = before
                    save_checkpoint(checkpoint, files, policy)
                else:
                    LOG.info('%s changed during ingest; retry on the next poll', path)
        except OSError as exc:
            failures += 1
            LOG.error('%s: archive polling failed: %s', path, exc)
    LOG.info('Surface archives: %d selected, %d processed, %d unchanged, %d failed%s',
             len(candidates), processed, unchanged, failures, ' (dry run)' if args.dry_run else '')
    return int(bool(failures))
