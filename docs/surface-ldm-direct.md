# Direct surface ingestion from the LDM account

For new installations, use the [shared LDM launcher](ldm-ingest.md), which
supports these surface decoders plus lightning, VAD, GOES and MRMS profiles.
This guide retains the earlier surface-only wrapper setup and host access
checks for compatibility.

Append METAR handling to the current pqact configuration. Keep the existing
NEXRAD, satellite, MRMS and lightning entries as they are. This host already
has `REQUEST WMO ".*"` in `ldmd.conf`, so no upstream request change is needed.

The prepared wrapper invokes `ingest --type metar -` for each raw product. It
supports marine reports too, but start with METAR/SPECI and validate marine
bulletins separately. Nothing in this guide has been installed automatically.
The installed pqact parser successfully read a temporary candidate containing
the current configuration plus the METAR rules below. This used `/dev/null`
instead of the live product queue, as `pqactcheck` does; no feed was consumed.

## 1. Make the code and runtime accessible

The new decoder exists in `/home/gblumberg/dev/web-nmap`; the current
`/opt/webnmap` checkout does not contain it. The wrapper selects its code root
explicitly. Using the development tree means changes there affect this live
consumer. For production, deploy a reviewed version and change the code-root
setting afterward.

Use `/opt/miniforge3/envs/webnmap/bin/python`, which currently has the required
MetPy, pymetdecoder, SQLAlchemy, asyncpg and python-dotenv packages. System
`/usr/bin/python3` is Python 3.9 here; it is suitable for the lightweight spool
adapter, not this decoder.

At inspection, `ldm` could not traverse `/opt/miniforge3` or its `envs` directory.
If using that runtime, grant traversal to this account on those two directories:

```bash
sudo setfacl -m u:ldm:--x /opt/miniforge3 /opt/miniforge3/envs
```

Alternatively select a compatible runtime already accessible to `ldm`. Do not
make the whole checkout's `.env` readable: it contains unrelated feed credentials.

## 2. Install the wrapper and private settings

From the development checkout:

```bash
cd /home/gblumberg/dev/web-nmap

sudo install -m 0755 tools/launchers/run_surface_direct.sh \
  /opt/webnmap-adapters/webnmap-surface-direct

# Initial creation only; do not overwrite your edited settings on upgrades.
sudo install -o ldm -g ldm -m 0600 deploy/environment_templates/surface_direct.env.example \
  /home/ldm/etc/webnmap-surface.env

sudo install -d -o ldm -g ldm -m 0750 \
  /home/ldm/var/cache/webnmap-surface \
  /home/ldm/var/cache/webnmap-surface/matplotlib \
  /data/surface/raw/metar

sudo -u ldm touch /home/ldm/var/logs/webnmap-surface.log
sudoedit /home/ldm/etc/webnmap-surface.env
```

The settings select the code root and interpreter. They start with
`WEBNMAP_SURFACE_DRY_RUN=1`, so products are decoded and logged without writes.
For writes, set `TIMESCALE_CONN` to the intended database, for example:

```bash
TIMESCALE_CONN='postgresql+asyncpg://webnmap_dev:YOUR_PASSWORD@127.0.0.1:5432/wxdata_dev'
```

This is a shell-sourced environment file, so quote passwords/values appropriately
and URL-encode reserved characters in URI credentials. Use the development
database for development ingestion. No DSN is passed on the command line or
printed by the wrapper.

The wrapper uses `PYTHON_DOTENV_DISABLED=1`, supported by the installed
python-dotenv 1.2.4, so Python does not open the private checkout `.env` at all.
When selecting another runtime, retain support for this flag. The wrapper also
clears an inherited `TIMESCALE_CONN`: the private settings file must explicitly
choose a database before writes are enabled.

Set `WEBNMAP_SURFACE_STATIONS=/home/ldm/etc/surface-stations.csv` if you have
station overrides. That CSV must be readable by `ldm`. CMAN requires station
metadata; METAR can use MetPy's lookup. Prime/test metadata access under `ldm`
before enabling the live rule. Cache and Matplotlib state use the `ldm`-owned
directories above, not your personal cache directories.

