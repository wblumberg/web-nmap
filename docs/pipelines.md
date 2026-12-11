# Data pipelines

See [ingest operations](ingest-operations.md) for systemd schedules, installation,
status/logging, troubleshooting, and disabled-by-default retention policies.

Use the repository command `./webnmap` from the project root (or add the project
root to PATH). The registry at `settings/ingest_jobs/job_registry.yaml` is the operational
index: each entry names its provider, inputs, outputs, runtime, supported mode,
implementation, status, and detailed guide. Listing jobs never imports scientific
libraries, connects to a database, or starts ingest.

```sh
./webnmap ingest list
./webnmap ingest describe hrrr
./webnmap ingest describe surface
./webnmap ingest run hrrr --preview --plan
./webnmap ingest run hrrr --preview --dry-run
./webnmap ingest run hrrr --preview
./webnmap ingest run rrfs --preview
./webnmap ingest status
./webnmap ingest status hrrr --json
```

`ingest status` displays a table for all registered pipelines; pass a pipeline
name to see its row plus the full saved failure explanation and finish time:

```sh
./webnmap ingest status
./webnmap ingest status ifs_ens
./webnmap ingest status ifs_ens --json
```

The check time, state and diagnostic describe the **latest CLI invocation**.
The ingest time and byte columns describe the **last invocation that actually
persisted new data**. Empty checks retain that measurement, with its own date,
so a fast no-op poll does not replace a useful performance sample.

| Column | Meaning |
| --- | --- |
| LAST CHECK (UTC) | Start of the latest invocation, including an empty poll |
| LAST NEW DATA (UTC) | Start of the retained productive invocation |
| INGEST | Measured productive file/batch/cycle processing time, excluding watcher idle time; older byte-aware records fall back to productive invocation wall time |
| NEW | Newly published data files/stores or committed new/changed database rows |
| INPUT | Summed sizes of source files/payloads examined by instrumented decoders, including validation/replay attempts; not actual disk I/O or a count of new database rows |
| OUTPUT | Serialized bytes in newly published stores/files, including Zarr metadata; immutable replays add zero. A Zarr-sync metadata refresh alone does not qualify as new data |
| DOWNLOAD | Received response payload bytes at instrumented HTTP/FTP download sites, including counted partial attempts; cached files contribute zero |
| DL AVG | DOWNLOAD divided by wall time with at least one measured request active; overlapping requests count once, and subsequent conversion/compression is excluded |
| NOTE / FAILURE | Latest diagnostic, abbreviated in the table; select one pipeline for full detail |

Input sizes and downloads alone do not establish that new data reached storage.
Database counters are recorded after commit; ignored duplicates and rolled-back
transactions do not add productive time. Surface corrections/SHEF merges count
when they change a row. Alert novelty compares provider content while retaining
the existing geometry merge behavior. Some external/legacy writers cannot yet
confirm novelty, so their ingest duration remains unavailable.

New measurements retain the latest 20 productive operations within a run. A
watcher measures finite file conversion rather than days of uptime. Finite
batches may include validation, remote waits and checks of reused frames when
the batch also publishes data; this is elapsed processing time, not CPU time.
Selecting a pipeline shows both measured work and total productive invocation
wall time. Failed runs that persisted some data remain clearly labeled failed.

Bytes use binary units (KiB/MiB/GiB). HTTP payload sizes are measured after any
HTTP content decoding, rather than TCP/TLS wire bytes. Downloads include request
setup and response waiting; retry sleeps outside measured requests are excluded.
Dry runs, previews and help/list invocations are labeled in STATE so they are
not mistaken for a normal ingest. A zero means that the instrumented operation
did no work; `—` means unavailable or unmeasured. OUTPUT does not estimate
TimescaleDB table/index size or count ancillary contour database writes.

Byte coverage includes GOES/MRMS, dynamical forecast publication, SPC REFS,
SFCOA-HRRR, GRIB, Zarr sync, the five gridded guidance products, surface,
lightning, VAD, alerts, AirNow, ASCAT and cyclone downloads. Instrumentation is
specific to each path: for example, the Icechunk client used by dynamical.org
forecasts does not expose actual network transfer bytes here, so these runs
report published output size and leave DOWNLOAD/DL AVG unmeasured. External
aircraft/recon helpers, Synoptic, GEMPAK and spool handoffs may also leave byte
columns unmeasured. Measurement is opt-in through the CLI and does not scan
whole output archives or reload weather arrays to derive a size.

