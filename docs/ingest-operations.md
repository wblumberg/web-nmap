# Ingest services and retention

Run commands from the project root. **All filesystem cleanup policies start
disabled, with no retention ages selected.** No services are installed or started
by the repository commands below. The generated units run as `gblumberg`, load
the project root `.env` through the normal pipeline CLI, and use the configured
backend and dynamical Python environments.

## Configuration map

| File | Purpose |
| --- | --- |
| `settings/ingest_jobs/job_registry.yaml` | Ingest inventory, inputs, outputs, implementation, guide |
| `settings/ingest_jobs/service_profiles.yaml` | Service profiles, native arguments, dependencies, intervals |
| `settings/ingest_jobs/service_profiles.local.yaml` | Optional local service overrides; ignored by git |
| `settings/ingest_jobs/retention_policies.yaml` | Per-pipeline processed/input policies; all disabled |
| `settings/ingest_jobs/retention_policies.local.yaml` | Optional local retention overrides; ignored by git |
| `.env` | Credentials, runtime selectors, data/spool paths |
| `deploy/systemd/generated/manifest.json` | Rendered units, service user, scheduled jobs |

Local JSON files recursively overlay their defaults; arrays replace arrays.
Copy the corresponding `*.local.example.json` to get started. Keep credentials
in `.env`. `WEBNMAP_SERVICES_FILE` and `WEBNMAP_RETENTION_FILE` select complete
replacement JSON files instead of the defaults and local overlays.

Profiles expand `${NAME}` and `${NAME:-default}` using the root `.env` and
exported environment. Arguments are passed directly to Python, without a shell.
Units do not use a systemd `EnvironmentFile`, so dotenv quoting and precedence
remain the same as interactive CLI runs. The service account needs read access
to this checkout and `.env`, execute access to both Python environments, and
write access to configured outputs, state directories, and consumed spools.

## Service inventory

```sh
./webnmap services list
./webnmap services doctor hrrr
./webnmap services doctor mrms
```

`doctor` checks profile arguments, required environment keys, local inputs,
runtime modules, upstream executables, run-state permissions, retention status,
and whether the systemd unit is installed. It does not contact providers or
test database connectivity. A missing unit is expected before installation.
Missing environment values are identified by name; their values are not printed.

| Jobs | Type | Default schedule |
| --- | --- | --- |
| `hrrr`, `rrfs` | batch | 15 minutes after completion |
| `gefs050`, `ifs_ens`, `gfs` | batch | 1 hour after completion |
| `surface`, `lightning`, `vad`, `goes` | batch | 1 minute after completion |
| `alerts` | batch | 2 minutes after completion |
| `lsr`, `recon` | batch | 5 minutes after completion |
| `airnow`, `ascat` | batch | 15 minutes after completion |
| `cyclones` | batch | 1 hour after completion |
| `mrms`, `aircraft` | continuous | start once; restart after failure |
| `grib`, `zarr-sync`, `synoptic` | custom batch | configure native arguments first; no default timer |
| `lightning-spool` | LDM stdin handoff | invoked by pqact; schedule the `lightning` consumer |
| `retention` | maintenance batch | 1 hour after completion; disabled policies do nothing |

Surface/lightning services consume the existing LDM spools; they do not install
or configure LDM producers. GOES requires `WEBNMAP_GOES_INPUT_ROOT`. MRMS defaults
to `/data/incoming/mrms/CONUS`; VAD defaults to `/data/nexrad/NVW`. Aircraft requires
the FAA SWIM executable/configuration. Recon requires its external Python helper
(`WEBNMAP_RECON_HELPER`). Use each pipeline's guide and `doctor` before enabling it.
The [lightning LDM setup](lightning-ldm-setup.md) provides the producer rule and
shared-directory permissions for the `ldm` and `gblumberg` accounts.

Forecast services generate operational products, without `--preview`. API
discovery must point at the corresponding output root via
`WEBNMAP_DYNAMICAL_ROOT`; a preview-only API root will not show operational
outputs. HRRR and RRFS each run their consolidated model job, which manages the
separate upstream horizons/cadences.

## Render, install, and enable selected jobs

```sh
./webnmap services render --user gblumberg
systemd-analyze verify deploy/systemd/generated/*.service deploy/systemd/generated/*.timer
```

Rendering writes files under `deploy/systemd/generated/` and a manifest; it does
not call `systemctl`. Regenerate after moving the checkout, changing the backend
interpreter, service user, or timer intervals. Profile arguments and `.env` are
read on every service invocation; restart a continuous service after changing
them. Remove retired timers explicitly if you previously installed them;
rendering does not remove old installed units.

Install the validated generated units when ready:

```sh
sudo install -m 0644 deploy/systemd/generated/*.service deploy/systemd/generated/*.timer /etc/systemd/system/
sudo systemctl daemon-reload
```

Enable only the jobs whose inputs and dependencies you have configured. Examples:

```sh
sudo systemctl enable --now webnmap-hrrr.timer webnmap-rrfs.timer
sudo systemctl enable --now webnmap-surface.timer webnmap-lightning.timer
sudo systemctl enable --now webnmap-stream@mrms.service
```

Batch template: `webnmap-ingest@PIPELINE.service`.
Continuous template: `webnmap-stream@PIPELINE.service`.
Timers: `webnmap-PIPELINE.timer`. Timers wait until the previous batch finishes,
then wait the configured interval; they do not launch overlapping copies. CLI
runs also take a per-pipeline process lock. Batches time out after six hours;
continuous workers restart after a failure with a 30-second delay and a start
limit. Both templates terminate their child processes when stopped.

Run a configured batch once, or stop future scheduling:

