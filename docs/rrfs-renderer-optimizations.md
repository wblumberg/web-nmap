# RRFS renderer benchmark

The next delivery experiment is implemented separately:
[RRFS frame bundles and A/B instructions](rrfs-frame-bundles.md). Keep renderer
settings equal while comparing bundle versus individual delivery.

These changes keep the native grid, contour levels, labels and wind values.
They use the installed autumnplot-gl 4.1.1; no dependency upgrade is required.

## Enabled behavior

- The shared 500-mb recipe reuses barb atlas, geometry, rotation and shader
  resources across compatible frames. Cache keys include WebGL context, grid,
  thinning, maximum zoom, wind orientation, expressions, atlas style and colormap.
  Wind-value textures stay frame-specific. Static resources are deleted when
  their last frame owner releases them.
- Two dedicated line-geometry workers use the unchanged upstream algorithm.
  Their owned output buffers are transferred to the main thread. Lines no longer
  queue on the upstream worker used to construct barb/domain geometry. The two
  packed contour workers remain unchanged. The native source and checksum are in
  `frontend/external/autumnplot-gl-extensions/line-geometry-provenance.json`.
- Contour and label readiness now await actual collection construction. Removed
  frames dispose their owned line, text, fill and barb resources. Shared domain
  buffers remain cached by their upstream grid owner.
- Gridded model products use a GPU cache with a 768 MiB estimated byte budget
  per source segment. As of December 4, there is no additional eight-frame cap:
  frames that fit stay ready for playback, including extensions of a six-frame
  loop and separate reflectivity/MSLP product slots. During playback, eviction
  keeps frames needed soon in the loop direction rather than evicting them by
  recency. Paused/loading caches retain their LRU policy. In-flight preparations
  and protected active/restoring frames can temporarily exceed the steady-state limits.
  The full timeline remains available. As of December 3, decoded input fields
  use a 96 MiB local CPU cache per source segment. Restoring an hour whose
  inputs were evicted fetches them again.
  Packed contour results remain reusable with those immutable fields; line and
  label collections are rebuilt on restoration. This bounds GPU residency,
  with a separate limit for decoded CPU storage. CPU storage is
  included in diagnostics, deduplicated against resident layers. Clearing the
  map releases the local cache.

The shared barb path applies to the common native 500-mb recipe, including SPC
REFS/HRRR. The dedicated line pool applies to line collections. The new automatic
local/GPU cache was initially scoped to the RRFS 500-mb product; December 3
extends bounded storage to other gridded model products, including per-file
and component loaders. Memory limits remain active when renderer experiments
are disabled. Existing configured rings for analysis sources retain their
data loaders and limits.

## Incremental 15-minute playback regression

Build the real-data browser probe from `frontend/` with:

```sh
node node_modules/webpack/bin/webpack.js --config scripts/rrfs-incremental-playback.webpack.cjs
python scripts/check-rrfs-incremental-playback.py
python scripts/check-rrfs-incremental-playback.py --frames 72
```

The API must be running on localhost:8000. An isolated Firefox profile loads
reflectivity and MSLP from an available 15-minute RRFS cycle, retaining six
frames in one segment and adding the rest in another, then steps two forward
passes. It checks real product readiness, WebGL drawing of representative
frames, and estimated GPU storage against each ring's byte budget. `--draw-all`
includes every draw in the measurement. The default samples drawing separately
to keep drawing throughput from obscuring frame-cache costs. `--control`
restores the old eight-frame limit. JSON reports are written under `/tmp`.

The December 4 comparison is recorded in
`docs/benchmarks/rrfs-incremental-playback-20261204.json`. Preparation time and
restore counts describe cache work; they are not end-to-end interactive map FPS.

## Browser timing run

### Measured A/B result — November 18, evening EST

The baseline export is `web-nmap-diagnostics-2026-11-19T01-09-35-516Z.json`;
the optimized export is `web-nmap-diagnostics-2026-11-19T01-12-07-659Z.json`.
Both load RRFS 2026111812 F0–F84, with smoothing off, two-frame preparation,
two packed contour workers, visibility reported as visible and no recorded
visibility transitions. Both process 425 successful chunks totaling 302,820,701
bytes and generate 5,213,567 contour vertices. Neither trace is truncated.