New runs save a bounded, credential-redacted stderr failure explanation, while
keeping native stdout/stderr visible. Errors earlier in a batch are retained
even if later progress fills the log tail. Startup/admission failures preserve
their diagnostics too. If a process disappears without recording completion,
status reports it as interrupted; its exact finish time/cause is unknown.
Older records remain readable. When an old failure lacks useful detail, status
can recover the matching attempt from the existing per-pipeline cron log under
`${WEBNMAP_INGEST_LOG_ROOT:-$HOME/.local/state/webnmap/log}`. It does not ingest
data or modify logs/state to do this. Without a matching log the cause remains
unknown. IFS/RRFS incomplete coverage now reports the blocked field, observed
and required member coverage, and pending lead count, with state `waiting` and
temporary exit code 75. This identifies insufficient usable inputs; it does
not establish why the provider/selection supplied insufficient coverage.
Already-running workers acquire the new
accounting on their next invocation. Direct native/compatibility-module runs
and per-delivery `webnmap ldm` jobs are outside this CLI invocation table.
`ingest describe <pipeline>` continues to return the pipeline definition.

`--json` keeps the existing list and published-cycle inventory, adding measured
`input_bytes`, `output_bytes`, `download_bytes`, `download_seconds`,
`download_bytes_per_second` and `failure_reason` where available. The latest
attempt retains its raw `elapsed_seconds` for compatibility; it is not presented
as ingest duration unless new data were persisted. `last_productive_run`
contains the coherent retained timing/bytes/resource sample. State and live
byte sidecars live in `${WEBNMAP_STATE_ROOT:-/data/store/state}/pipelines/`.
Published feed/cycle counts printed below the table are inventory totals,
separate from this invocation's bytes.

To compare ingest concurrency:

```sh
./webnmap ingest status hrrr --history
./webnmap ingest status ifs_ens --history --limit 20
./webnmap ingest status --history --json
```

The CLI retains the latest 100 productive and 20 other finished attempts per
pipeline, so empty checks cannot evict useful comparisons, and keeps the last
productive measurement separately, even after many empty/error polls. Preview
measurements are separate from production. History lists productive samples,
workers, CPU use in average cores, peak process RSS and the number of other
heavy jobs observed. Full details also include capacity queue time, total CLI
overlap and pipeline names. Overlap is sampled every 0.5 seconds, so very short
jobs can be missed. Direct/native jobs and other programs are not counted.
PID birth identity prevents a reused PID from counting as a long-lived ingest.

CPU time covers the script and waited-for children. RSS is the largest observed
single-process high-water mark, not the sum of simultaneous child processes;
threaded model work is in the main process. Productive operations retain their
own CPU time; a long-lived watch process's overall CPU average includes idle.
These are measurements, not enforced OS CPU/memory limits.

Dynamical records include source/cycle identity, recipe hash, grid shape,
encoding, field count, newly published lead hours and
per-cycle work time. History sums retained work across polls, excluding waiting
between polls. A cycle is labeled fully measured only if the recorded new leads
cover its expected leads; starting measurement partway through a cycle remains
explicitly partial. An already-published cycle cannot be backfilled as a timing
benchmark from manifests alone.

Compare similar cycle/lead counts, regions, products, worker counts and storage
encoding at different overlaps. Look for increasing seconds per new lead/file
and decreasing aggregate throughput, alongside RSS and CPU use. Different work
sizes and warm caches can otherwise look like concurrency effects. A single
status snapshot cannot identify the fastest concurrency setting.

The existing cooperative budget in `settings/ingest_jobs/resource_limits.yaml` defaults
to two heavy jobs, eight workers per model job and one native thread per worker,
with CPU/RAM reserves. Effective limits can be reduced by machine capacity or
local configuration. Short observations bypass the heavy-job pool. Resource
defaults are a starting allocation, not a measured saturation point; this
accounting change does not increase them or run a live load test.

