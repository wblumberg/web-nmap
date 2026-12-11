# Shared LDM ingestion

`webnmap-ldm DEPLOYMENT PROFILE` selects an explicit deployment, then runs a
profile from `settings/ingest_jobs/delivery_profiles.yaml`. Profiles reference the existing
pipeline catalog for their decoder and Python runtime. Adding a feed usually
means adding a profile rather than writing another shell wrapper.

The implementation and examples are prepared in the development checkout.
Installation, pqact changes, database writes and service changes are separate
operator steps; none were performed while implementing this framework.

## Delivery contracts

| Profile | Input | Decoder | Initial validation |
| --- | --- | --- | --- |
| `surface-metar` | raw stdin | surface METAR/SPECI | `--dry-run` |
| `surface-marine` | raw stdin | surface SYNOP/SHIP/BUOY | `--dry-run` |
| `lightning-spool` | LDM metadata-framed stdin | existing durable spool writer | `--plan`; `--execute` writes spool files |
| `lightning-file` | completed file | lightning database ingest | `--dry-run` |
| `vad` | completed file | VAD database ingest | `--dry-run` |
| `goes` | completed NetCDF file | GOES Zarr converter | `--plan` |
| `mrms` | completed GRIB2 file | MRMS Zarr converter | `--plan` |

Raw stdin profiles need `PIPE -close`, without `-metadata` or `-strip`.
`lightning-spool` needs `PIPE -close -metadata`; framing is passed unchanged to
the existing adapter. Every invocation handles one product and waits for EOF.
Do not use a persistent PIPE with these profiles.

File profiles require `--file /absolute/completed/file`. They preserve the
existing FILE archive workflow and are suitable for manual replay or a consumer
that invokes them after closing a file. GOES sets `--min-age-seconds 0` because
its input must already be complete. The framework does not watch directories
or add a raw-stdin decoder to GOES, MRMS or VAD. Keep their existing scheduled
or watch consumers until deliberately migrating them. A separate pqact EXEC
rule following a FILE rule does not establish a file-completion guarantee.

## Install and test as ldm

From the development checkout, prepare the stable adapter and a private **dev**
configuration. The `prod.env.example` is provided for a later production
deployment; `/opt/webnmap` must contain this framework before selecting it.

```bash
sudo install -d -m 0755 /opt/webnmap-adapters
sudo install -m 0755 tools/launchers/run_ldm_ingest.sh /opt/webnmap-adapters/webnmap-ldm
sudo install -d -o ldm -g ldm -m 0700 /home/ldm/etc/webnmap
sudo install -o ldm -g ldm -m 0600 deploy/environment_templates/ldm/dev.env.example /home/ldm/etc/webnmap/dev.env
sudo install -d -o ldm -g ldm -m 0750 /home/ldm/var/webnmap/dev/state /home/ldm/var/webnmap/dev/logs
```

Review the private file's paths before running. `ldm` needs traversal/read
access to the checkout and Python environment. On this host the Miniforge
parent-directory permissions previously blocked `ldm`; see the access checks
in [the surface setup guide](surface-ldm-direct.md). The shared launcher uses
the backend environment, including for the lightweight lightning spool profile.
For spool testing, provision the dev directory with the intended shared group:

```bash
sudo install -d -o ldm -g ldm -m 2770 /data/spool-dev/lightning
```

Surface testing does not require the raster output directory or lightning
spool. Configure `WEBNMAP_SURFACE_STATIONS` if using a station CSV. The existing
surface decoder's feed-format coverage is unchanged by this launcher.

For global METAR/marine coverage, build the combined station CSV with
`python -m tools.assets.build_surface_stations`. See the
[surface ingest guide](../backend/ingest_pipelines/observations/surface/README.md) for
worldwide metadata, international report handling and explicit quarantine of
invalid reports. The [global FILE rules](../deploy/ldm_rules/surface-global.pqact.conf)
replace geographically restricted archive rules; avoid overlapping FILE actions.

Inspect the command first, then replay one saved raw bulletin:

```bash
sudo -u ldm /opt/webnmap-adapters/webnmap-ldm dev surface-metar --plan
sudo -u ldm /opt/webnmap-adapters/webnmap-ldm dev surface-metar --dry-run < /path/to/saved-metar.wmo
sudo -u ldm tail -n 40 /home/ldm/var/webnmap/dev/logs/surface-metar.log
```

The input redirection is performed by the calling shell; that account also
needs permission to read the saved file. `--plan` prints a command without
reading input or running a decoder; it is for manual inspection, not a live
pqact action. Decoder options can follow a literal `--`, for example
`--dry-run -- --received 2026-11-20T12:00:00Z` for archived surface reports.