| Measurement | Baseline | Optimized |
| --- | ---: | ---: |
| Full loop readiness | 65.40 s | 66.72 s |
| First-frame readiness from load start | 3.80 s | 5.16 s |
| Remaining load after first-frame readiness | 61.60 s | 61.56 s |
| Median staged frame setup | 214.6 ms | 194.9 ms |
| Median barb setup | 78.0 ms | 3.2 ms |
| Median line-collection readiness | 21.1 ms | 11.6 ms |
| Median contour kernel | 150.5 ms | 151.5 ms |
| GPU estimate at export | 1,313.4 MiB | 82.6 MiB |
| Resident forecast times | 85 | 8 |
| CPU typed arrays, including local inputs | 1,602.4 MiB | 1,548.3 MiB |

The renderer/resource changes work, but do not produce an end-to-end speedup
in this pair: the optimized load takes 1.32 s (2.0%) longer. Almost all that
difference is startup; the remaining 84 frames take essentially the same time.
First-contour round trips grow from roughly 0.72 s to 1.86 s while subsequent
calls are much shorter, but this capture does not isolate why startup differed.

The GPU estimate falls 93.7%; CPU storage remains large because all 85 decoded
input frames are intentionally retained locally. One static barb set is built
and reused 84 times. The optimized line pool has a median queue time of zero,
3.5 ms computation and 1.0 ms main-thread upload/setup. Three post-load local
restores finish in 75–94 ms. No extra Zarr frame downloads or contour kernel
calls occur for those restores, and no errors are recorded. This verifies the
recorded restores, not an entire playback cycle's sustained frame rate.

The limiting elapsed path in this pair is frame delivery: median browser chunk
requests take 1.04/1.06 s, decoded frame fetches 1.34/1.43 s, and post-body
field processing about 13 ms. Matched backend chunk samples take roughly
1.4/1.3 ms. With two fetch slots, the sum of measured frame-fetch durations
alone requires at least about 61.3/64.0 s of elapsed occupancy. Fetch intervals
cover about 64.0/65.2 s of the full load; staged preparation covers about
17.8/17.3 s and overlaps fetching. These intervals cannot be added. There are
no matching backend request IDs between the same chunk paths in the two runs;
the second run did not simply reuse the first run's response IDs.

Keep the GPU/resource improvements, but prioritize the request delivery path
for further remote-load acceleration. One concrete next target is a frame
response containing the five unchanged compressed chunks: 425 chunk requests
become 85 frame requests without changing the storage encoding or making the
server decompress/recompress fields. This can reduce round-trip/connection
queueing costs; it does not reduce the 288.8 MiB payload or establish the raw
link bandwidth. More contour/line workers do not address the current fetch
occupancy, and the line pool already has negligible queueing.

The reproducible summary with input hashes and load-only metrics is
[`rrfs-renderer-ab-20261118.json`](benchmarks/rrfs-renderer-ab-20261118.json).

### Repeating the comparison

Use the same browser computer, connection, cycle, map area/zoom and forecast
hours for both runs. Keep WebNMAP in the visible active tab during loading.
Select RRFS **500-mb Heights / Temperature / Winds / RH**, cycle **2026111812**,
F0–F84 if that run is still retained. Otherwise use one available cycle for both.

For a baseline with sharing, the line pool and the new automatic GPU cache off,
run in the browser console and reload:

```js
localStorage.setItem('webnmap.rrfs500ContourFwhmKm', '0');
localStorage.setItem('webnmap.rrfsPrepareAhead', '2');
localStorage.setItem('webnmap.rendererOptimizations', 'off');
location.reload();
```

Load the whole loop and export Map Diagnostics after readiness. Then enable
the optimized path and reload:

```js
localStorage.removeItem('webnmap.rendererOptimizations');
location.reload();
```

Load the same loop and export again. Record whether a browser cache was warm;
the source still reports request bytes consumed, which are not automatically
proof of bytes crossing the forwarded connection. Both paths await actual
renderer readiness; the baseline is a control in the updated code, not an exact
reproduction of the old fire-and-forget renderer lifecycle.

For an initial optimized check alone, reload with the default settings, load
the full loop, and export. Afterwards try first/middle/last frames or playback
to exercise local restoration. Exports preserve the initial load trace even
when later playback emits enough events to exceed the recent-history limit.

`webnmap.lineGeometryWorkers` optionally accepts 1–4 (default 2); changing it
requires a reload. This does not change the contour-worker count.

## Reading the export

- `renderer-optimization-config` records settings, product/source, tab visibility
  and hardware concurrency. `page-visibility` records tab state changes.
- `renderer-first-frame-ready` records initial renderer-resource readiness after
  the decoded first frame arrives; it awaits both lines and labels.