Focused validation for the CLI accounting and instrumented ingest paths:

```sh
/opt/miniforge3/envs/webnmap/bin/python -m pytest -q backend/ingest_pipelines/tests/test_{productive_ingest,cli,resources,progress,ingest_status,ingest_telemetry,gridded_guidance,forecast_runner,spc_http,spc_refs_schedule}.py
/opt/miniforge3/envs/webnmap/bin/python -m pytest -q backend/api/tests/test_goes_zarr_ingest.py backend/api/tests/test_surface_ingest.py backend/api/tests/test_lightning_ingest.py backend/api/tests/test_vad_ingest.py backend/api/tests/test_ascat_ingest.py
/opt/miniforge3/envs/webnmap/bin/python -m pytest -q backend/api/tests/test_sfcoa_hrrr.py::test_ingest_byte_counts_include_only_new_published_output backend/api/tests/test_sfcoa_hrrr.py::test_invalid_inputs_never_publish backend/api/tests/test_sfcoa_hrrr.py::test_fetch_uses_utc_date_final_first_and_retries_final backend/api/tests/test_sfcoa_hrrr.py::test_fetch_upgrades_legacy_frames
./webnmap ingest status
./webnmap ingest status surface
```

`--plan` prints the selected command without launching it. Forecast `--dry-run`
opens provider metadata and builds a lazy plan; it does not fetch field grids or
publish stores. All additional options are passed to the native pipeline. Use
`--` to explicitly separate those arguments, particularly native `--help`:

```sh
./webnmap ingest run vad -- --help
./webnmap ingest run surface -- drain /data/spool/surface --dry-run
./webnmap ingest run mrms -- --input-root /data/incoming/mrms --output-root /data/store --watch
./webnmap ingest run hrrr --preview --cycle 2026-11-13T18:00:00Z
```

Per-feed input flags remain documented by each runner's `--help` and guide. The
CLI does not guess input paths, start a scheduler, or install systemd units.
Supported modes distinguish on-demand batches, long-running streams/watchers,
and LDM spool handoffs. `active` means a supported implementation, not that a
process is currently running. Synoptic is experimental; GEMPAK surface ingest is
a legacy alternative to the native surface decoder.

## Timing and progress

All jobs launched with `./webnmap ingest run` now report a timestamped start,
periodic running status (every 30 seconds by default), elapsed duration and
final exit status. The durable invocation JSON also includes `elapsed_seconds`.
Python child output is unbuffered so redirected logs update during the run.
`--plan` still only prints the command and creates no run state.

SFCOA-HRRR, SPC REFS, dynamical.org, GOES, MRMS, GRIB conversion, Zarr sync and
alerts additionally report internal stages, including when run through their
native or compatibility Python entry points. Forecast progress distinguishes
checked/available/pending hours; SFCOA reports field conversion; SPC reports
chunk and native-archive work; dynamical writes report completed Dask tasks.
These stages include elapsed times, periodic heartbeats during blocking work,
and rates/estimated remaining time when the total is known. Progress on lazy
forecast planning does not imply field grids have been downloaded. Dask tasks
combine remote reads, calculations, compression and writes; their ETA is a
work-count estimate, rather than a network throughput measurement.

Dynamical incremental publication now distinguishes `reused`, `new` and
`pending` forecast hours. Its `processing` count and ETA cover hours that still
need work, using the most recent eight processing durations; quick checks of
already-published hours do not inflate the estimated rate. The launcher total
can include multiple model feeds and resumed older cycles, while an hour-stage
ETA describes only its current cycle.

Forecast output logs separately time Zarr array/metadata preparation and the
read/compute/compress/write graph. The provider-coverage probe computes the first
input's output fields and coverage together, retaining those arrays for the
write instead of downloading that input twice. Other inputs remain lazy.
Immutable manifest compatibility checks are cached within a publication run;
newly appearing stores are still validated under the output lock. Each new run
validates existing manifests again. These changes retain field values, packing,
atomic publication and immutable replay behavior.

