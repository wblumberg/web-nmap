#!/usr/bin/env python3
"""Validate, then optionally apply the approved global marine pqact FILE selector."""
import argparse
from datetime import datetime, timezone
import os
from pathlib import Path
import stat
import subprocess
import tempfile

OLD = r'^(S[IMN]V[DCE]..|S[IMN]W[DCE]..|S[IMN]X[DCE]..|SXUS2[0-3]) .... ([0-3][0-9])([0-2][0-9])'
NEW = r'^(S[IMN][VWX][A-Z][0-9][0-9]|SXUS2[0-3]) .... ([0-3][0-9])([0-2][0-9])'


def candidate(original):
    if original.count(OLD.encode()) == 1:
        return original.replace(OLD.encode(), NEW.encode())
    if original.count(NEW.encode()) == 1 and OLD.encode() not in original:
        return original
    raise ValueError('Marine selector differs from the approved change; no changes applied')


def publish(path, payload, metadata):
    fd, name = tempfile.mkstemp(prefix='.pqact-global-', dir=str(path.parent))
    try:
        with os.fdopen(fd, 'wb') as stream:
            stream.write(payload)
            stream.flush()
            os.fchown(stream.fileno(), metadata.st_uid, metadata.st_gid)
            os.fchmod(stream.fileno(), stat.S_IMODE(metadata.st_mode))
            os.fsync(stream.fileno())
        os.replace(name, str(path))
        directory = os.open(str(path.parent), os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        if os.path.exists(name):
            os.unlink(name)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true', help='Back up, install and reload; default only checks syntax')
    parser.add_argument('--config', type=Path, default=Path('/home/ldm/etc/pqact.conf'))
    parser.add_argument('--pqact', type=Path, default=Path('/home/ldm/runtime/bin/pqact'))
    args = parser.parse_args()
    path = args.config
    if path.is_symlink():
        parser.error('Configuration is a symlink; review its target before applying')
    metadata = path.stat()
    original = path.read_bytes()
    replacement = candidate(original)
    with tempfile.TemporaryDirectory(prefix='webnmap-pqact-check-') as directory:
        proposed = Path(directory) / 'pqact.conf'
        proposed.write_bytes(replacement)
        result = subprocess.run([str(args.pqact), '-d', directory, '-vl', '-', '-q', '/dev/null', str(proposed)],
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True, timeout=10)
        if 'Successfully read configuration-file' not in result.stdout + result.stderr:
            raise RuntimeError('pqact syntax validation failed; no changes applied')
    print('Syntax validation passed. Only the marine geographic selector changes; date captures and filenames are preserved.')
    if not args.apply:
        print('Check only: live configuration and pqact were not changed.')
        return
    if os.geteuid() not in (0, metadata.st_uid):
        raise PermissionError('Run --apply with sudo or as the configuration owner')
    check = subprocess.run(['/usr/bin/pgrep', '-u', str(metadata.st_uid), '-x', 'pqact'],
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if check.returncode:
        raise RuntimeError('No pqact process owned by the configuration owner; no changes applied')
    if path.read_bytes() != original:
        raise RuntimeError('Live configuration changed during validation; no changes applied')
    stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
    backup = path.with_name(path.name + '.before-global-' + stamp)
    # Exclusive creation avoids overwriting a prior backup.
    with backup.open('xb') as stream:
        stream.write(original)
        stream.flush()
        os.fchown(stream.fileno(), metadata.st_uid, metadata.st_gid)
        os.fchmod(stream.fileno(), stat.S_IMODE(metadata.st_mode))
        os.fsync(stream.fileno())
    try:
        publish(path, replacement, metadata)
        result = subprocess.run(['/usr/bin/pkill', '-HUP', '-u', str(metadata.st_uid), '-x', 'pqact'])
        if result.returncode:
            raise RuntimeError('pqact reload signal failed')
    except Exception:
        publish(path, original, metadata)
        print('Application failed; original configuration restored. Backup:', backup)
        raise
    print('Global marine rule installed; SIGHUP sent to the existing pqact process.')
    print('Backup:', backup)


if __name__ == '__main__':
    main()