- `line-geometry-worker` separates queue, input posting/delivery, computation,
  result delivery, output size and total elapsed time. `line-geometry-upload`
  measures main-thread collection construction/upload elapsed time, not GPU
  execution time.
- `barb-resource-cache` reports initial builds, reuse, setup time and lease
  releases. A single-source 85-frame load should generally build one compatible
  static barb set and reuse it for subsequent frames.
- `gpu-frame-cache-config`, `gpu-frame-evicted`, and `gpu-frame-restored` report
  limits, residency and restoration time. Restorations from this new cache
  report `local: true` and should not add Zarr frame downloads.
- `currentSnapshot.localFrameCache` reports retained local input frames and the
  additional CPU arrays not already counted by resident layers.
  `cpuTypedArrayBytes` includes both. Shader/driver and ordinary JS-object
  overhead remain outside the estimates.
- Events have `phase: load` or `phase: interaction`. `latestLoad` identifies the
  pinned load trace and whether it was truncated. New-path `map-load-complete`
  includes awaited line/label readiness; later playback collection events do
  not extend initial load time. Stage timings overlap and cannot be summed.

No full-loop timing improvement is claimed before the user's browser exports.
Automated checks cover output equivalence, ownership, cancellation, worker
bounds, actual collection readiness, local restoration and memory accounting.

Validation: 58 focused renderer tests pass. The production build succeeds with
the existing asset-size warnings. The broader frontend run also reports six
unrelated failures: three legacy tests import missing former root-level modules,
the satellite colormap test has no Node `Worker` stub, the forecast suite test
expects a different spatial rule, and the MRMS test references an absent product.
These tests and their source configurations were not changed by this work.

## MSLP visibility at a 10-ms playback dwell

The plain deterministic MSLP recipe now removes redundant contour display
vertices with a maximum quarter-CSS-pixel Mercator error at the map's maximum
zoom. It retains original label geometry and sampling, endpoints, separate
paths and closed pressure centers. The native 4-hPa contour levels are unchanged.

The grey MSLP overlay with H/L centers (`pressure_centers_grey_forecast`) uses
bicubic GPU contours instead. Its pressure texture can use R8 when all finite
samples fit **exactly** in 255 half-hPa codes, with the remaining code reserved
for missing values. A per-frame offset and scale reconstruct the original
samples before the existing bicubic interpolation. Wider ranges or finer input
precision retain their original texture. The CPU field, high/low analysis,
label positions and samplers are unchanged. This halves eligible pressure
texture storage without changing the cache budget or ingest encoding.

Build and run the actual MapLibre visibility comparison from `frontend/`:

```sh
node node_modules/webpack/bin/webpack.js --config scripts/rrfs-render-stress.webpack.cjs
python scripts/check-rrfs-incremental-playback.py --render-stress --pressure-centers --frames 85 --cycle 2026120412
```

Use `--unpacked` for the original pressure texture control, or `--all-resident`
to separate drawing cost from frame restoration. The default uses the app's
192-MiB GPU and 96-MiB decoded-input caches. The test measures distinct MapLibre
paints while the production playback helper requests frames at a 10-ms dwell.
Its first/last visibility phases hide MSLP, matching a title click. Component
visibility phases still prepare the whole pressure product. The runner uses
the app's MapLibre CDN asset unless `--maplibre-script /path/to/maplibre-gl.js`
provides a local copy. Basemap tiles are excluded.

The GPU parity check renders pressure gradients, missing-data boundaries and
flat plateaus both ways, requiring identical RGBA pixels:

```sh
node node_modules/webpack/bin/webpack.js --config scripts/pressure-texture-smoke.webpack.cjs
python scripts/check-rrfs-incremental-playback.py --packing-check
```

The H/L worker now converts Float16 backing storage directly into its independent
Float32 input instead of iterating through the Float16 Proxy. Exhaustive tests
cover all half-precision bit patterns. This preserves extrema results while
removing a main-thread conversion cost during initial preparation and reloads.

The December 4 exports identified `pressure_centers_grey_forecast` on RRFS
2026120412 with 85 hourly frames. Its measured restoration averaged 464 ms in
the later export. With the same product/run in the isolated 10-ms MapLibre
comparison, visible MSLP improved from 5.5 to 51.5 distinct paints/second;
reflectivity alone measured 51.5 in the final run. All 85 pressure frames fit in
approximately 177 MiB with zero pressure restorations. Three GPU pixel-parity
cases produced zero changed channels. See
`docs/benchmarks/rrfs-mslp-10ms-playback-20261204.json` for the captures,
conditions and results. These are local measurements without basemap tiles.