Default output is useful without extra options. Use `--verbose` for individual
fields/chunks, `--quiet` to suppress the new informational status, and
`--progress-interval SECONDS` to change the heartbeat. Put common options before
`--` so they apply to the launcher and are inherited by the instrumented child:

```sh
./webnmap ingest run sfcoa-hrrr -- --fetch
./webnmap ingest run spc-refs --verbose --progress-interval 10 -- --cycle latest
./webnmap ingest run rrfs --progress-interval 10
./webnmap ingest run alerts -- --fetch
python -m backend.ingest_pipelines.forecasts.spc_refs --verbose --progress-interval 10
tools/launchers/run_dynamical_products.sh hrrr rrfs --verbose --progress-interval 10
```

Export `WEBNMAP_PROGRESS_INTERVAL` and `WEBNMAP_INGEST_LOG_LEVEL` (`INFO`,
`DEBUG`, `WARNING` or `ERROR`) to set defaults. These controls apply to status
logging; existing stdout JSON, paths and alert reports keep their formats.
The new status messages go to stderr. Failed or interrupted stages retain the
original exceptions/exit codes, and pending provider coverage is labeled
`PENDING`. Heartbeats are stopped when each stage exits. No data are loaded a
second time merely to measure progress.

## Zarr metadata publication

Browser-facing stores should publish consolidated metadata by default. For Zarr
v2, call `zarr.consolidate_metadata(store_path)` after writing all arrays and
attributes, before renaming a staged store into its published location. Xarray
writers should use `consolidated=True`; finish any deferred computation before
publication. Regenerate the index whenever metadata changes, including after
adding contour arrays or rechunking. Consolidation indexes metadata only: chunk
layout, compression and field values stay the same.

SFCOA-HRRR, MRMS, SPC REFS, dynamical/ensemble output and the GOES and GRIB
converters write consolidated metadata. The rechunking and contour tools refresh
it after changing a store. Zarr sync preserves the remote consolidated index.
Zarr v3 stores use their inline consolidated metadata; the API provides a v2
compatibility index at `.zmetadata` for its existing browser transport.

The frontend opens one native-store index per frame before reading variables,
in both worker and main-thread paths. Older stores without an index fall back
to individual metadata. Virtual `/fhr/` forecast views retain their synthesized
per-array metadata because their two-dimensional shapes can differ from the
native store. Frame bundles already contain their own metadata. Diagnostics
record `metadataMode`, `metadataLoadMs` and any `metadataFallback`; the Delivery
tab shows the `.zmetadata` request and its cache/transfer information.

## Layout and ownership

The [backend architecture guide](../backend/ARCHITECTURE.md) maps the complete
application. The principal owners are:

```text
backend/api/                   HTTP serving and availability discovery
backend/ingest_pipelines/       acquisition, decoding, derivation and publication
backend/weather_definitions/    field meanings and provider identities
backend/data_access/postgres/   database connections, queries and migrations
settings/ingest_jobs/           jobs, execution profiles and policies
settings/field_recipes/         calculation requests and preview variants
settings/grid_encodings/        numeric encoding profiles
settings/python_runtimes.yaml   interpreter selection
environments/python/           requirements and Conda definitions
reference_data/                 static scientific and geographic inputs
tools/                         maintenance, generators and launchers
deploy/                        units, LDM rules and environment templates
```

A feed's implementation and guide live together. Shared decoding and database
code serves both pipelines and API readers. Use canonical paths directly;
processing compatibility wrappers have been retired.

## Configuration and environments

LDM deliveries have a [shared launcher and profile registry](ldm-ingest.md)
with explicit dev/prod deployment files, stdin/file contracts, waiting
concurrency limits, timeouts and per-slot status. Its private deployment file
is authoritative; it does not load the checkout's `.env`.

The project root `.env` is loaded for runs; exported values take precedence.
Credentials stay in `.env`, never in the job registry or recorded run state.
`WEBNMAP_BACKEND_PYTHON` and `WEBNMAP_MODEL_INGEST_PYTHON` select interpreters. Defaults
are in `settings/python_runtimes.yaml`, including the installed conda
locations. Use the Conda YAML files under `environments/python/` to create them.

