# Lightning spool with this LDM installation

The existing `/home/ldm/etc/pqact.conf` FILE rule archives lightning under
`/data/lightning/YYYYMMDD`. Keep that rule. The additional PIPE rule below
publishes completed products to `/data/spool/lightning`; the WebNMAP lightning
timer drains that queue into TimescaleDB. These are two independent actions,
not a move from the archive to the spool.

The spool is a queue of outstanding work. It isolates database latency/outages
from the LDM handoff, avoids repeatedly decoding the archive, and allows retries
after failure. A `.ready` file is removed only after its database transaction
commits. Exact record replay is deduplicated by the lightning identity index.
This needs available disk space, and it does not guarantee recovery of a failed
LDM handoff before `.ready` publication; keep the FILE archive for recovery.

These instructions match the inspected accounts: LDM runs as `ldm`; the
generated WebNMAP service runs as `gblumberg`. They do not require LDM to read
the project checkout or its database credentials. Nothing below has been
installed, edited in live LDM configuration, or enabled automatically.

For this host, steps 1–3 can also be performed with the reviewed helper:

```sh
sudo bash tools/deploy/setup_lightning_spool.sh
```

The helper creates the queue, checks both accounts' access, installs the adapter,
backs up and appends the LDM rule when absent, checks the pqact configuration,
and reloads it only after validation. It restores the previous configuration if
validation fails, and leaves the FILE archive rule unchanged. It does not set
`.env` values, apply database migrations, or install/enable systemd units.

## 1. Create a shared queue and install the standalone adapter

From `/home/gblumberg/dev/web-nmap`:

```sh
sudo install -d -o ldm -g gblumberg -m 2770 /data/spool/lightning
sudo install -d -o root -g root -m 0755 /opt/webnmap-adapters
sudo install -o root -g root -m 0755 \
  backend/ingest_pipelines/observations/lightning/spool.py \
  /opt/webnmap-adapters/lightning-spool.py
```

The setgid directory makes new files inherit group `gblumberg`. The adapter's
`--group-readable` option publishes mode `0640`, so the service can read files
and remove committed products. Without that option, files stay private `0600`.
Both accounts must be able to traverse all parent directories. If `/data/spool`
already exists with restrictive permissions, inspect and adjust that parent for
these accounts rather than opening unrelated directories.

Set this in the project root `.env`, leaving the existing database DSN intact:

```dotenv
WEBNMAP_LIGHTNING_SPOOL=/data/spool/lightning
```

This setting controls the service consumer. The LDM producer uses the explicit
`--spool` path in its rule; changing `.env` does not update `pqact.conf`.

## 2. Add a PIPE action alongside the existing FILE rule

Back up `/home/ldm/etc/pqact.conf`, then append this additional rule. The FILE
rule at the lightning section stays unchanged. **Use actual tab characters**
between the feed/pattern and action fields, including the leading action tab:

```text
LIGHTNING	^acad\.([0-9]{4})\.([0-9]{2})\.([0-9]{2})\.([0-9]{2})\.([0-9]{2})\.txt$
	PIPE	-close -metadata /usr/bin/python3 /opt/webnmap-adapters/lightning-spool.py --spool /data/spool/lightning --group-readable
```

The adapter requires `-close` to receive one product per invocation and
`-metadata` to verify the declared payload size. Do not add `-strip`.
See [Unidata's PIPE documentation](https://docs.unidata.ucar.edu/ldm/current/basics/pqact.conf.html).

## 3. Check and reload pqact

```sh
sudo -iu ldm /home/ldm/bin/ldmadmin pqactcheck
```

Only after that succeeds:

```sh
sudo -u ldm /usr/bin/pkill -HUP -u ldm -x pqact
```

This matches only LDM-owned processes named exactly `pqact` and reloads their
configuration without restarting the complete LDM. This host's `ldmadmin
pqactHUP` scans entire command lines and can hang up its own invoking shell,
returning status 129 even after pqact successfully reloads. Verify reloads in
`/home/ldm/var/logs/ldmd.log` by looking for `Rereading configuration file`.
Watch
the LDM logs for `lightning spooled` or `lightning spool failed`. With the
consumer still stopped, newly arriving products should accumulate as `.ready`:

```sh
ls -l /data/spool/lightning
./webnmap ingest run lightning --dry-run --spool /data/spool/lightning
```

The dry run validates existing ready files without database connections or
deletion. An empty spool validates no products; wait for actual arrivals before
treating this as an end-to-end test. Do not feed a raw archived `.txt` directly
to the adapter: it expects LDM's binary metadata header. Test archived files
directly with `ingest run lightning --dry-run /data/lightning/YYYYMMDD` instead.

## 4. Test the database consumer

Ensure the lightning identity migration has been applied
(`backend/data_access/postgres/migrations/012_lightning_identity.sql`) and the root
`.env` contains `TIMESCALE_CONN`. The migration adds the unique index needed for
safe replay. Then, as `gblumberg`:

```sh
./webnmap ingest run lightning --spool /data/spool/lightning
```

Successful transactions remove their `.ready` files. Failed products remain;
database errors stop the drain. Input archives under `/data/lightning` remain.
Check the logs for validated record counts, then the lightning source in NMAP.

## 5. Enable the consumer timer when the manual test succeeds

Generate and install just the required template and lightning timer:

```sh
./webnmap services render --user gblumberg
sudo install -m 0644 \
  deploy/systemd/generated/webnmap-ingest@.service \
  deploy/systemd/generated/webnmap-lightning.timer \
  /etc/systemd/system/
sudo systemctl daemon-reload
./webnmap services doctor lightning
sudo systemctl enable --now webnmap-lightning.timer
```

Check the doctor result before enabling. The first timer run follows its boot
delay; subsequent runs start about a minute after completion. To drain
immediately, start `webnmap-ingest@lightning.service` once.

```sh
./webnmap services status lightning
./webnmap services logs lightning --follow
```

Monitor both LDM handoff errors and the spool backlog/oldest pending age. A
growing backlog can mean a database failure, permission problem, invalid input,
or a stopped consumer. Pending products are not deleted by the general
retention policies, which still start disabled. On this host SELinux may also
restrict access; investigate actual AVC denials rather than disabling SELinux.

## Timer start-limit correction

The original batch template allowed only five starts per fifteen minutes. That
also counts successful oneshot starts, and conflicts with the minute lightning
timer. The generated batch template now uses `StartLimitIntervalSec=0`; stream
services retain their crash-loop limiter. For an existing installation, apply
only the lightning override:

```sh
sudo install -D -m 0644 \
  deploy/systemd/overrides/webnmap-ingest@lightning.service.d/10-timer-start-limit.conf \
  /etc/systemd/system/webnmap-ingest@lightning.service.d/10-timer-start-limit.conf
sudo systemctl daemon-reload
sudo systemctl reset-failed webnmap-ingest@lightning.service
sudo systemctl start webnmap-ingest@lightning.service
```

The local audit on December 2, 2026 found recent `start-limit-hit` failures, but
all 346 archived strikes in the checked four-hour window were already stored.
There were also 140 zero-byte feed archives: the current database timeline lists
minutes containing strikes, so those empty minutes do not create timeline dots.
No archive replay or database deletion was needed. Installing this override
requires administrator privileges; the investigation account could not install
it with passwordless sudo.
