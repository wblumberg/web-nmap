#!/usr/bin/env bash
# Install the documented local LDM handoff. Run with sudo after review.
set -euo pipefail

if [[ "${EUID}" -ne 0 ]]; then
    echo "Run with sudo: sudo bash tools/deploy/setup_lightning_spool.sh" >&2
    exit 1
fi

consumer="${1:-gblumberg}"
consumer_group="$(id -gn "$consumer")"
repo_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
spool=/data/spool/lightning
adapter=/opt/webnmap-adapters/lightning-spool.py
pqact=/home/ldm/etc/pqact.conf

test -f "$pqact"
test -x /home/ldm/bin/ldmadmin
id ldm >/dev/null
install -d -o ldm -g "$consumer_group" -m 2770 "$spool"
install -d -o root -g root -m 0755 /opt/webnmap-adapters
install -o root -g root -m 0755 \
    "$repo_root/backend/ingest_pipelines/observations/lightning/spool.py" "$adapter"
runuser -u ldm -- /usr/bin/python3 "$adapter" --help > /dev/null

# Check both sides of the handoff without touching real lightning products.
permission_probe="$(runuser -u ldm -- /usr/bin/python3 -c '
import os, pathlib, sys, tempfile
root = pathlib.Path(sys.argv[1])
fd, name = tempfile.mkstemp(prefix=".permission-check-", dir=root)
try:
    os.fchmod(fd, 0o640)
    os.write(fd, b"permission check")
finally:
    os.close(fd)
print(name)
' "$spool")"
# Remove only this invocation's probe if the consumer check fails.
trap 'rm -f -- "$permission_probe"' EXIT
runuser -u "$consumer" -- /usr/bin/python3 -c '
import pathlib, sys
path = pathlib.Path(sys.argv[1])
path.read_bytes()
path.unlink()
' "$permission_probe"

/usr/bin/python3 - "$pqact" <<'PY'
import os
from pathlib import Path
import shutil
import subprocess
import sys
from datetime import datetime, timezone

path = Path(sys.argv[1])
before = path.read_bytes()
rule = (b'LIGHTNING\t^acad\\.([0-9]{4})\\.([0-9]{2})\\.([0-9]{2})\\.([0-9]{2})\\.([0-9]{2})\\.txt$\n'
        b'\tPIPE\t-close -metadata /usr/bin/python3 /opt/webnmap-adapters/lightning-spool.py '
        b'--spool /data/spool/lightning --group-readable\n')
changed = rule not in before
if changed:
    if b'/opt/webnmap-adapters/lightning-spool.py' in before:
        raise SystemExit('An existing adapter rule differs; review pqact.conf before changing it.')
    stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S.%fZ')
    backup = path.with_name(path.name + '.webnmap-' + stamp + '.bak')
    shutil.copy2(path, backup)
    print('LDM configuration backup:', backup, flush=True)
    with path.open('ab') as stream:
        stream.write(b'\n# WebNMAP lightning database spool (FILE archive retained)\n' + rule)
        stream.flush()
        os.fsync(stream.fileno())
try:
    subprocess.run(['runuser','-l','ldm','-c','/home/ldm/bin/ldmadmin pqactcheck'],check=True)
except subprocess.CalledProcessError:
    if changed:
        path.write_bytes(before)
        print('Validation failed; original pqact.conf restored.',file=sys.stderr)
    raise SystemExit(1)
# LDM 6.15.1's pqactHUP matches entire command lines containing "pqact",
# including its invoking shell. Match the real process name and owner instead.
try:
    subprocess.run(['runuser','-u','ldm','--','/usr/bin/pkill',
                    '-HUP','-u','ldm','-x','pqact'],check=True)
except subprocess.CalledProcessError:
    print('Configuration validated and installed, but pqact reload failed. '
          'Check that an ldm-owned pqact process is running; no LDM restart was attempted.',
          file=sys.stderr)
    raise SystemExit(1)
print('Lightning spool installed; pqact validated and reloaded. Existing FILE archive retained.')
PY