Keep dynamical processing in its dedicated environment: it uses modern
Icechunk/Zarr libraries, while the API reads the locally published Zarr v2.
The backend YAML includes surface and MRMS dependencies. Database inspection is `./webnmap db inspect tables`;
maintenance commands are listed by `./webnmap tools list`.

Runtime output stays outside the repository. Run state is atomically recorded
under `${WEBNMAP_STATE_ROOT:-/data/store/state}/pipelines/`; `status` reports the
last CLI invocation and scans forecast manifests for published cycles. Jobs
started outside this CLI have no recorded invocation. Batch failure preserves
its exit code; interrupted workers are not reported as completed. A command plan
has no status side effects. Existing database/data health remains available in
NMAP's dataset-status panel.

## Shared machine capacity

`./webnmap ingest run` and the scheduled service runner share a pool for heavy
forecast, gridded conversion, and Zarr transfer jobs. On a 32-CPU, 62-GiB machine,
the defaults allow two heavy jobs at once and allocate eight Dask workers per
dynamical job, four transfer workers for SPC REFS/Zarr sync, and one worker for
SFCOA/conversion. Extra heavy jobs wait with timing/heartbeat messages and show
as `queued` in `ingest status`. Existing per-pipeline locks still prevent two
copies of the same pipeline. Alerts, short observation jobs, and continuous
LDM consumers stay outside the heavy pool so a forecast backlog cannot hold
them up. Leases are inherited by the ingest subprocess and released when both
launcher and subprocess exit, including crashes.

The pool is configured in `settings/ingest_jobs/resource_limits.yaml`; use an ignored
`settings/ingest_jobs/resource_limits.local.yaml` overlay or `WEBNMAP_RESOURCES_FILE` for
machine-specific settings. Defaults reserve four logical CPUs and eight GiB,
estimate two GiB per worker, and reduce both slots and workers on smaller
machines. Each child also uses one native BLAS/OpenMP thread; forecast Blosc
compression follows `native_threads` too. This prevents nested thread pools
from multiplying the Dask allocation. These are cooperative admission and
thread budgets, not OS-enforced CPU or RAM limits; other applications, LDM,
provider clients, and explicit standalone scripts still consume resources.
All runners on the machine must use the same state root and resource config.
Changing the budget requires letting active jobs finish first.

For IFS ENS, the former two-worker default underused this machine for independent
field reads and ensemble reductions. Start with the allocated eight workers:

```sh
./webnmap ingest run ifs_ens
./webnmap ingest run spc-refs -- --cycle 2026112512
./webnmap ingest status --json
```

`-- --workers 4` requests fewer workers; requests above the per-job budget fail
with an actionable error. `WEBNMAP_DYNAMICAL_WORKERS` is also checked against
that budget. To experiment with one larger forecast job, an example local
overlay is `{"version":1,"max_jobs":1,"workers_per_job":16}`. Compare equivalent
new forecast hours before keeping that setting; published-hour skips are not a
throughput benchmark. The write log now reports wall time, process CPU seconds,
average CPU cores used, and worker count. Low CPU use during a slow write points
to waiting on I/O; high CPU use makes extra network concurrency less useful.
The supplied IFS log identifies the combined read/compute/write stage as the
dominant cost, but does not separate upstream latency from decompression and
reductions, and does not establish the optimal worker count.

Resolved dynamical products also use a cycle-local decoded input cache (512 MiB
per job). It targets accumulated precipitation and inputs shared by diagnostics,
so each required regional input need not be fetched again for each independently
published hour. `-- --read-cache-mib 0` disables it; a different MiB limit or
`WEBNMAP_DYNAMICAL_READ_CACHE_MIB` changes the bound. It does not prefetch skipped
hours or change recipe fingerprints. See the [processor performance notes](../backend/ingest_pipelines/forecasts/dynamical/README_dynamical.md)
for measured read reductions, memory accounting and provider chunk layouts.

Dry runs/help bypass admission, and `--plan` still writes nothing. The model
launcher `run_dynamical_products.sh` uses this pool for model-oriented jobs.
Direct `python -m ...` runners and the launcher's individual feed/config mode
retain their own worker settings and bypass shared admission; prefer the CLI
when running multiple ingests. No installed service definitions or schedules
are changed by this configuration.

