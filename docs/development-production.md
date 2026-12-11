# Separate development from operational ingestion

Use `/home/gblumberg/dev/web-nmap` for editing and interactive testing, and
`/opt/webnmap` for an explicitly deployed, reviewed revision. Separate their
databases, consumable queues, runtime state and Python environments as well.
Directory names alone do not isolate effects on data or scheduled jobs.

## Current host configuration observed on 20 November 2026

- Installed `webnmap-ingest@.service`, `webnmap-stream@.service` and retention
  unit files specify `WorkingDirectory=/home/gblumberg/dev/web-nmap`.
- The development and `/opt/webnmap` root `.env` files configure the same
  database connection. Credentials were not printed during this check.
- `/opt/webnmap` does not yet contain `backend/ingest_pipelines` or the `webnmap` CLI;
  the new surface decoder is currently in the development tree.
- Both runtime selection defaults and the installed units use the existing
  `/opt/miniforge3/envs/webnmap` environment. Select a separate development Conda environment explicitly with
  `WEBNMAP_BACKEND_PYTHON`.

These observations concern files on disk, not verification of every running
process or systemd manager's loaded configuration. No services, database
configuration, LDM rules or production files were changed by this inspection.

Until the scheduled jobs are moved to a deployed release, edits to the development
tree's `.env`, service profiles, runtime defaults or decoder code can affect
operational ingestion. Use an explicitly selected development Conda environment to keep its interpreter
separate from scheduled jobs.

## Target arrangement

| Item | Development | Operational deployment |
| --- | --- | --- |
| Code | `~/dev/web-nmap`, editable | `/opt/webnmap`, reviewed release |
| Python | Separate dev environment, explicitly selected | Stable operational environment |
| Database | New database, e.g. `wxdata_dev` | Existing operational database |
| DB role | Writes only to development data | Operational ingest role |
| Surface spool | `~/.local/state/webnmap-dev/surface-spool` | Operational LDM spool |
| Pipeline state/locks | `~/.local/state/webnmap-dev` | Existing operational state root |
| New filesystem outputs | `~/.local/share/webnmap-dev/data` | Operational data roots |
| API | Designate port 8001 for development | Keep the operational API's port, commonly 8000 |
| Scheduling | Manual initially | Installed timers/services pointing at `/opt/webnmap` |

Existing immutable forecast/imagery archives can be shared read-only for display
testing. Surface ingestion writes database rows, so changing `WEBNMAP_DATA_ROOT`
does not isolate it. Some older source declarations also retain explicit
filesystem paths; that variable is not a universal isolation switch.

## Surface test progression

### 1. Decode a saved product without a database

From the development checkout, using a Python environment containing the backend
and surface dependencies:

```bash
cd ~/dev/web-nmap
/opt/miniforge3/envs/webnmap/bin/python \
  -m backend.ingest_pipelines.observations.surface.run ingest \
  --type metar \
  --received 2026-11-20T12:00:00Z \
  --stations /path/to/stations.csv \
  --dry-run /path/to/saved-metar.bulletin
```

Replace the date with the original product's UTC receipt date, particularly
when replaying archives. Station overrides avoid external metadata lookup for
covered stations; CMAN requires station metadata because reports lack position.
For marine reports use `--type marine`.

This direct decoder dry run makes no DB connection and does not consume its
input file. For the inspection above, a synthetic KOUN METAR decoded successfully
with a station CSV and an intentionally unreachable DB address.

### 2. Test writes against an isolated database

First provision a disposable TimescaleDB/PostGIS database and a development role.
The surface writer needs the points schema, station IDs and surface identity
index: migrations 001, 004 and 013. For full API testing, use the complete schema
required by the API rather than treating those three migrations as sufficient
for every endpoint. Apply migrations explicitly to the development database.

Create a separate development Python environment before changing packages. A
clone of the existing environment is one option. Avoid changing packages in
the shared operational environment. While installed services still point at
the development tree, keep this environment outside the checkout and select it
explicitly in the test shell.

