# ACAD lightning ingestion

For the current LDM and systemd deployment, start with
[the lightning spool setup](../../../../docs/lightning-ldm-setup.md).
It explains archive versus queue paths and permissions when LDM and the ingest
service run under different accounts. The cron deployment below is an alternative.

The LDM user receives products; a small Python standard-library-only process
spools each complete product. A separate cron job drains the spool into the
existing `points` TimescaleDB hypertable. The database can be offline while
products accumulate, subject to available disk space.

The decoder accepts the existing 24-column ACAD format and the observed
25-column format with an extra leading integer. Its meaning is not established;
it is retained as `acad_leading_field`. Each row supplies its own UTC timestamp;
the original nanoseconds are retained in properties and timestamps are truncated
to PostgreSQL's microsecond precision. Malformed or empty products fail visibly
and are retained in the spool.

## Database setup

Have the database administrator apply the existing points and station-ID
migrations if needed, followed by
[`012_lightning_identity.sql`](../../../data_access/postgres/migrations/012_lightning_identity.sql).
For example, using a **psql-compatible** connection:

```sh
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f backend/data_access/postgres/migrations/012_lightning_identity.sql
```

`DATABASE_URL` is a PostgreSQL connection URI, not the SQLAlchemy
`postgresql+asyncpg` URI used below. The migration adds a partial unique index
for newly ingested lightning records. The ingest role needs `SELECT` and
`INSERT` on `points`, and appropriate `USAGE`/`SELECT` on its ID sequence.
Existing lightning rows without `lightning_id` are **not** deduplicated against
new rows; the old ingester's timestamps may also be wrong. Review any existing
data before replaying an archive. Do not remove historical rows blindly.

An identity is derived from all normalized source fields, including nanoseconds.
Exact records in either repeated products or concurrent runs are inserted once.
Changed source fields represent a different record; this does not establish a
provider-issued strike ID or correction policy. Distinct nanosecond times
remain distinct even when their database timestamps round to the same
microsecond.

## Deployment and permissions

The commands below are examples; substitute local paths and run deployment
operations as an administrator. The `ldm` account needs:

* Search/read access to the code and execute access to the Python interpreter.
  Place a deployed copy of this repository somewhere it can access, such as
  `/opt/webnmap`. The spool adapter can alternatively be installed separately
  because it has no application dependencies.
* A writable, private spool directory, e.g.
  `install -d -o ldm -g ldm -m 0700 /var/spool/webnmap/lightning`.
  The directory must exist before `pqact` starts. Keep staging and ready files
  on the same filesystem; provision and monitor space for outages.
* For the cron worker, a Python environment with the backend dependencies
  (including SQLAlchemy, asyncpg, and the reader package dependencies), and
  database credentials limited to the required privileges.

Make sure the deployed code, environment and parent directories are actually
traversable by `ldm`; do not open a private home directory or expose credentials
merely to make this work. Test with the LDM account before changing `pqact`.

## LDM rule

**Keep the existing FILE rule** as an independent recovery archive while
validating the pipeline. Add a separate rule, using real tab characters between
the feed/pattern and action fields as required by `pqact`:

```text
LIGHTNING	^acad\.([0-9]{4})\.([0-9]{2})\.([0-9]{2})\.([0-9]{2})\.([0-9]{2})\.txt$
	PIPE	-close -metadata /usr/bin/python3 /opt/webnmap/backend/ingest_pipelines/observations/lightning/spool.py --spool /var/spool/webnmap/lightning
```

The adapter expects **both** `-close` and `-metadata`. It checks the LDM
metadata and declared payload length, writes a temporary file, fsyncs it,
renames it to `.ready`, and fsyncs the directory. It supports a single product
per invocation, not the default persistent unframed pipe. It rejects products
over 64 MiB or with metadata over 64 KiB; adjust only after validating the feed.
Do not use `-strip` on this input.