## Unified HRRR and RRFS sources

NMAP lists **HRRR · dynamical.org** (`DYNAMICAL_HRRR`) and
**RRFS · dynamical.org** (`DYNAMICAL_RRFS`). Horizon and cadence belong to the
selected initialization. The cycle picker displays the actual published range
and cadence; a short preview therefore correctly shows only its sampled leads.

The upstream feeds retain separate physical stores and provenance:

- HRRR: `hrrr18` and `hrrr48` (the current extended configuration is 48 h).
  The model runner processes the latest extended cycle and latest short cycle,
  skipping the short job when the extended store already covers that same cycle.
- RRFS: `rrfs84` and `rrfs_subhourly`. Both jobs are needed: the 15-minute feed
  supplies additional surface times, while the hourly feed supplies upper-air
  and storm diagnostics. They may have different latest initializations.

The catalog combines only stores with the **same initialization and native
grid**. Each request resolves an exact field and lead; there is no extrapolation,
nearest-lead substitution, cross-cycle stitching, or invented 15-minute CAPE/UH.
For overlapping published recipes, richer field coverage takes precedence,
then the longer horizon. Native stores are immutable and are not rewritten.

Per-cycle catalog metadata includes feed provenance and `field_hours`. Adding
`?variables=temperature_2m,surface_cape` to `/cycles`, `/cycles/latest` or `/fhrs`
returns only common available steps/cycles for those fields. The selector uses
this inventory for its chosen product; the map preserves missing frames instead
of repeating a nearby diagnostic. Declared F000 gaps remain field-specific.

Saved IDs `DYNAMICAL_HRRR18`, `DYNAMICAL_HRRR48`, `DYNAMICAL_HRRR60`,
`DYNAMICAL_RRFS18`, `DYNAMICAL_RRFS84` and `DYNAMICAL_RRFS_SUBHOURLY` resolve through
compatibility aliases. Saved procedures migrate to the canonical IDs when opened.
The legacy non-dynamical HRRR provider is hidden from the source picker when the
unified source exists; its original HTTP ID remains available.

Published data roots retain their meanings:

- Operational generation: `/data/store/grid/dynamical`.
- Product previews: `/data/store/grid/dynamical-products-preview`.
- API discovery: `WEBNMAP_DYNAMICAL_ROOT` in `.env`.
- Generation override: `WEBNMAP_DYNAMICAL_PRODUCTS_ROOT` or `--output-root`.

New model sources require a backend restart for initial registration. Additional
cycles and feed stores are discovered through the normal inventory scan. The
current preview root and existing stores work without a data migration.

## Pipeline inventory

The following table is generated from `settings/ingest_jobs/job_registry.yaml` when this
guide is updated. Use `ingest describe` for full input/output information.

| Pipeline | Provider | Mode | Status |
| --- | --- | --- | --- |
| `hrrr` | NOAA / dynamical.org | batch | active |
| `rrfs` | NOAA / dynamical.org | batch | active |
| `gefs050` | NOAA / dynamical.org | batch | active |
| `ifs_ens` | ECMWF / dynamical.org | batch | active |
| `gfs` | NOAA / dynamical.org | batch | active |
| `surface` | LDM surface reports | spool / batch / drain | active |
| `lightning` | LDM ACAD/NLDN | batch / drain | active |
| `lightning-spool` | LDM ACAD/NLDN | spool | active |
| `vad` | NOAA NEXRAD LDM | batch | active |
| `aircraft` | FAA SWIM/ASDI | stream | active |
| `alerts` | NWS CAP | batch | active |
| `lsr` | IEM/NWS | batch | active |
| `airnow` | AirNow | batch | active |
| `ascat` | KNMI | batch | active |
| `recon` | NOAA aircraft reconnaissance | batch | active |
| `synoptic` | Synoptic | batch | experimental |
| `cyclones` | ATCF | batch | active |
| `goes` | NOAA GOES ABI / LDM | batch | active |
| `mrms` | NOAA MRMS / LDM | batch / watch | active |
| `zarr-sync` | configured remote Zarr server | batch | active |
| `grib` | local forecast GRIB | batch | active |