Use the existing git-ignored `.env.local` for manually sourced test settings:

```bash
# ~/dev/web-nmap/.env.local — fill in the actual dev role/password/runtime.
export TIMESCALE_CONN='postgresql+asyncpg://webnmap_dev:YOUR_PASSWORD@127.0.0.1:5432/wxdata_dev'
export WEBNMAP_BACKEND_PYTHON='/absolute/path/to/dev-environment/bin/python'
export WEBNMAP_SURFACE_SPOOL="$HOME/.local/state/webnmap-dev/surface-spool"
export WEBNMAP_STATE_ROOT="$HOME/.local/state/webnmap-dev"
export WEBNMAP_DATA_ROOT="$HOME/.local/share/webnmap-dev/data"
```

The application automatically loads **root `.env`**, not `.env.local`. Source
the test file yourself; exported settings override root `.env`:

```bash
cd ~/dev/web-nmap
source .env.local
mkdir -p "$WEBNMAP_SURFACE_SPOOL" "$WEBNMAP_STATE_ROOT" "$WEBNMAP_DATA_ROOT"

"$WEBNMAP_BACKEND_PYTHON" -m backend.ingest_pipelines.observations.surface.run ingest \
  --type metar --received 2026-11-20T12:00:00Z \
  --stations /path/to/stations.csv /path/to/saved-metar.bulletin
```

Omitting `--dry-run` writes to the selected database. Protect this local config
as a credential file. Keep the operational `.env` unchanged while installed
services still read it.

### 3. Test the queue separately

Start with saved raw bulletins or copies of already completed `.ready` files
in the development spool. Copied `.ready` files preserve the original receipt
metadata and payload checksum. Never move files out of a live operational queue
for tests: successful `drain` removes queue files after committing them.

```bash
"$WEBNMAP_BACKEND_PYTHON" -m backend.ingest_pipelines.observations.surface.run drain \
  --spool "$WEBNMAP_SURFACE_SPOOL" --stations /path/to/stations.csv --dry-run
```

Remove `--dry-run` only after selecting the dev DB. A separate spool matters
even with separate databases: two consumers of the same spool compete for the
same files. A dry-run drain also takes the spool lock, so use the copied queue.

For later live-feed testing, add a separate LDM handoff/archive for development
or replay copies. Keep the operational producer and consumer paired on their
own queue. A wrapper's `cd` selects its code, not its destination database; both
must be configured deliberately. LDM must also be able to traverse the code and
queue paths; sharing a user's private checkout should not require weakening
home-directory permissions.

## Display the development observations

In the backend terminal, source `.env.local` and start the development API:

```bash
"$WEBNMAP_BACKEND_PYTHON" -m uvicorn backend.api.main:app \
  --host 127.0.0.1 --port 8001 --reload --reload-dir backend --timeout-graceful-shutdown 10
```

In a frontend terminal:

```bash
cd ~/dev/web-nmap/frontend
WEBNMAP_API_TARGET=http://127.0.0.1:8001 npm run dev
```

Webpack already supports this target for both API requests and update events.
The development API and writer must select the same dev database. Use fresh
reports or a matching historical display time when checking observations.

## Deploy after validation

Commit and review the tested code, deploy that revision into `/opt/webnmap`,
install its required runtime/schema changes deliberately, then render the
operational units **from that deployed checkout**. Inspect their WorkingDirectory
and interpreter before installation. The present `/opt` checkout must first be
updated to contain the new CLI/modules; changing the units' paths alone is not
enough. Retain separate deployment configuration and credentials.

Only after the operational jobs use the deployed tree should the development
root `.env` be freely repointed and checkout-local runtime defaults be changed.
Keep development manual during the ingest bring-up; if separate dev timers are
later needed, give them distinct names and isolated DB/spool/state settings.

See [surface ingestion](../backend/ingest_pipelines/observations/surface/README.md) and
[ingest operations](ingest-operations.md) for decoder behavior and service commands.