```sh
sudo systemctl start webnmap-ingest@hrrr.service
sudo systemctl disable --now webnmap-hrrr.timer
sudo systemctl stop webnmap-ingest@hrrr.service
sudo systemctl disable --now webnmap-stream@mrms.service
```

Stopping a timer alone does not stop a running batch. After fixing a repeatedly
failing stream, use `sudo systemctl reset-failed webnmap-stream@mrms.service`
and start it again.

## Status and debugging

```sh
./webnmap services status
./webnmap services status hrrr --json
./webnmap services logs hrrr --since '2 hours ago' --lines 100
./webnmap services logs mrms --follow
./webnmap services doctor surface
./webnmap ingest status hrrr --json
systemctl list-timers --all 'webnmap-*'
```

Service status reports loaded/active state, last result, exit status and restart
count; JSON includes timer state and its next monotonic deadline. An idle
successful batch is normally `inactive/dead` with `Result=success`. Ingest status
reports the last CLI run and published forecast cycles. Neither alone proves
fresh data: compare published valid times with provider expectations and NMAP's
dataset-status panel. A process can be alive while upstream data is delayed.

For a failure: inspect logs, run `doctor`, then reproduce interactively using the
profile arguments shown in `service_profiles.json`. Use `ingest run PIPELINE --plan` to
check its interpreter and command, or `ingest run PIPELINE -- --help` for native
options. Check input arrival, `.env` keys, provider availability, output disk
space/permissions, and database connectivity as indicated by the actual error.
Journal access may require membership in `systemd-journal` or `sudo journalctl`.
Host journald settings control how long logs survive and whether they persist
across reboot; these units do not change that host policy or send notifications.

CLI state is stored in `${WEBNMAP_STATE_ROOT:-/data/store/state}/pipelines/`.
Cleanup summaries are in the sibling `cleanup/` directory. Detailed deletion
paths are logged to stdout/journald; audit summaries record counts and errors.
Exit status is nonzero for a failed worker or cleanup error. An active-writer
skip is expected and retried on a later cleanup run.

## Choose a retention policy later

Current behavior, including with `--apply`, is no deletion:

```sh
./webnmap ingest cleanup all
./webnmap ingest cleanup hrrr --preview
```

Each pipeline has independent `processed` and `inputs` policies. To activate a
policy later, choose a positive `max_age` such as `48h`, `7d`, or `2w` and set
`enabled` to `true` in `retention.local.json`. `null` is intentionally not an age.
`keep_latest` defaults to two processed stores per feed/product/channel even
when those stores exceed the age. Forecast age uses initialization time;
imagery uses analysis/scan time; archived files use modification time. A
15-minute idle window also protects recently published/downloaded items.

Review a plan before applying it. For example, the following supplies a
**hypothetical one-off age**, without enabling any saved policy:

```sh
./webnmap ingest cleanup hrrr --preview --older-than 7d
```

Add `--apply` only when the listed deletions match your chosen policy. Options
include `--target processed|inputs|all`, `--root /dedicated/data/directory`,
`--keep-latest N`, `--preview`, and `--json`. Default execution is a dry run.
`--older-than` temporarily enables the selected target(s) for that invocation;
it does not save a policy. An explicit root takes precedence over preview roots.
For `--target all`, a root override applies only to processed outputs; input
archives retain their independently configured root.

After policies are enabled, cleanup can follow a successful ingest:

```sh
./webnmap ingest run hrrr --cleanup
```

This applies only enabled policies. A failed ingest skips cleanup; an ingest
dry run makes cleanup a plan too. To use this from services, set the profile's
`cleanup_after` to `true`. Alternatively install/enable
`webnmap-retention.timer` for separate periodic checks:

```sh
sudo systemctl enable --now webnmap-retention.timer
./webnmap services status retention
./webnmap services logs retention
```

The maintenance service does nothing while every policy is disabled. It checks
all enabled pipelines and reports individual errors. Batch cleanup skips an
active CLI worker; published-store cleanup also takes the same native locks as
forecast, MRMS and GOES publishers. Changes to an enabled MRMS/GOES output age
also set the service's `--max-age-hours` scan filter to prevent expired outputs
being recreated from retained inputs. Restart MRMS after changing its policy;
manual native invocations must pass that filter themselves if needed.

## What cleanup owns

Processed cleanup recognizes published forecast manifests and MRMS/GOES Zarr v2
frame metadata. It removes whole stores, preserves newest items independently
per upstream feed/channel/product, skips staging/hidden paths and symlinks, and
refuses broad system directories or anything inside the checkout. It rechecks
the plan under writer locks before removing stores from discovery. A frame
already open in a browser can fail to load after its age expires; select an
appropriate retention window for users reviewing older data.

Input cleanup starts without roots or patterns. Configure it only for dedicated
archives of completed inputs with narrow relative file globs. Pending `.ready`
spools, partial files, locks, and files inside Zarr stores are excluded. Source
files may still be owned by LDM's scour policy; do not set two competing owners
without understanding the handoff. Generic file cleanup does not prove that an
arbitrary source file was successfully ingested, so never point it at an
unconsumed queue. Native surface/lightning drains already remove ready files
after their successful database transaction.

Database rows are outside this filesystem policy; Timescale retention remains
in `backend/data_access/postgres/migrations`. Remote dynamical.org archives have no
local source files to delete. GRIB/Zarr-sync custom outputs need a dedicated
publication-aware policy before automated deletion; the default empty policies
do not infer their schema. Stale staging directories and failed deletion
quarantines are left for manual investigation.

Timer behavior and unit options follow the installed systemd 252 documentation:
[timers](https://www.freedesktop.org/software/systemd/man/252/systemd.timer.html),
[services](https://www.freedesktop.org/software/systemd/man/252/systemd.service.html),
and [execution settings](https://www.freedesktop.org/software/systemd/man/252/systemd.exec.html).