Check the configuration with `ldmadmin pqactcheck` and use the normal LDM
procedure to reload it. Look for `lightning spooled` or `lightning spool failed`
in the `pqact`/LDM child stderr logs; verify your local logging configuration
actually captures them.

The durable spool protects a product **after** it is published as `.ready`.
LDM's pipe is not a transactional acknowledgement of the spool or DB commit:
process failure, queue expiry, disk full, or a crash before publication can
still lose a handoff. Retain the FILE archive, monitor both LDM and spool
failures, and replay archived files when needed. A crash can leave a hidden
`.part` file; it is not processed, and should be investigated against the
archive before manual cleanup.

## Cron worker

Create a file readable only by `ldm`, for example
`/home/ldm/etc/webnmap-lightning.env` (mode `0600`):

```sh
TIMESCALE_CONN='postgresql+asyncpg://INGEST_USER:PASSWORD@localhost:5432/DBNAME'
```

URL-encode special characters in credentials. Do not commit this file or put
the DSN directly in the crontab. A wrapper, owned by `ldm` and not writable by
other users, can be installed as `/home/ldm/bin/webnmap-lightning-drain`:

```sh
#!/bin/sh
set -eu
cd /opt/webnmap
set -a
. /home/ldm/etc/webnmap-lightning.env
set +a
exec /opt/miniforge3/envs/webnmap/bin/python -m backend.ingest_pipelines.observations.lightning.run \
  --spool /var/spool/webnmap/lightning
```

Example LDM-user crontab, with a writable, monitored and rotated log:

```cron
* * * * * /home/ldm/bin/webnmap-lightning-drain >> /home/ldm/var/log/webnmap-lightning.log 2>&1
```

The drain takes a nonblocking filesystem lock; overlapping jobs exit nonzero.
Each product is validated in full and committed in one database transaction.
Only after commit is its `.ready` file removed. If a crash occurs between
commit and removal, replay is safe. A failed product remains for the next run;
the worker continues past invalid products but stops on database errors, and
exits nonzero in either case. Monitor cron exit status/logs, `.ready` backlog
age/count, `.part` files and disk capacity.

## Validate and recover

Before enabling the PIPE rule, test an archived sample as the LDM user:

```sh
cd /opt/webnmap
/opt/miniforge3/envs/webnmap/bin/python -m backend.ingest_pipelines.observations.lightning.run \
  --dry-run /data/lightning/20261111/acad.2026.11.11.20.06.txt
```

To re-ingest a file or all `.txt` files in a directory, run the same command
without `--dry-run`, with `TIMESCALE_CONN` set. Directory inputs are not
deleted. Unlike the old directory ingester, this scans all matching files
rather than stopping after consecutive duplicate files. To validate a spool
without deleting or inserting, use `--dry-run --spool
/var/spool/webnmap/lightning`. After enabling LDM and cron, check the
logs, database counts and times, and WebNMAP's lightning display. Simulate a
database outage, verify ready files accumulate, restore the DB, and verify
they drain. Replaying a known archive should not increase the count of new-format
rows.

The lightning display requests `peak_current` and `polarity` from stored
properties. It computes `age_minutes` for each displayed frame from the strike
timestamp; raw range responses do not need to store an age in the database.
Lightning display frames use minute-resolution timestamps and include the
entire displayed minute. A frame labeled 20:06 therefore includes strikes
through 20:06:59.999999, with ages calculated at minute precision.

The automated tests use synthetic records. Set `LIGHTNING_TEST_LDM_BIN` to the
directory containing `pqcreate`, `pqinsert`, and `pqact` to additionally run
an isolated actual-LDM pipe test:

```sh
LIGHTNING_TEST_LDM_BIN=/home/ldm/ldm-6.15.1/bin \
  python -m pytest -q backend/api/tests/test_lightning_ingest.py
```

`LIGHTNING_TEST_DSN` also enables database concurrency and rollback tests.
Point it only at a dedicated disposable database with the points, station-ID,
and lightning identity migrations already applied; the test inserts rows.
