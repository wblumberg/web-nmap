# SPC REFS ingestion and probabilistic guidance

SPC REFS appears under **Ensemble Models → SPC REFS (native ensemble mean)**.
Restart the backend after installing this code and reload the frontend.
The existing 500-mb display is available as each display hour is published.
Other products become available as their individual native fields and hours
are downloaded, without waiting for the complete archive.

## GREFS and REFSCT probabilistic guidance

The normal `spc-refs` job also ingests these SPC-published companion stores:

| Store family | Products | Native forecast hours |
| --- | --- | --- |
| `grefs-4hr` | 4-h hail, tornado and wind probabilities | F4–F60, hourly |
| `grefs-24hr` | 24-h hail, tornado and wind probabilities | Valid at 12 UTC on the following two days |
| `refsct-1hr` | 1-h thunder probability | F1–F60, hourly |
| `refsct-4hr` | 4-h thunder probability | F4–F60, hourly |

The inspected [GREFS 4-h metadata](https://www.spc.noaa.gov/exper/refs/data/2026/12/03/grefs-4hr_20261203_0600.zarr/.zmetadata),
[GREFS 24-h metadata](https://www.spc.noaa.gov/exper/refs/data/2026/12/03/grefs-24hr_20261203_0600.zarr/.zmetadata),
[REFSCT 1-h metadata](https://www.spc.noaa.gov/exper/refs/data/2026/12/03/refsct-1hr_20261203_0600.zarr/.zmetadata) and
[REFSCT 4-h metadata](https://www.spc.noaa.gov/exper/refs/data/2026/12/03/refsct-4hr_20261203_0600.zarr/.zmetadata)
declare **percent**, Float32, and a 185 × 129 Lambert grid with 40.635-km
spacing. These products retain that grid and the native compressed chunks.
They are not multiplied by 100 or resampled to the 3-km ensemble grid.
Zeros and NaNs remain distinct. Units, grid dimensions, complete periods and
initialization/step/valid-time consistency are validated; invalid probability
values and corrupt chunks cannot enter a published view.

Initialization comes from scalar `time`, with `step` and `valid_time` checked
against it. A 06Z run's 24-h fields are F30/F54; an 18Z run's are F18/F42.
No hourly interpolation or invented period-start coordinate is added. The
window length is retained as `forecast_window_hours`, and provider field names
and family identity are preserved as metadata. Event thresholds not declared
by the provider metadata are not inferred.

In the app these eight products appear under **SPC REFS → Storm Attributes →
Probabilistic Guidance**. The field-specific grid query and cache keep them
separate from the native ensemble geometry while retaining source ID `SPC_REFS`.
Requests combining incompatible grids have no common forecast-hour inventory.

Storage is part of the configured SPC REFS collection:

```text
ROOT/guidance/FAMILY/native_spc_refs/YYYYMMDDHH.zarr
ROOT/guidance/FAMILY/native_views/valid_time/spc_refs/YYYYMMDDHH.zarr
ROOT/.spc-refs-guidance/YYYYMMDDHH.json
```

The archive retains every advertised array and coordinate; display views use
hard links and unique escaped names such as `refs_grefs_2d_4hr_5f_hail_5f_prob`.
Existing native REFS publications remain immutable. Missing/empty chunks stay
in private resumable staging. Each companion must finish before its view is
exposed, and other families can finish independently. A changed published
snapshot is reported for review rather than overwritten.

Scheduled runs check companions independently of the main archive's six-hour
completed-cycle deadline, including already completed REFS cycles within the
existing 48-hour catch-up window. Each family retries pending data every 15
minutes before cycle age 4 h 30 min, then hourly; completed families are
rechecked after six hours. They use the existing HTTP pacing, retries and
403/429/gateway cooldowns. No additional cron job is required.

For a specific cycle, download only the smaller companions without fetching
the ensemble archive again:

```sh
./webnmap ingest run spc-refs -- --cycle 2026120306 --guidance-only --dry-run
./webnmap ingest run spc-refs -- --cycle 2026120306 --guidance-only
```

`--root /dedicated/path` overrides the configured collection. For isolated
local validation, use `--guidance-input-root /path/to/provider-stores`; the
directory contains the four original `FAMILY_YYYYMMDD_HH00.zarr` directories.
`--input` alone continues to import only that native REFS store. With a local
companion directory, the cycle follows the native store's scalar initialization,
not its filename. Companion-only runs with unavailable products return temporary
exit code 75; malformed data return nonzero with per-family diagnostics.
An active global SPC HTTP cooldown also returns 75 immediately, so a
companion-only job does not reserve an ingest slot while sleeping through it.

Rollout: use the existing ingest runtime/root and reload the backend/frontend
after installing this code; no database migration is needed. The companion
paths are additions to the collection. To stop companion ingestion during
rollback, add `--no-guidance` to the existing job; the ensemble path continues.
Restoring the prior API/frontend excludes the companion directories without
deleting their data. Live ingest/restarts require confirming the operational
target under repository `AGENTS.md`; test runs use isolated temporary roots.

Validation commands:

```sh
/opt/miniforge3/envs/webnmap/bin/python -m pytest -q backend/ingest_pipelines/tests/test_spc_refs_guidance.py backend/ingest_pipelines/tests/test_spc_refs_schedule.py backend/ingest_pipelines/tests/test_spc_http.py backend/ingest_pipelines/tests/test_cli.py
env PATH=/opt/miniforge3/envs/webnmap/bin:$PATH npm test -- --run src/__tests__/spcRefsGuidance.test.js src/__tests__/spcRefsProducts.test.js src/__tests__/spcRefs.test.js src/__tests__/spcRefsDelivery.test.js src/__tests__/catalogInventoryCache.test.js
env PATH=/opt/miniforge3/envs/webnmap/bin:$PATH npm run build
```

Run frontend commands from `frontend/`. Tests use synthetic grids and isolated
state, verifying exact chunks/units, missing data, cycle/period routing, grid
separation, retries, immutability, catalog geometry and forecast-byte delivery.

## Native REFS ensemble data

For new cycles, the ingestion job also archives every array in SPC's native
Zarr store, including member fields, probabilities, paintballs, precipitation
types, and all their time and spatial coordinates. The existing display publication
selects `z500_mean`, `t500_mean`, `u500_mean`, and `v500_mean`, plus their time
coordinates. It preserves the native 1799 × 1059 grid,
float32 heights, float16 temperatures/winds, and Blosc Zstd compressed field
chunks byte for byte. It does not apply WebNMAP's packed-v1 storage policy or
additional smoothing. Wind speed is calculated from SPC's mean u/v components;
SPC does not supply a 500-mb RH field.

## Ingest

From the repository root, download the most recent published run:

```bash
./webnmap ingest run spc-refs -- --cycle latest
```

Show pipeline-specific options (the separator forwards `--help` to the ingest):

```bash
./webnmap ingest run spc-refs -- --help
```

Or select a cycle explicitly:

```bash
./webnmap ingest run spc-refs -- --cycle 2026111706
```

Import a complete native download without fetching it again (only when the
cycle does not already have a legacy display publication):

```bash
./webnmap ingest run spc-refs -- --input /home/gblumberg/refs-spc_20261103_1800.zarr
```

That particular directory actually contains **2026-11-17 06Z, F1–F60**.
The pipeline derives the cycle from the scalar initialization time and checks
the step/valid-time coordinates, rather than trusting the folder name.

The default is to publish available hours incrementally and show local ingest
progress. For recurring **full-fidelity** ingestion, use the readiness scheduler:

```bash
./webnmap ingest run spc-refs -- --cycle latest --scheduled --incremental --workers 2 --request-interval 0.25
```

With `WN=/home/gblumberg/dev/web-nmap`, the existing `LOG` cron variable, and
`CRON_TZ=UTC`, the proposed cron entry is:

```cron
*/15 * * * * "$WN/webnmap" ingest run spc-refs -- --cycle latest --scheduled --incremental --workers 2 --request-interval 0.25 >>"$LOG/spc-refs.log" 2>&1
```

This command performs both downloading and display/native publication. It
resumes incomplete recent cycles and uses the shared CLI pipeline lock and
resource pool. The older `~/pull_spc_refs_zarr.py` has a hard-coded cycle and
is not the scheduled entry point. A complete crontab, including METAR/BUOY
archive polling, is provided in `deploy/cron/webnmap.crontab`.

## Scheduled readiness and completion

`--scheduled` wraps the existing ingest rather than replacing its download,
chunk cache, or publication logic. It preserves **all native arrays, forecast
hours, and members**, including arrays the display UI does not currently use.
It also explicitly requests a full archive when older display-only hours exist.
It is valid only with `--cycle latest`, without `--url` or `--input`.

The timing below uses observed SPC publication latency supplied during the
ingest review, not a provider availability guarantee:

| Cycle age | Scheduler behavior |
| --- | --- |
| Less than 3 h 40 min | No requests for that cycle; the initialization files are insufficient. |
| 3 h 40 min to 4 h 30 min | At most one `.zmetadata` HEAD probe every 15 minutes. |
| At least 4 h 30 min, still pending | At most one probe per hour, within a 48-hour catch-up window. |
| Completed | Conditional HEAD revalidation no more than once every six hours, within that same window. |

The cron process wakes every 15 minutes, but each cycle has its own persisted
`next_check` deadline. A 00Z cycle is first eligible at 03:40 UTC; this cron
first probes it at 03:45. A typical finalized run starts ingestion around
04:00–04:15, after the quiet-period check. A newer cycle's absence does not
prevent retrying older, already observed incomplete cycles.

The scheduler HEADs only `.zmetadata`, comparing ETag or Last-Modified and
Content-Length and using If-None-Match/If-Modified-Since on completed cycles.
It waits for Last-Modified to be at least ten minutes old. If Last-Modified
is missing, invalid, or in the future, it requires identical SHA-256 metadata
bytes across two invocations at least ten minutes apart. Unsupported HEAD
(405/501) falls back to a small metadata GET using that same hash gate.
A mere successful HEAD is never treated as completion. The hourly F1–F60 and
all expected windowed time-axis lengths must also be advertised. Initialization
time, forecast-step values, and grid validation still occur in the core ingest.
Root attributes are already included in consolidated metadata; the scheduler
does not separately poll `.zattrs`, `.zgroup`, or `time/.zarray`.

For a ready snapshot, the validated consolidated metadata is passed directly
to the downloader, avoiding another startup metadata GET. The existing archive
code still GETs metadata again before publishing to catch changes during the
transfer. Native compressed chunks are downloaded once per snapshot and reused
through the shared cache/hard links. No xarray/Dask subsetting or remote
rechunking is needed when the entire native dataset is required. Selecting
variables or members would not meet this full-fidelity requirement.

State and an additional nonblocking scheduler lock live under
`ROOT/.spc-refs-schedule/`, or `--schedule-state-dir PATH`. Each cycle has a
`YYYYMMDD_HH00.json` record. Completion requires the full native archive's
matching metadata hash, `missing_chunks: 0`, and `views_complete: true`.
A successful call that leaves partial chunks or unfinished views stays pending.
An interrupted transfer resumes existing chunks on a later invocation.
At most one bulk ingest runs per invocation; concurrent invocations exit without
another transfer. Existing full archives can be adopted without downloading
their chunks when scheduler state is first introduced or needs reconstruction.

The first scheduled invocation considers the newest eligible cycle plus known
partial/local or scheduler-tracked cycles. It does **not** automatically
download eight older 42-GB stores. To recover an older untracked run, use the
existing explicit `--cycle YYYYMMDDHH --archive-all` command. `--archive-all`
also fills the full native archive for older display-only cycles; scheduled
mode always enables this internally. After 48 hours, automatic
retries/revalidation stop; inspect persistent pending records and recover
manually if the provider still retains the run.

A later changed metadata hash for an already published native archive is
recorded as `revision_pending` and returns exit code 2 when detected. Existing
immutable publications are retained. Reingest the revision into a **separate
root**, for example:

```bash
./webnmap ingest run spc-refs -- --cycle YYYYMMDDHH --archive-all --root /path/to/reviewed-revision-root --workers 2 --request-interval 0.25
```

Inspect the new archive before deciding how to expose that revision in the
application. Merely touched HTTP headers with unchanged metadata do not trigger
another chunk download. With no HTTP validators, completed cycles are checked
by fetching and hashing only metadata. As with any conditional HTTP client,
unchanged but incorrect server validators cannot reveal an unannounced change
to chunk bytes; this is not a provider checksum audit.

The scheduler honors the existing persisted 403/429/transient cooldowns by
exiting immediately until their deadline. HEAD and GET use the same request
gate, connection reuse, retries, and User-Agent. Timeouts are 10 seconds for
connection establishment and 60 seconds of read inactivity, not a 60-second
deadline for the whole 42-GB job. Two workers and 0.25-second spacing between
request starts are conservative starting settings, not a published NOAA rate
limit. Use `WEBNMAP_SPC_USER_AGENT` to include a real operator contact.
The existing minimum-minute backoff and Retry-After handling follow
[NWS appropriate-use guidance](https://www.weather.gov/abusive-user-block).

To review scheduling without requests or writes:

```bash
./webnmap ingest run spc-refs -- --scheduled --dry-run
```

The example cron file has been updated; installing/replacing a live crontab is
a separate operational step. At the supplied estimate of 42 GB per cycle,
four complete runs require approximately 168 GB/day of upstream transfer;
timing and deduplication avoid waste but cannot remove that required payload.

Each hour is exposed only after all four native chunks have been downloaded and
published together. Missing chunks leave that hour unavailable until a later
run; other download errors are reported. Published chunks are immutable and
remain unchanged when SPC extends a run. The job checks the origin, grid,
forecast inventory and field schemas before reusing earlier published hours.
Native scalar fields are also published incrementally and independently: a
missing field chunk does not block another field at the same forecast hour.
All publication passes share a compressed-chunk cache scoped to the exact
origin and consolidated-metadata snapshot. The 500-mb pass, native fragments,
and native archive reuse those bytes, with hard links where possible. They no
longer download the same field chunk separately for each representation.
Incremental passes also share one worker pool so HTTP sessions survive the
transition from display hours to native fields and archival.

On restart, the job can seed an absent cache from already published hours and
native fragments after validating their origin, cycle/lead and array schemas.
Partial cache contents survive a failed run. The current private cache is
removed after the archive is published; published chunks remain accessible
through their hard links. Logs report downloaded chunks, cache hits and local
reuse, and each native hour reports chunk progress during its download.

The catalog lists an hour for a product only when all its required fields are
available. Rerunning the job retries missing chunks without rewriting already
published fragments. Refresh the browser to discover newly available products.
An empty native chunk is not published as data: the ingest logs its name,
continues publishing other fields and forecast hours, then exits unsuccessfully
so the incomplete download is visible. Rerun to retry it.
On repeated provider errors, the job stops requesting additional data, reports
the failed chunks and exits unsuccessfully. Previously published hours and
fields remain available. Honor the cooldown described below before resuming.
For a remote in-progress cycle the bar expects the complete 60-hour REFS
horizon, rather than only the hours currently advertised. The `latest` incremental job also
retries locally started incomplete cycles within its eight-cycle discovery
window. The bar counts locally published **500-mb display hours** against the native
step list, not provider-side progress or native archive completeness. Existing
full-cycle stores remain supported.

`--complete` retains the previous all-at-once behavior for the display fields.
`--dry-run` reads metadata and reports the display and native arrays/chunk counts without
writing stores. `--url` accepts a specific HTTP Zarr store. `--workers` defaults
to 4 and accepts 1–32 (the shared CLI also enforces its machine worker budget). `latest` probes the eight most recent six-hour cycles;
with `--complete`, an incomplete selected store fails instead of silently
presenting missing 500-mb frames as fill values. Missing chunks in the separate
native archive leave that archive partial and are logged for retry. Explicit `--cycle` must match the initialization in the
downloaded data.

Direct invocation with `python -m backend.ingest_pipelines.forecasts.spc_refs`
accepts the same native options.

### HTTP throughput and recovery

The default is **four workers** with **no fixed delay between healthy requests**.
This replaces the former two-second spacing, which alone made 9,000 requests
take about five hours. Concurrency bounds the number of simultaneous transfers;
errors trigger shared backoff and adaptive spacing. A transient error adds a
minimum 0.25-second spacing after the cooldown; repeated errors double that
spacing up to two seconds, and each 32 healthy responses halves it back toward
the configured minimum. Redirects and retries pass through the same gate;
there are no hidden adapter-level retries. Empty successful response bodies
are treated as failed transfers rather than valid cached chunks.

Four workers are a starting client setting, not a published SPC rate limit or
a guarantee against blocking. NWS does not specify a universal healthy-download
rate in its appropriate-use guidance. Avoid running multiple SPC ingests concurrently or
putting the command in a rapid restart loop; other clients sharing the public
IP address also contribute traffic.

Transient 500/502/503/504 responses and connection/read failures receive at most
two additional attempts by default, separated by at least 60 and 120 seconds.
Each failure pauses *all* workers, and a longer `Retry-After` is honored.
NWS's [appropriate-use guidance](https://www.weather.gov/abusive-user-block)
asks users to space retries by at least a minute when a service is unavailable.
A 404 is not retried; repeat requests for the same missing URL are suppressed
for at least five minutes within the process. Incomplete metadata retries also
pause requests for a minute.

A 429 stops new requests immediately and saves a cooldown of at least 15 minutes.
A 403 stops without retrying and saves at least an hour of cooldown. Exhausted
transient retries also stop new requests and save at least 15 minutes. Longer
server-requested waits take precedence. Other non-retryable request failures
also stop queued requests. The deadline is stored in
`.spc-http-cooldown.json` under the ingest output root: restarting the command
with that root honors the remaining wait rather than bypassing it. Do not delete
this file to speed up a rerun. Dry runs honor existing cooldowns without writing
new state.

For the failed 2026-11-25 12Z run, resume the same output root with:

```sh
./webnmap ingest run spc-refs -- --cycle 2026112512
```

Already published hours are validated and retained; only unfinished work needs
publication. A 502 does not prove an access block: it reports a gateway/upstream
failure, and the log alone does not establish the provider's underlying cause.

`--request-interval SECONDS` sets a nonnegative minimum spacing, including zero;
it never disables cooldowns or adaptive pacing. `--http-retries 0` disables
additional attempts. The maximum selectable retry count is four; the default
is two. `WEBNMAP_SPC_USER_AGENT` can supply an application identifier with your
contact details instead of the default `WebNMAP-SPC-REFS/0.1`. Published-data
checks still avoid refetching completed display hours and native fragments.
Use `./webnmap ingest run spc-refs -- --cycle YYYYMMDDHH` for shared machine
admission and the per-pipeline lock. Keep the same output/state roots on reruns;
completed chunks and publications are reused. Schedule around the provider's
six-hour update windows rather than continuously relaunching the same cycle.
The command needs restarting to pick up a changed HTTP policy. A separately
downloaded, complete native store can be imported with `--input /path/to/store`
without downloading its gridded data again; repair missing/empty files first.

The ingest and API share `WEBNMAP_SPC_REFS_ROOT`, defaulting to
`${WEBNMAP_DATA_ROOT:-/data/store}/grid/spc/refs`. Published stores live at
`spc_refs/YYYYMMDDHH.zarr` beneath that root. `--root` / `--output-root` overrides
the ingest destination; configure the API with the matching environment variable.
Hidden staging directories support resuming failed downloads. Publication is
atomic and existing cycles are immutable. An identical repeat checks the time
coordinates and keeps the publication without fetching the gridded chunks again.
With `--complete`, a missing display-field chunk causes a nonzero exit and no
partial display cycle enters the catalog. By default, individual complete
display hours enter atomically. Other download errors are reported.

New native archives live separately at `native_spc_refs/YYYYMMDDHH.zarr`
under the same root. Their metadata and compressed chunks retain SPC's native
names, dimensions and encodings. An archive is published only after every
advertised chunk is present; missing or empty chunks remain in a hidden partial
directory and are retried on subsequent runs. The job reports archive progress
and missing chunks in its logs. `latest` retries unfinished archives in its
eight-cycle discovery window. Existing display-only cycles are not backfilled.
An in-progress legacy remote cycle is an exception: it is upgraded as it
finishes, without replacing existing display hours.
One supplied 60-hour native run contains 181 arrays and 9,059 chunks and
occupies about 3 GB, in addition to the display publication; future runs may
differ.

For remote runs, native archival waits until the 60-hour hourly axis and all
expected windowed time coordinates are advertised. It also checks that
consolidated metadata has not changed during the download before publication.
If metadata changes, the partial archive is preserved and a later scheduled run
starts a new snapshot; it never silently mixes different metadata revisions.
SPC can briefly serve truncated consolidated metadata while updating a run;
the job retries with cache bypass and reports an explicit error if it remains
invalid.

After the archive is complete, the job creates immutable views in
`native_views/<time-axis>/spc_refs/YYYYMMDDHH.zarr`. The views hard-link native
compressed chunks rather than copying or recompressing them, so they must live
on the same filesystem as the archive. They retain the different hourly,
3-hourly, 4-hour-overlap, 6-hourly, 12-hourly, 24-hour-overlap and
48-hour-overlap coordinates. Product-specific forecast hours are taken from the
appropriate coordinate rather than interpolated. The source catalog is refreshed
when a view is published. If view publication is interrupted, rerunning the
same ingest recreates the missing views.

Before the archive is complete, immutable native field/hour fragments live in
`native_fragments/spc_refs`. They retain their downloaded compressed chunks;
the complete archive is a separate copy. A long first run may therefore use
additional disk space and download the same chunks again when building the
complete archive.

The individually editable definitions in
[`spcRefs.js`](../frontend/src/domain/dataProducts/spcRefs.js) include
probabilities, 1-hour and 4-hour maxima, neighborhood probabilities, member
paintballs, dominant precipitation type with QPF, freezing rain and FRAM ice,
snowfall, Fosberg fire weather, and joint wind/RH probabilities. Native
probabilities are fractions and are multiplied by 100 for display. Paintball
colors follow SPC's ten-member ordering; if that ordering changes, paintballs
are withheld and a warning is logged rather than displaying incorrect member
labels. The selector only offers products whose fields are in the local
inventory. Additional native fields remain in the archive even when no
WebNMAP product is defined. The `cref_max` field uses an unsupported native
Clamp filter and remains archived but is not exposed through these views.

The local progress bar measures the original four-field display publication,
not native field or archive completion; native-only products do not show that
misleading bar.

SPC's original Quantize filter metadata stays in the store. Its decode is an
identity when the input/output dtype match. The virtual forecast endpoint omits
only that verified no-op from the browser metadata because Zarrita does not
implement Quantize; the field chunk bytes remain unchanged.

## Timing trial

The SPC product calls the same `make500mbLayers` function as the RRFS product:
60-m height contours, 5°C temperature contours, labels, and native-grid barbs
with thinning 256. SPC winds already have knot units. The only shading change
is wind magnitude in place of RRFS RH. Both sources default to bounded
lookahead of two frames; SPC's optional independent override is
`webnmap.spcRefsPrepareAhead` (1–4 or `off`). The RRFS smoothing experiment
never runs on this SPC product.

For a controlled comparison, use the same map area/zoom, all available frames,
and the same contour implementation. Export Map Diagnostics after the entire
loop is ready. Record warm versus cold browser caches. To compare RRFS without
its separate smoothing experiment, set `webnmap.rrfs500ContourFwhmKm` to `0`.
The SPC viewer uses different contour defaults (30-m heights, optional 2°C
temperatures, temperature hidden initially), so its initial-load timing is not
an exact match to this RRFS-style recipe. No 2–3 second target is assumed.

The supplied 60-frame run has 240 compressed gridded chunks, totaling
192,429,099 bytes (183.5 MiB). Its smaller byte count and smoother mean fields
are useful comparisons to RRFS, but the datasets have different field counts
and frame counts. Diagnostics can distinguish delivery, decode, contour, and
GPU preparation costs.