## 3. Verify as ldm before editing pqact

```bash
sudo -H -u ldm env \
  MPLCONFIGDIR=/home/ldm/var/cache/webnmap-surface/matplotlib \
  /opt/miniforge3/envs/webnmap/bin/python -c \
  'import metpy, pymetdecoder, sqlalchemy, asyncpg, dotenv; print("Dependencies OK")'

sudo -H -u ldm /opt/webnmap-adapters/webnmap-surface-direct metar --dry-run \
  --received 2026-11-20T12:00:00Z < /path/to/saved-metar.bulletin

tail -n 30 /home/ldm/var/logs/webnmap-surface.log
```

Replace the receipt time with the archived bulletin's actual UTC receipt date.
On live reports the decoder uses current UTC as the receipt reference. A dry
run should show decoded `SAO` rows and a dry-run completion message. The wrapper
has a configurable 60-second process timeout and sends stdout/stderr to its own
log. It leaves stdin attached to the LDM pipe.

## 4. Append the METAR rules

Back up `/home/ldm/etc/pqact.conf`, then append the exact contents of
[metar-direct.pqact.conf](../deploy/ldm_rules/metar-direct.pqact.conf).
It contains literal tab characters:

```text
# Surface METAR/SPECI raw archive and direct database consumer
WMO	^S[AP]
	FILE	-close /data/surface/raw/metar/%Y%m%d/%H%M%S_(seq).wmo
WMO	^S[AP]
	PIPE	-close /opt/webnmap-adapters/webnmap-surface-direct metar
```

The FILE archive preserves raw bulletins independently of decoder success.
FILE appends if a filename is reused, retaining additional/corrected reports.
Use `-close` because the current consumer reads a product until EOF. Use no
`-metadata` or `-strip` for this text decoder. The existing lightning rule keeps
its `-metadata` option because its separate adapter expects that framing.
These rules do not change your existing data-product actions.

Validate first, then reload the running pqact process:

```bash
sudo -iu ldm /home/ldm/bin/ldmadmin pqactcheck
# Run only if validation succeeds:
sudo -u ldm /usr/bin/pkill -HUP -u ldm -x pqact
```

This host's LDM 6.15.1 `pqactHUP` scans command lines; the exact-process-name
reload above avoids matching its invoking shell. Check the LDM log for its
configuration reread and watch the surface log for newly decoded products.
No full LDM restart is needed. Configure archive retention/log rotation for
continued unattended operation.

## 5. Enable database writes after the feed passes decoding

Verify that migrations 001 and 004 plus `013_surface_identity.sql` exist in the
selected database. The writer needs SELECT, INSERT and UPDATE on `points` and
its sequence access. Then change this line in the private surface environment:

```bash
WEBNMAP_SURFACE_DRY_RUN=0
```

Each new PIPE invocation reads the settings file, so changing this value does
not require reloading pqact. New products now insert observations; earlier
dry-run products require deliberate replay from the archive. Direct mode does
not need the surface spool-drain timer. Avoid running overlapping legacy GEMPAK
surface ingestion on the same feed unless duplicate rows are intended.

## Marine reports later

The wrapper accepts `marine` as its first argument. The broad candidate rule
in [the surface README](../backend/ingest_pipelines/observations/surface/README.md)
includes products the decoder does not support (such as some Coast Guard
formats). Inspect/archive representative feed products and narrow that rule
before enabling it. A failed direct PIPE product is not saved by the decoder;
the independent FILE archive is the recovery source.

Wrapper source: [run_surface_direct.sh](../tools/launchers/run_surface_direct.sh).
Environment template: [direct.env.example](../deploy/environment_templates/surface_direct.env.example).
The wrapper tests use temporary files and a fake interpreter; a separate real
METAR dry run checks decoding. No live pqact edit, migration or database write
is performed by those checks.

Reference: [Unidata pqact configuration](https://docs.unidata.ucar.edu/ldm/current/basics/pqact.conf.html).
