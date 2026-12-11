#!/usr/bin/env python3
"""Delete old Zarr directories by their UTC filename timestamps (stdlib only).

Preview: python3 cleanup_old_stores.py --verbose
Delete:  python3 cleanup_old_stores.py --delete

Defaults: MRMS/GOES 24 hours; model runs and SFCOA 48 hours. Model age is
measured from initialization time, so every forecast hour of a run expires
together. No modification times or Zarr metadata are used.
"""

import argparse
from datetime import datetime, timedelta, timezone
import math
import os
from pathlib import Path
import re
import shutil
import sys


# GOES: *_20261130T000117.zarr; MRMS: data_20261130.000000_mrms2.zarr
# SFCOA: sfcoa_hrrr_20261130_0000_final_<hash>.zarr
# Models/REFS: 2026113012.zarr or 2026113012_f10800[_<hash>].zarr
TIMESTAMP = re.compile(
    r'(?:^|_)(\d{8}(?:T\d{6}|\.\d{6}|_\d{6}|_\d{4}|\d{6}|\d{4}|\d{2}))(?=_|$)'
)
FORMATS = ('%Y%m%dT%H%M%S', '%Y%m%d.%H%M%S', '%Y%m%d_%H%M%S',
           '%Y%m%d_%H%M', '%Y%m%d%H%M%S', '%Y%m%d%H%M', '%Y%m%d%H')


def filename_time(name):
    """Return the filename's UTC observation/cycle time, or None if unknown."""
    if not name.endswith('.zarr'):
        return None
    match = TIMESTAMP.search(name[:-5])
    if not match:
        return None
    stamp = match[1]
    for fmt in FORMATS:
        try:
            parsed = datetime.strptime(stamp, fmt)
            # strptime accepts some short fields; require the exact format.
            if parsed.strftime(fmt) == stamp:
                return parsed.replace(tzinfo=timezone.utc)
        except ValueError:
            pass
    return None


def positive_hours(value):
    hours = float(value)
    if not math.isfinite(hours) or hours <= 0:
        raise argparse.ArgumentTypeError('retention hours must be positive and finite')
    try:
        timedelta(hours=hours)
    except OverflowError:
        raise argparse.ArgumentTypeError('retention hours are too large') from None
    return hours


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--store-root', type=Path, default=Path('/data/store'))
    parser.add_argument('--mrms-hours', type=positive_hours, default=24)
    parser.add_argument('--goes-hours', type=positive_hours, default=24)
    parser.add_argument('--grid-hours', type=positive_hours, default=48,
                        help='retention for model runs, SFCOA and other dated grids (default: 48)')
    parser.add_argument('--delete', action='store_true', help='actually delete; default is dry-run')
    parser.add_argument('--verbose', action='store_true', help='list every deletion candidate')
    args = parser.parse_args(argv)
    now = datetime.now(timezone.utc)
    mode = 'DELETE' if args.delete else 'DRY-RUN'
    print(f'{now.isoformat()} {mode}', flush=True)
    policies = [('raster/mrms', args.mrms_hours), ('raster/satellite', args.goes_hours),
                ('grid', args.grid_hours), ('grids', args.grid_hours)]
    errors = 0

    def report_error(error):
        nonlocal errors
        errors += 1
        print(f'ERROR: {error}', file=sys.stderr, flush=True)

    # Refuse symlinked roots/parents as well as symlinked descendant directories.
    if any(path.is_symlink() for path in (args.store_root, *args.store_root.parents)):
        parser.error('--store-root and its parents must not be symlinks')

    for relative, hours in policies:
        root = args.store_root / relative
        if root.is_symlink() or root.parent.is_symlink():
            report_error(f'refusing symlinked data root: {root}')
            continue
        if not root.exists():
            print(f'{root}: absent; skipped', flush=True)
            continue
        if not root.is_dir():
            report_error(f'not a directory: {root}')
            continue
        try:
            cutoff = now - timedelta(hours=hours)
        except OverflowError:
            parser.error('retention hours exceed the supported date range')
        scanned = old = kept = skipped = removed = 0
        for directory, dirs, _files in os.walk(root, followlinks=False, onerror=report_error):
            stores = [Path(directory) / name for name in dirs if name.endswith('.zarr')]
            # Never traverse a store's potentially millions of chunks.
            dirs[:] = [name for name in dirs if not name.endswith('.zarr')
                       and not name.startswith('.') and not (Path(directory) / name).is_symlink()]
            for store in stores:
                scanned += 1
                stamp = filename_time(store.name)
                if store.is_symlink() or store.name.startswith('.') or stamp is None:
                    skipped += 1
                    print(f'SKIP (symlink or unknown filename): {store}', file=sys.stderr)
                    continue
                if stamp >= cutoff:
                    kept += 1
                    continue
                old += 1
                if args.verbose:
                    print(f'{"DELETE" if args.delete else "WOULD DELETE"} {store} (UTC {stamp.isoformat()})', flush=True)
                if args.delete:
                    try:
                        shutil.rmtree(store)
                        removed += 1
                    except FileNotFoundError:
                        pass  # Another cleanup may have already removed it.
                    except OSError as error:
                        report_error(error)
        print(f'{root}: keep={hours:g}h scanned={scanned} old={old} kept={kept} '
              f'skipped={skipped} deleted={removed}', flush=True)
    return 1 if errors else 0


if __name__ == '__main__':
    sys.exit(main())