For initial live-feed testing, the prepared
[`surface-dev.pqact.conf`](../deploy/ldm_rules/surface-dev.pqact.conf) keeps
the raw archive and sends a second copy to the **dev** decoder in dry-run mode.
It contains actual tabs. Append it to a candidate configuration, validate that
candidate with the installed pqact tooling, and only then install/reload it.
The surface setup guide documents this host's `pqactcheck` and reload commands.
No upstream WMO request change is needed for the configuration previously
inspected on this host.

To enable database writes, put the intended development `TIMESCALE_CONN` in
`dev.env`, test one delivery with `--execute`, then change the pqact command
from `--dry-run` to `--execute`. Alternatively set `WEBNMAP_LDM_DRY_RUN=0` in
that deployment file and omit either override. The examples default to dry-run.
GOES, MRMS and the spool writer have no native dry-run and refuse to execute
in that mode; use `--plan` or explicitly select `--execute`.

Do not add a second lightning spool action alongside the existing one for the
same destination. A future migration would replace that action, keeping
`-metadata`, and retain the independent FILE archive.

## Deployment separation

The stable adapter reads `/home/ldm/etc/webnmap/DEPLOYMENT.env`. It clears
inherited `WEBNMAP_*`, `TIMESCALE_CONN`, Python search-path settings and cache
settings before loading that trusted shell file. `WEBNMAP_LDM_CONFIG_DIR`
can select a different configuration directory before invocation.

Each deployment explicitly selects its code root, backend Python, log root,
state root, output data root and optional spool/database. The launcher disables
automatic python-dotenv loading, so the checkout's private `.env` is not used.
Keep dev and prod databases, output, spool and state paths separate. Sharing
only the raw input archive is fine. Development code changes affect any LDM
command currently selecting that checkout.

The registry contains no credentials. Local profile/limit overrides belong in
ignored `settings/ingest_jobs/delivery_profiles.local.yaml`, or select a complete replacement
with `WEBNMAP_LDM_FILE` in the deployment file. Arrays replace arrays; nested
objects merge. Decoder arguments are passed as an argument list without a
shell. Runtime selectors use `settings/python_runtimes.yaml`.

## Concurrency, failures and diagnostics

Limits are shared by pipeline within one deployment's state directory. METAR
and marine therefore share the surface slot. Current defaults are one decoder
at a time per pipeline, except MRMS, which allows two. Waiting arrivals poll
for a slot until the queue timeout; there is no FIFO guarantee. Decoder runtime
has a separate timeout. SIGTERM, SIGINT and runtime timeout terminate the
decoder process group, with a five-second grace period before SIGKILL.

This launcher does not take the scheduled runner's immediate-rejection lock.
Its slots also do not coordinate with independently started batch/watch jobs.
In particular, the GOES decoder retains its own nonblocking output lock: stop
an overlapping GOES batch consumer before switching that output to this path.

Logs are `WEBNMAP_LDM_LOG_ROOT/PROFILE.log`: decoder stdout/stderr plus JSON
lifecycle records with run IDs. They append; arrange normal operational log
rotation for long-running use. The runner records no environment or decoder
arguments in status. Decoder output itself is retained in its log.

`WEBNMAP_STATE_ROOT/ldm/status/PIPELINE-SLOT.json` records the current or last
delivery for each slot, keeping the number of status files bounded. It is not
a complete delivery history. Queue failures are logged before a slot is
acquired. An uncatchable kill or host crash can leave stale running status;
check the recorded process IDs in that case. Locks release on process exit.

With the deployment variables exported, inspect the registry and slot state:

```bash
./webnmap ldm list
./webnmap ldm describe surface-metar
./webnmap ldm status
./webnmap ldm run vad --file /path/to/completed.nids --dry-run
./webnmap ldm run mrms --file /path/to/completed.grib2 --plan
```

Failures return nonzero; queue/runtime timeout returns 124 and SIGTERM returns
143. Direct PIPE is not a durable queue: failure, timeout or a host crash does
not automatically retry a product. Raw archives allow replay; the existing
lightning spool provides a durable alternative where chosen. Heavy conversions
may still benefit from a file consumer or queue to avoid backing up pqact.

The earlier `webnmap-surface-direct` wrapper remains compatible with its own
environment file. New installations should use this shared path; the old
wrapper does not gain these slot/status features automatically.

## Validation

The targeted pipeline CLI, legacy surface launcher, shared LDM runner and
surface decoder suites passed (46 tests; one optional database integration
test skipped). Coverage includes real surface decode-only ingestion, real
metadata-framed lightning spooling into a temporary directory, unchanged binary
stdin, alias concurrency, queue/runtime timeout, descendant termination,
failure exit codes, and private deployment selection. GOES, MRMS and VAD
profile command construction was checked; their real product conversion was
not exercised as part of these framework tests.

The installed pqact successfully parsed a temporary candidate containing the
current rules plus the new development surface rules. It used `/dev/null` as
its queue, leaving the live queue and configuration untouched.
