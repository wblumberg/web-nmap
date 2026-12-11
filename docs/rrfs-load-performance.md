# RRFS loop loading: bottleneck and implemented fix

The current delivery experiment combines each RRFS 500-mb frame's five existing
compressed chunks into one response. See [frame bundles](rrfs-frame-bundles.md)
for implementation, diagnostics and the browser A/B procedure. It is enabled
by default for that product; no re-ingest is required.

The first remote bundle export (02:39 UTC November 19) used all 85 bundles
successfully but took 75.36 s versus the earlier individual-path 66.72 s.
The payload remains 288.8 MiB and fetch intervals cover 74.05 s of the load.
See the [measured result](rrfs-frame-bundles.md#first-remote-result--november-18-evening-est)
for limitations and why delivery-route isolation is the next target.

A direct-origin option now bypasses the frontend proxy for RRFS 500-mb data.
See [setup and route verification](rrfs-frame-bundles.md#bypass-the-frontend-proxy).
Keep bundles enabled in both runs to compare only proxy versus direct delivery.

The direct API export at 02:58 UTC confirms bypass and takes **65.53 s**, nearly
the earlier individual-chunk 66.72 s. Fetch/decode intervals occupy 64.32 s;
the proxy change has not established a major improvement. A new payload check
finds 189.5 MiB in U/V winds, although the current barb renderer retains only
one native point in 16 across its supported zoom range. Delivering those exact
barb samples could cut the five-field display payload to 117.2 MiB, provided
accurate full-native wind interrogation is supported separately. This is
measured sizing, not an implemented or timed browser optimization. See the
[direct result and wind payload analysis](rrfs-frame-bundles.md#direct-api-result--november-18-evening-est).

## Current decision — 18 November 2026

**Shared barb resources, dedicated line-geometry workers and a bounded RRFS
500-mb GPU cache are now enabled.** The packed contour handoff fix remains in
place. The latest accounted capture identified additional geometry/setup and
residency costs; see [implementation and controlled browser timing instructions](rrfs-renderer-optimizations.md).
The user's controlled A/B captures now show 65.40 s baseline versus 66.72 s
optimized: no total-load speedup in that pair. They verify a 93.7% reduction
in estimated GPU residency and much faster barb setup. Frame delivery dominates
the current elapsed load path; the linked guide records the measurements and
next delivery target. The earlier investigations below remain historical context.

In the earlier instrumented 85-frame run, the rolling pipeline spent 20.25 s
awaiting frame preparation and only 0.26 s explicitly waiting for the next
already-launched fetch. Fetching and decoding overlapped preparation. Thus
chunk transfer was not the limiting stage in that measured run. Local HTTP
still has copy/decode costs, but optimizing requests alone does not address
the observed critical path. Lines and labels share contour results; their
waits must not be counted twice.

The installed contour binding allocated a JavaScript array per vertex and
made millions of binding calls. Those nested arrays were then copied across
the worker boundary. `autumnplot-gl-extensions/src/PackedContours.js` now
adapts a pinned, MIT-licensed contour kernel that returns three owned typed
arrays. Its worker transfers those buffers; the main-thread adapter rebuilds
the upstream representation and transforms coordinates in one pass. Existing
line, label, fill, wind, frame-ring, and stored-data behavior is retained.
No files under node_modules are edited. Two lazy packed workers replace the
contour workload; one upstream worker remains available for fallback.

The adapter is installed in appController initialization and enabled by
default. Reload the frontend page, then load the same loop. No re-ingest is
required. To compare with the old path, set
`localStorage.setItem('webnmap.packedContours', 'off')` in the browser console
and reload; remove the key and reload to restore the default.

Validation of the integrated adapter:

- 192 browser cases matched the installed upstream results exactly by recursive
  `Object.is`: Float16/Float32, three grid sizes, wave/constant/masked/saddle
  fields, both triangle settings, explicit/empty/out-of-range levels, and
  automatic intervals.
- Three native-size **synthetic** 1799×1059 Lambert-grid comparisons also
  matched exactly. Upstream delivery took 148, 145, 149 ms; packed delivery
  took 97, 102, 103 ms. These include worker transport and geographic vertex
  transformation, exclude GPU work, and run upstream first in each pair.
  They are a contour-stage check, not a fresh full-loop benchmark.
- 43 relevant unit tests and the production build passed. Build warnings concern
  existing bundle/asset sizes. The adapter tests cover shared line/label work,
  input ownership, worker bounds, queued work, disposal, and error fallback.

The browser report is `docs/benchmarks/packed-contours-browser.json`; source,
license, original checksums and a rebuild recipe are in the extensions package's
`contours/` directory. `contour-prepared` diagnostic events now separate kernel
call time, worker round-trip (including queueing/copies), unpack/transform,
and output byte/vertex/path counts. Downstream line/text collection and GPU
setup are separate existing measurements.

**The synthetic check alone did not establish a new 85-frame load time or
2–3 second parity with REFS.** The subsequent rendered-loop comparison below
measured 25.045 s packed versus 27.418 s upstream in its isolated environment.
Prior packed-output prototypes improved full-loop readiness from
roughly 21 s to 15–17 s. The remaining native contour work and serial frame
readiness still cost time. Reaching the REFS target may require publishing or
caching reusable contour geometry so every browser load does not regenerate
170 full-grid contours. Equivalent frame counts, grid sizes and contour
settings for the two viewers have not been established.

## SPC REFS export through forwarded ports — 18 November 2026

The export `web-nmap-diagnostics-2026-11-18T22-23-31-096Z.json` measures
the native SPC REFS 2026111706 run, F1–F60. The user confirmed that the browser
runs on their current computer and accesses the desktop's server through
forwarded ports. Its reported transport origin `http://localhost:5173` therefore
does **not** mean that the data transfer stays on the browser's computer.

| Measurement | Earlier local RRFS, lookahead 2 | Forwarded-port SPC REFS, lookahead 2 |
| --- | ---: | ---: |
| Frames | 85 | 60 |
| Fully ready, including final renderer completion | 15.354 s | 20.976 s |
| Compressed gridded data received | 470.2 MiB | 183.5 MiB |
| Contour vertices | 5,062,475 | 1,737,726 |
| Median contour kernel call | 68 ms | 46 ms |
| Median browser chunk request through body receipt | 79 ms | 390.5 ms |
| Median matched backend chunk request | 3.335 ms | 2.759 ms |
| Median barb-layer setup | 135 ms | 278 ms |

The SPC map-load-complete event occurs at 20.948 s; the last renderer
collection finishes at 20.976 s. All 240 gridded chunk requests succeeded and
returned 192,429,099 bytes. Backend correlation covers 200 of those chunk
requests; their p95 server duration is 5.30 ms. Browser chunk header wait has
a median of 301 ms. Field work after the last chunk body is received has a
median of 10 ms, which includes codec work and scheduling rather than being
a pure decompression measurement. No additional contour smoothing ran.

This capture shows substantial elapsed time outside FastAPI's measured
request handling, consistent with the forwarded connection and browser
scheduling. It does not isolate tunnel delay, transfer, browser connection
queueing, or proxy overhead. The different browser computer also prevents
attributing the slower barb preparation to a source-data change. Layer waits,
field requests, contour work, and preparation overlap and must not be summed
as independent portions of the 20.976-second wall time.

The remote result does not demonstrate a regression from local RRFS or justify
replacing the raw-chunk proxy with static serving. It confirms that native SPC
means require less contour work, while this run has a much slower end-to-end
request path. Any comparison with the public SPC viewer should use the same
browser computer and connection conditions. Separate local and remote results
when choosing whether to prioritize frame preparation or delivery improvements.

### Remote RRFS comparison, exported at 22:47 UTC

`web-nmap-diagnostics-2026-11-18T22-47-30-823Z.json` captures RRFS
2026111812 F0–F84 through the forwarded connection. Both remote sources use
fetch concurrency 2 and preparation concurrency 2.

| Measurement | Remote SPC REFS | Remote RRFS |
| --- | ---: | ---: |
| Frames / gridded chunks | 60 / 240 | 85 / 425 |
| Fully ready, including final renderer completion | 20.976 s | 32.795 s |
| Compressed gridded data received | 183.5 MiB | 288.8 MiB |
| Compressed bytes divided by full-loop time | 8.75 MiB/s | 8.81 MiB/s |
| Median browser chunk request through body receipt | 390.5 ms | 429 ms |
| Median matched backend chunk request | 2.759 ms | 3.311 ms |
| Median contour kernel call | 46 ms | 63.5 ms |
| Median smoothing call | 0 ms | 168.5 ms |
| Median staged frame preparation | 279 ms | 321.5 ms |
| Median barb-layer setup | 278 ms | 268 ms |

All 425 RRFS gridded chunk requests succeeded, receiving 302,820,701 bytes.
Backend request-ID correlation covers 99 chunks; their p95 server duration
is 4.89 ms. The browser chunk header wait has a median of 343 ms. RRFS
transfers about 57% more data and takes about 56% longer than the remote SPC
run. The nearly equal loop-level data rates are consistent with a common
delivery constraint; these rates include overlapping rendering and are not
isolated measurements of link bandwidth.

The worker reports Int16 temperature/u/v and Uint8 RH decoded to Float16:
the new integer packing is active. Conversion takes only a few milliseconds
per packed field (3–4 ms in the last frame). The 288.8 MiB transfer is about
39% smaller than the older 470.2 MiB RRFS captures, but the new initialization
is different, so that comparison does not isolate the encoding's benefit.

The RRFS smoothing configuration is still enabled at 12 km, with six passes
per axis. Across 170 contour computations it records 26.975 s of smoothing
work and 11.147 s of contour kernel work. These totals overlap across workers
and with delivery and must not be subtracted from the 32.795-second wall
time. The 3,682,568 resulting vertices also exceed SPC's 1,737,726. This
capture therefore combines remote delivery with the slower smoothing
experiment; it is not an unsmoothed source-only comparison.

The known avoidable work is the experimental filter. Set
`localStorage.setItem('webnmap.rrfs500ContourFwhmKm', '0')` in the browser
that opens the forwarded WebNMAP page and reload to disable it. Browser
settings made on the desktop do not automatically carry over to the current
computer's browser. The evidence still does not identify FastAPI chunk
handling as the limiting stage or establish that static serving would fix
the remote delay.

### Unsmoothed RRFS background-tab capture, exported at 22:52 UTC

`web-nmap-diagnostics-2026-11-18T22-52-50-245Z.json` loads the same
2026111812 F0–F84 data, with smoothing disabled and preparation concurrency 2.
The user confirmed switching browser tabs or minimizing the window while it
loaded. This is a background-tab result, not an active-tab smoothing comparison.

The full loop takes 71.616 s versus 32.795 s in the preceding smoothed run.
Both receive exactly 302,820,701 compressed bytes in 425 successful chunk
requests. Smoothing work is zero. Native contour kernel time changes modestly
(median 69 ms versus 63.5 ms), while unsmoothed geometry increases from
3,682,568 to 5,213,567 vertices, about 42%.

The broad slowdown is visible beyond the contour kernel: median worker-message
delivery grows from 1 to 246 ms, median barb-layer setup from 268 to 698 ms,
and median line-collection readiness from 40 to 536 ms. Packed-field conversion
also increases from a median 3 to 37 ms. Browser chunk elapsed time grows from
429 to 585 ms, while matched backend chunk duration remains small (median
1.49 ms across 80 correlated chunks).

The confirmed background operation makes browser throttling/scheduling a likely
contributor. The export lacks visibility transitions, so its exact effect cannot
be separated from the larger geometry and other client resource pressure. The
71.616-second time does not establish that disabling smoothing caused a load-time
regression, nor does the apparent loop-level rate of 4.03 MiB/s independently
measure a slower connection. Such rates include client backpressure.

At the time of these captures the memory snapshots had a concrete coverage gap:
the custom `MultiPlotLayer` lacked `getFrameDiagnostics()`, which both the application
snapshot and GPU ring's byte check call optionally. Consequently zero reported
layer/GPU bytes do not prove zero residency; if a byte-budgeted ring is configured,
that missing accounting also prevented its byte check from seeing these resources.
The RRFS source does not configure a GPU byte budget in the inspected source
factory. This finding identifies a code issue but does not prove memory pressure
caused the background run's slowdown.

### Frame memory accounting repaired

The custom layer now implements `getFrameDiagnostics()`. It measures retained
CPU typed-array backing stores, including Proxy-based Float16 views, and estimates
GPU buffer/texture storage from the installed autumn-wgl allocation metadata.
It includes staged resources and recalculates current residency after commit,
discard, removal and texture updates. Committed and staged frame counts are
reported separately. This introduces no WebGL queries or GPU readbacks.

The app snapshot and GPU byte-budget check share a fresh accounting context
across their layers. Shared contour/label fields, backing stores and GL handles
are therefore counted once. The diagnostics panel labels GPU estimates as
buffers/textures and exposes resources whose allocation size cannot be measured.
CPU upload arrays still retained by texture wrappers count as CPU memory;
no CPU release is invented, so `cpuReleasedBytes` remains zero.

These are reachable layer-resource estimates, excluding shader/driver overhead,
canvas backing stores and shared grid caches. Ordinary JS geometry retains its
separate metrics. The fix makes existing configured byte budgets effective; it
does not turn on a GPU byte budget for RRFS or change smoothing/lookahead.

Validation: 32 focused tests cover real autumn-wgl wrappers, shared and partial
CPU views, cross-layer deduplication, staged/committed/discarded frames, updated
texture dimensions, unknown formats, existing frame lifecycle, and GPU-ring
eviction through real custom layers. The eviction regression verifies that an
inactive frame is removed when resident GPU bytes exceed the configured limit,
while the active frame and virtual playback timeline remain intact.

### Accounted RRFS loop and upstream develop review, exported at 23:40 UTC

`web-nmap-diagnostics-2026-11-18T23-40-08-043Z.json` contains all 85 frames
of RRFS 2026111812, smoothing disabled, two-frame lookahead, and the packed
contour path. Full readiness, including the final collection completion, is
72.697 s. All 425 gridded chunk requests succeed, receiving the same
302,820,701 bytes as the preceding RRFS runs. Tab visibility is not recorded;
do not assume this capture was foregrounded or backgrounded.

| Measurement | Median |
| --- | ---: |
| Native contour kernel call | 78 ms |
| Contour worker round trip, including queueing/copies/scheduling | 448 ms |
| Main-thread contour unpack/geographic transformation | 14 ms |
| Line collection readiness, including shared geometry worker and upload | 591 ms |
| Barb-layer setup, including shared geometry work and scheduling | 954.5 ms |
| Staged frame preparation | 955 ms |
| Decoded frame worker-message delivery | 287 ms |
| Browser chunk request through body receipt | 547 ms |
| Matched backend chunk duration (276 requests) | 1.6 ms |

The 170 native contour calls total 14.017 s across the two workers. Timing
intervals overlap and must not be summed into the 72.697-second wall time.
Barbs finish last in 81 of the 84 staged frames; that does not identify 955 ms
of pure barb CPU work, since their geometry jobs share the upstream worker
with polyline jobs. There are 5,213,567 output contour vertices.

Accounting now reports 510 committed layer frames (six layers × 85 times),
1,680,278,825 CPU typed-array bytes (1.565 GiB), 1,377,164,243 estimated GPU
bytes (1.283 GiB), and 2,042 GPU buffers/textures, with no unknown allocation
sizes. CPU release-after-upload remains zero. Barbs alone account for 552.7 MiB
of estimated GPU storage, compared with 394.9 MiB for the two contour-line
layers. These are reachable resource estimates, not measured total device/heap
usage. Memory pressure is plausible, not proved by the byte counts alone.

Upstream `tsupinie/autumnplot-gl/develop` was inspected at
[`a8adddb569c990553e2d68eb61cd291adc5ae384`](https://github.com/tsupinie/autumnplot-gl/commit/a8adddb569c990553e2d68eb61cd291adc5ae384).
Relative to the installed release lineage, it adds missing-value handling and
field/collection update changes. A direct comparison of `src/cpp/main.cpp` and
`src/cpp/marchingsquares.cpp` with the kernel revision used by our packed binding
shows missing-sentinel plumbing/checks, not a new contour parallelization or
packed output path. Its C++ binding still creates nested per-vertex JS arrays.
WebNMAP already uses its own packed-output binding, so replacing that path with
the upstream one is not the recommended optimization.

The upstream develop sources still use a single
[`layer_worker`](https://github.com/tsupinie/autumnplot-gl/blob/a8adddb569c990553e2d68eb61cd291adc5ae384/src/PlotComponent.ts)
for both
[`makePolyLines` and `makeBBElements`](https://github.com/tsupinie/autumnplot-gl/blob/a8adddb569c990553e2d68eb61cd291adc5ae384/src/PlotLayer.worker.ts).
These geometry-worker outputs have no explicit transfer-list handling there.
[`LambertGrid.getThinnedGrid`](https://github.com/tsupinie/autumnplot-gl/blob/a8adddb569c990553e2d68eb61cd291adc5ae384/src/grids/LambertGrid.ts)
still creates a new grid object per call, defeating reuse of that instance's
cached billboard buffers and rotation texture across independently constructed
frames. Billboard setup creates a new atlas texture for each collection as well.
The user's `wblumberg/autumnplot-gl/develop` fork was also checked; its changes
relative to the merge base concern Map/geostationary code, not contour speed.

Recommended implementation priorities:

1. Share immutable barb grid geometry, rotation and atlas resources per
   grid/style/WebGL context, with ownership-aware disposal. Wind values remain
   frame-specific. This targets repeated work and storage without reducing the
   data grid or changing the plotted contours.
2. Separate/parallelize line geometry preparation from the shared barb worker
   and transfer owned typed outputs instead of cloning them. Keep the existing
   packed contour binding; a fused contour-to-line-buffer path can further
   avoid nested-array reconstruction and another geometry handoff.
3. Use a bounded GPU cache backed by retained local data/geometry if needed,
   rather than requiring every frame's full resources to remain resident or
   re-downloading evicted frames across the forwarded connection.

Increasing only the contour pool from two to four may shorten its queue, but
does not parallelize the separate geometry worker, remove main-thread stalls,
or reduce the resident resources. The current capture does not justify making
that the first change or claiming the forwarded delivery cost is eliminated.

## Historical investigation

### Model publication now defaults to packed-v1

New model cycles use field-specific integer storage: Int16 at 0.1-degree steps
for physical temperature/dewpoint, Int16 at 0.1 m/s for horizontal U/V components,
and Uint8 at 1-percentage-point steps for RH. The physical units, full grid,
one-time-step chunks and Blosc/Zstd6 compression are retained. Height and other
fields keep their old policy; probabilities, spreads, vertical velocity and
precision holds are excluded from the new rounding rules. SfcOA is unchanged.

Both the raw-chunk proxy and current frontend already support CF scale/offset;
no custom rounding codec is added. Validated with 55 backend tests and 19
frontend tests, including real publisher-generated compressed chunks decoded
by the actual browser-worker implementation. Existing immutable cycles are not
rewritten, and no live ingest was launched by this change. The earlier user
captures above/below describe the previous Float16 stores, not the new encoding.
See [activation and verification](encoding-activation.md) for normal ingest
commands, Float16 opt-out, metadata checks and existing-cycle behavior.

### RRFS 500-mb contour-smoothing experiment

The selected `dynamical_suite_upper_air_500hpa_grid` product now receives a
source-specific experiment for RRFS only. Height and temperature contour inputs
use the existing `smooth2d.wasm` binomial filter at a requested **12 km
Gaussian-equivalent FWHM**. On the native approximately 3 km grid this resolves
to six passes per axis, approximately 12.24 km effective FWHM. Other products,
levels and HRRR retain their original behavior. Missing cells and the filter's
existing boundary behavior are preserved. This changes contour values as intended;
the original data, sampling, humidity fill and wind fields are unchanged.

The filter runs in the same worker as contour generation. Only the contour field
copies carry smoothing metadata, and lines/labels share one cached result per
field/frame. Intermediate smoothed arrays stay in worker scope and are not
retained for every frame. The renderer receives the same packed contour format.
The look-ahead setting is unchanged so this experiment can be compared with
the user's preceding run without intentionally changing another setting.

New export fields:

- `contour-smoothing-config`: enabled state, source/product, requested FWHM and fields.
- `contour-prepared.smoothing`: requested/effective width, passes, spacing and field.
- `contour-prepared.smoothingMs` and `smoothingBackend`: filtering wall time and WASM backend.
- Existing compute, round-trip, path/vertex counts and final renderer completion.

Smoothing time includes lazy smoother initialization on first use in each worker.
Round-trip includes smoothing and contouring; do not add smoothing time to it.
The experiment requires the packed contour path. If that path is disabled,
the configuration event says the experiment is disabled. Smoothing failures
propagate instead of silently falling back to unsmoothed output.

Reload, clear diagnostics, and load the same 85-frame RRFS 500-mb loop. The
default experiment is active without another console setting. To disable it,
set `localStorage.setItem('webnmap.rrfs500ContourFwhmKm', '0')` and reload.
Values from 0 to 30 km are accepted; removing the key restores 12 km.

Validation: 56 focused tests passed, including the real smoothing WASM, input
ownership/missing-mask preservation, model/product scope, label sharing, packed
worker option forwarding, and failure propagation. The browser check retained
192 exact unsmoothed kernel comparisons and verified that the combined worker's
smoothed contours exactly match independently pre-smoothed upstream contours
on a synthetic 65×65 Lambert grid. It also verified shared line/label work and
unchanged source bits. These are correctness checks, not a full-loop speed claim;
the user's next JSON provides the end-to-end comparison.

### Bounded look-ahead implementation

The default remains two frames. Experimental windows of **1–4** can now be
selected with `localStorage.setItem('webnmap.rrfsPrepareAhead', '3')` followed
by a page reload. Start with three and compare the same loop with the measured
15.35-second two-frame result. Larger windows can increase contention and memory
use; there is no assumption that more frames will be faster. The decoded item
buffer reserves one slot beyond the chosen window (three-frame window: four
items; four-frame window: five items), while the 128 MiB byte backpressure and
fetch concurrency remain unchanged. In-flight-size overshoot and transient GPU
staging have the limitations described below. Invalid overrides fall back to
two, and non-RRFS sources remain serial. Remove the key and reload to restore
the default. The exported preparationConcurrency records the chosen window.

RRFS forecast loops now initialize their first mounted frame alone, then admit
at most two concurrent frame-preparation callbacks. Each callback builds hidden
layer resources; publication waits on the preceding frame. Playback keys,
samplers and progress therefore remain ordered even if a later frame finishes
preparing first. This overlaps actual contour and barb setup, not merely fetches.

The fetch concurrency is unchanged. Active preparation is charged against the
existing buffered-item/byte backpressure; admitted requests plus outstanding
preparations also respect the item limit. Frame payload sizes are only known
after fetch, so in-flight requests can still overshoot the byte threshold, as
with the existing fetch pipeline. Existing GPU-ring enforcement runs after
publication; a maximum of two hidden preparations adds transient renderer
resources outside that committed-frame accounting.

Removed layers cancel staged frames and discard resources when their asynchronous
setup returns. A preparation failure prevents later queued frames publishing,
discards their staged resources, and propagates the error after draining admitted
work. Already-running native/worker operations finish rather than being forcibly
interrupted. Cached and uncached forecast frames use the same ordered pipeline.

This is enabled by default for `DYNAMICAL_RRFS`; other callers retain one-frame
preparation. For a serial comparison set
`localStorage.setItem('webnmap.rrfsPrepareAhead', 'off')` and reload; removing the
key and reloading restores two-frame preparation. No stored data changes.

For the next capture, reload the page, clear Map Diagnostics history, load the
same 85-frame 500-hPa loop, wait for drawing to settle, and export JSON.
`forecast-stream-start.preparationConcurrency` should be 2 and additional
`frame-added` events should have `stagedPreparation: true`. Their durations now
overlap across frames: **do not sum them as sequential wall time**.
`layerSetupMs` measures preparation, while `publicationWaitMs` includes waiting
for ordered publication and committing the prepared frame. Full-loop wall time
and final line/text collection readiness remain the comparison endpoints.

### User-browser capture: the approximately 18-second load reproduced

The export `web-nmap-diagnostics-2026-11-18T19-50-14-668Z.json` records a complete
85-frame RRFS 500-hPa load in **17.259 s**, with all 340 line/text collections
complete before the load-complete marker. The 84 additional frame preparations
sum to **13.174 s**, about 76% of the wall time. Contour reconstruction is now
only 3 ms median; packed kernel invocation remains 69 ms and worker round trip
129 ms. Frame preparation median is 152 ms, with height/temperature contours
and 108 ms median barb setup overlapping inside it. Float16 publication is
already active, and conversion costs are small.

The concrete next target is bounded look-ahead **preparation**, with ordered
frame publication and memory backpressure, not simply more concurrent chunk
downloads. See the
[user-browser phase analysis](benchmarks/rrfs-user-browser-20261118.md)
for overlap accounting, fetch/decode contributions and diagnostic limitations.

### Full rendered-loop check, 18 November 2026

The integrated packed path completed the same 85-frame 500-hPa loop in
25.045 s through last line/text collection readiness, versus 27.418 s for
upstream in a single sequential pair. Both completed all 340 collections,
retained 85 frames, and passed first/middle/last selected-frame GL checks with
no captured errors. This is a real rendered pipeline measurement, not the
synthetic contour benchmark, and the improvement was about 9% in this pair.
It used an isolated Firefox graphics profile, an empty basemap, local glyphs,
and the application's maxZoom 7. It is not a reproduction of the user's
approximately 18-second load. See
[phase breakdown, limitations and raw reports](benchmarks/rrfs-full-loop-20261118/README.md).

The packed run still spent 18.358 s awaiting additional-frame preparation.
Packed contour invocation median was 65 ms, compared with 160 ms worker
round-trip and 3 ms unpack/transform. Barb setup median was 140 ms. These
overlapping durations point to remaining pipeline/scheduling/renderer work;
they cannot be added to apportion wall time. User-browser exports now preserve
the full timeline and include actual line/text collection completion events,
so the next capture can be analyzed without further instrumentation changes.

Inspected on 15 November 2026 (America/New_York). This is a diagnosis and
implementation recommendation; no runtime/source settings or stored forecast
data were changed. Measurements use the running local API and a representative
RRFS 500-mb frame, not an end-to-end reproduction of the user's browser run.

## Confirmed path

- Live source: `DYNAMICAL_RRFS`. Its catalog reports `zarr_decode_worker=false`,
  `zarr_stream_concurrency=null`, `zarr_preserve_native_dtype=false`,
  `zarr_cache_decoded=true`, `zarr_chunk_cache_enabled=false`, and no GPU frame
  budget. This selects main-thread decoding; it is not evidence of a worker
  failure/fallback in this configuration.
- The available hourly upper-air cycle is `2026111406`. Its native
  dimensions are 1799×1059 (1,905,141 cells), with F000–F084 available. The
  measurements below use F001. The newer subhourly cycle does not
  provide these upper-air fields.
- Each requested field/hour is already one full-grid chunk. The virtual proxy
  reports chunks `[1059,1799]`, dtype `<f4`, and the time-index mapping headers.
  The publish recipe uses time chunks of 1 and full spatial grids, allowing
  direct compressed-byte serving. Rechunking spatially will not reduce requests.
- The 500-mb composite requests height, temperature, u, v, and RH. Thus 84 frames
  require 420 data chunks, plus metadata requests (forecast metadata is cached
  across integer forecast hours).

## Main-thread and precision findings

`ForecastModelSource.__init__` does not set `zarr_decode_worker`; catalog
serialization defaults that missing attribute to false. Both forecast wrapper
functions forward this flag, so the client invokes Zarrita `get()` on the main
thread. The promise-based API does not make its synchronous decompression or
array conversion nonblocking. The existing decoder worker is an available path
that can handle these fields and transfer Float16 output buffers.

`sourceType: Float32Array` means the array returned by Zarrita before conversion.
The on-disk source really is float32, but plotting output is already Float16:
3,810,282 bytes per field, not 7,620,564 bytes. Reducing dtype at publication
would avoid transmitting/decompressing float32 and then converting it on the
client; simply changing plotting constructors cannot save those wire bytes.

A one-frame local Node 22/Zarrita probe using the actual five compressed chunks
and the Float16 polyfill took 199.2 ms including fetch/decode and
conversion, with 93.5 ms maximum timer delay. Individual
Float32-to-Float16 conversions took roughly 10–14 ms. This is evidence that
these operations can block an event loop, not a browser throughput prediction.
The first probe also includes codec initialization effects.

The main-thread `maxEventLoopLagMs` monitor currently stops before the Float16
conversion. It therefore does not measure that conversion stall, or subsequent
memory estimation/layer preparation.

## Re-encoding experiment

The following values use the same source frame and Blosc settings. Stored data
were not changed. Float16 values were encoded in memory and compared with the
original compressed chunks.

| Field | Current compressed MiB | Float16 compressed MiB | Maximum Float16 error |
| --- | ---: | ---: | --- |
| `geopotential_height_500hpa` | 3.600 | 0.251 | 1.996094 m |
| `temperature_500hpa` | 1.752 | 0.713 | 0.006250381 degree_Celsius |
| `wind_u_500hpa` | 4.983 | 2.181 | 0.01515198 m s-1 |
| `wind_v_500hpa` | 4.786 | 2.150 | 0.01529312 m s-1 |
| `relative_humidity_500hpa` | 0.796 | 0.859 | 0 percent |

Combined: **15.92 → 6.15 MiB**, or
**61.3% fewer compressed bytes** for this representative frame.
Compression varies with forecast hour; this percentage must not be assumed for
every frame. RH became slightly larger despite being exactly representable in
Float16, so a blanket float16 rewrite is not the optimal storage policy.

## Additional blocking and memory risks

### Float16 polyfill accounting

`estimateFrameBytes` in `rollingFramePipeline.js` and `estimateValueBytes` in
`mapDiagnostics.js` identify views with `ArrayBuffer.isView`. The Float16
polyfill is a Proxy and fails that test. Both then enumerate its numeric
properties rather than reading `byteLength`.

A 90,000-cell local polyfill probe (180,000 real bytes) produced:

- Pipeline estimate: **0 bytes**, about **78 ms**.
- Diagnostic estimate: **1,597,788 bytes**, about **74 ms**.

This is both extra main-thread work and incorrect backpressure/memory accounting.
It is conditional on the browser using the polyfill; native Float16Array views
are recognized correctly. The browser constructor must be recorded to determine
whether this was active during the user's run.

### Eager frame preparation

The forecast branch calls `progressive.addFrame` for every frame. Each
`MultiPlotLayer.addField` prepares its component when the layer is mounted,
including inactive frames. The composite has six components per frame: RH fill,
two contours, two label components, and barbs. Across 84 frames that means
**504 components and 168 contour fields** prepared.

The five retained Float16 grids alone occupy **18.17 MiB per frame**,
or **1.49 GiB for 84 frames**, before geometry, labels, textures,
and temporary decode arrays. Sampler closures and plot components retain raw
fields even when the decoded-field LRU evicts its entry. The LRU is therefore
not a total resident-memory bound.

Contour extraction already runs in a WASM worker, with **one contour worker by
default**. Its results are transformed to map coordinates on the main thread;
label geometry and GPU setup also run there. Codec workers will not eliminate
these costs. Font atlases are cached, so repeated remote glyph downloads are not
a confirmed primary cause.

The GPU-ring hook currently appears in the analysis loading branch, not the
forecast branch. The current extension's `MultiPlotLayer` also has no resident
GPU byte accounting method. A source GPU-budget flag alone will not provide a
working bounded forecast ring.

### Forecast option forwarding

`streamForecastFramesAuto` does not forward the source's
`zarr_stream_concurrency` or compressed-chunk-cache settings. The forecast fetch
path also does not propagate compressed-cache options into the decoder worker.
Changing those catalog flags alone will not tune this forecast path. Existing
browser HTTP caching still applies to the chunk responses.

## Recommended implementation order

1. **Enable RRFS worker decoding and fix Float16 memory accounting.** Set
   `source.zarr_decode_worker = True` on the model source. Start with the existing
   two-worker pool and bounded preparation. Recognize polyfill views through
   their buffer/byteLength without iterating numeric entries; count shared
   buffers once. Add regressions for native and polyfill arrays. Restart/reload
   so the catalog flag reaches the browser.
2. **Publish selected display fields in Float16.** Height, temperature, u, and v
   have small measured quantization errors for this display. Keep RH's existing
   encoding initially; evaluate an integer encoding separately with explicit
   missing-value handling. Preserve physical units and guard oversized fields.
   Include storage dtype/encoding version in recipe fingerprints and republish
   through the immutable-store workflow; do not overwrite chunks behind cached
   URLs. The current float32 publication setting is in `dynamical_forecasts.py`.
3. **Bound forecast CPU/GPU residency.** Display the first frame promptly, prepare
   a short look-ahead ring, and keep remaining frames as compressed cached bytes
   or re-loadable records. Add proper disposal, sampler eviction, and byte
   accounting. Retain the full 84-frame timeline without holding every prepared
   frame on the GPU. Fix the cached delivery path to await its async `onFrame`
   callback, so cache hits respect the same preparation backpressure.
4. **Tune contour/preparation throughput using timings.** Wire source concurrency
   into forecast streaming, then compare bounded concurrency 2 versus 4. If
   contour queue/setup dominates after decoding is off-thread, test two contour
   workers, reduced preview resolution, or offline reusable contour products.
   Preserve full-resolution sampling where needed. Do not increase worker/HTTP
   counts without checking memory pressure and upload time.
5. **Clarify timing output.** Log stored dtype, decoded/output dtype, codec time,
   conversion time, accounting time, contour queue/work, coordinate conversion,
   labels, and GPU setup separately. Extend event-loop monitoring through
   conversion. Current `fetchDecodeMs` combines IO and decode and cannot alone
   identify codec CPU time.

## Validation criteria for an A/B load

Use the same cycle, five variables, selected hours, and map view. Record cold
and warm loads separately. Compare time to first visible frame, total loading
time, longest main-thread task/event-loop delay, compressed bytes, and peak
CPU/GPU residency. Confirm `worker decode` rather than `main-thread decode`,
Float16 output, correct county/other overlays during loading, and smooth
playback across all 84 frames.

## Code locations

- `backend/api/sources/types/forecast_model.py`: model source defaults.
- `backend/api/routers/catalog.py`: live worker/concurrency flags.
- `backend/ingest_pipelines/forecasts/dynamical/dynamical_forecasts.py`: publish dtype/chunks.
- `frontend/src/services/api/dataClient.js`: forecast option forwarding.
- `frontend/src/services/api/zarrClient.js`: main/worker paths, timings, cached delivery.
- `frontend/src/services/rollingFramePipeline.js`: backpressure and byte estimates.
- `frontend/src/services/mapDiagnostics.js`: diagnostic byte estimates.
- `frontend/src/domain/dataProducts/dynamicalUpperAir.js`: 500-mb grid composite.
- `frontend/src/domain/layerBuilder.js`: progressive preparation and frame retention.
- `frontend/external/autumnplot-gl-extensions/src/MultiPlotLayer.js`: eager setup.
- Installed `autumnplot-gl/lib/RawField.js` and `PlotComponent.js`: contour worker
  dispatch, single-worker default, and main-thread coordinate transformations.


## Implementation update — 16 November 2026

The first implementation pass addresses accounting, option forwarding, and
preparation backpressure without changing stored forecast data:

- `ForecastModelSource` now defaults to worker decoding. The current
  `make_dynamical_sources` factory already sets the flag for RRFS/HRRR; the
  earlier live-catalog finding above describes the API running during the
  diagnosis, not the current factory. A catalog regression checks that RRFS
  exposes `zarr_decode_worker=true`. Restart the API and reload the catalog
  when comparing with the previously running configuration. The decoder pool
  remains two workers and forecast stream concurrency defaults to two when
  worker decoding is enabled.
- Pipeline and diagnostics accounting recognize native and Proxy-based views
  through their backing buffer without enumerating array elements. Each
  backing buffer counts once, including shared partial views, Maps, and Sets.
  A local Node/polyfill check on 1,905,141 cells now reports 3,810,282 bytes in
  about 0.09 ms (pipeline) and 0.07 ms (diagnostics). These are isolated
  accounting measurements, not browser load-time measurements.
- Both forecast wrappers forward source concurrency, native-dtype, and
  compressed-chunk-cache policy, with caller overrides preserved. Forecast
  fetching passes the dtype and cache options into the decoder worker. This
  makes the existing IndexedDB cache available to forecasts when explicitly
  enabled in their source policy; it does not enable it by default.
- Zarr cached callbacks are awaited for forecasts and analyses; protobuf
  forecast delivery also awaits preparation. Disabling the decoded result
  cache now bypasses existing entries during Zarr streaming as well.
- Main-thread event-loop monitoring remains active through conversion and
  the subsequent browser yield, with timer cleanup on errors. Variable
  diagnostics include the output constructor alongside the source constructor.

The remembered memory work is present: `zarrDecode.worker.js` has a byte-bounded
IndexedDB compressed-chunk LRU, and `layerBuilder.js` has a reloadable timeline
and GPU-ring hooks used by the analysis branch. The forecast branch still
prepares and retains all frames. Its plotting extension has no GPU byte
accounting, so enabling a source budget flag alone remains insufficient.

Still outstanding: selected-field Float16 publication with versioned encoding
fingerprints and immutable republishing; bounded forecast CPU/GPU residency,
disposal, and lazy preparation; contour/preparation profiling and concurrency
A/B comparisons; and the browser validation described above. The 500-mb
bandwidth measurements must not be represented as measurements of the user's
700-mb product.

Validation for this pass: 21 targeted frontend tests and six forecast-model
backend tests passed; the production frontend build passed with asset-size
warnings. The broader frontend suite had 254 passing tests, two failing tests
(MRMS product inventory and forecast-suite spatial-mode expectations), and four
suite import/setup failures (three stale module paths and an unmocked browser
Worker). No end-to-end 700-mb browser A/B load was performed.


## Full-resolution encoding benchmark — 16 November 2026

Completed the 700-mb comparison and published an isolated F000–F084 validation
store. The selected mix is Float16 height/temperature, Int16 wind components at
0.1 m/s, and Uint8 RH at 1 percentage point, with byte shuffle and Zstd level 6.
Across the full 85-hour timeline, the five fields shrink from 1435.35 MiB to
352.94 MiB (75.41% fewer compressed bytes). No resolution reduction was used.

Versioned per-field encoding support, publication guards, and optimized packed
browser decoding are implemented. The experimental recipe and local validation
store are ready; production recipes and active forecast URLs remain unchanged.
See [the benchmark report](benchmarks/rrfs-700mb-encoding.md) for errors, native
and polyfill timings, reproduction commands, and immutable rollout requirements.


## Other model and SfcOA comparison — 16 November 2026

The [cross-model encoding analysis](benchmarks/model-encoding-comparison.md)
benchmarks full-resolution HRRR, GEFS, IFS, GFS and SfcOA fields. Sampled
same-display policies reduce bytes by about 39–61%, with additional mixed
packing candidates reported separately. Eight selected GEFS/IFS probability
fields also passed full-cycle event-count/lattice validation. SfcOA pressure,
Kelvin temperatures, tiny mixing ratios and RH unit ambiguity require distinct
handling. No production recipe, active data root or stored model data changed.


## Opt-in activation — 16 November 2026

The conservative profiles are now available through `--encoding display-v1`
for model and SfcOA ingestion. The default is still legacy. See
[encoding activation](encoding-activation.md) for download commands, separate
data roots, and the isolated API/frontend origin required for a cache-safe test.
This profile preserves current displayed values and does not enable the more
aggressive integer/event-count candidates.


## Default Float16 storage — 16 November 2026

The earlier opt-in activation workflow is superseded for ordinary downloads.
Float16 is now the default for display fields in the normal model and SfcOA
roots, including fields beyond the benchmarked subset. Pa fields receive hPa
backing automatically; identified precision/unit exceptions remain Float32.
Existing model-cycle bytes are kept unchanged. SfcOA schema 6 creates fresh
revision keys. See the updated [storage instructions](encoding-activation.md).

## End-to-end 500-mb profile — 17 November 2026

The running local API and a separate integrated browser loaded the same
2026111618 RRFS cycle and all 85 hourly frames, with five fields per frame.
This is a single run, not a cold/warm comparison or a measurement on the
original user's browser. The load took 20.3 seconds; the first frame was
available before the full timeline finished.

The 84 subsequent frame additions had a median 222 ms elapsed time. Median
`make_layers` time was 0.4 ms and median combined layer setup time was 222 ms.
Individual elapsed `addField` times were 196 ms for height contours, 206 ms
for temperature contours, 117 ms for barbs and 45–53 ms for each other
component. These times overlap; they must not be summed or interpreted as
GPU execution time. `addField` awaits component `onAdd`, so further profiling
inside that operation is needed to separate contour extraction, queueing,
coordinate conversion and graphics setup.

The worker reported 425 chunk bodies totaling 493,013,822 bytes (470 MiB),
including about 354 MiB for the two wind fields. Median chunk header wait was
23 ms, body read 35 ms, and the post-last-body remainder of Zarrita's `get()`
11 ms; median combined fetch/decode was 78 ms per field. These requests
overlap, and body-read or remainder timing can include event-loop scheduling
and other work. The remainder is not a direct codec-only measurement and is
not valid as a total decompression estimate for multi-chunk reads. An HTTP
cache can affect results even where the IndexedDB chunk cache is disabled.

`frame-added` exports now include `makeLayersMs`, `layerSetupMs`, and
per-layer elapsed timings. Forecast `zarr-frame-ready` exports now include
worker request metrics, actual body sizes, and per-variable
`postLastChunkBodyMs`. Metadata requests may be served by the worker's
in-memory metadata cache. The first frame's layer setup follows a separate
asynchronous map-add path and is not included in the later per-layer timing.
The map diagnostic panel reported zero retained layer/GPU resources in this
run despite a loaded timeline; those zeroes are not valid memory measurements.

Next, profile contour-worker queue time, extraction, coordinate conversion and
graphics setup separately. Evaluate the existing mixed-encoding experiment
for the wind fields only after confirming its error bounds and safe publication
for the actual 500-mb products. Keep the 85-frame workload and compare repeat
runs under controlled browser, cache and load conditions.

## Contour-stage profile — 17 November 2026

Two exploratory 85-frame runs used the same 2026111618 RRFS 500-mb product
and local API in a separate development frontend. Instrumentation was added
only to a session-local copy of autumnplot-gl 4.1.1; the installed renderer
and the user's running frontend were not modified. The browser reported 32
logical processors, so the first run used the application's cap of eight
contour workers. The second run simulated two reported processors, producing
two contour workers. Both recorded 85 height and 85 temperature extractions,
and 85 completed polyline constructions for each field.

| Median stage, ms | Height, 8 workers | Temperature, 8 workers | Height, 2 workers | Temperature, 2 workers |
| --- | ---: | ---: | ---: | ---: |
| Pool queue before dispatch | 0.0 | 0.0 | 0.0 | 0.0 |
| Level generation in worker | 4.1 | 4.0 | 3.7 | 3.7 |
| `makeContours` in worker | 161.4 | 171.3 | 141.1 | 151.3 |
| Worker round trip, including queue | 199.9 | 198.3 | 163.1 | 172.7 |
| Grid-to-lon/lat transform | 5.7 | 7.1 | 3.9 | 5.5 |
| Polyline worker round trip | 25.0 | 63.2 | 16.5 | 28.8 |
| Polyline GL object construction | 1.7 | 2.5 | 1.6 | 2.2 |

`makeContours` includes the synchronous WASM/JavaScript binding call and its
result materialization, not just marching-squares compute. Worker round-trip
time also includes message serialization, delivery and scheduling. The
polyline worker is separate from the contour pool; its round trip likewise
includes queueing, transfer and scheduling. GL object construction is CPU-side
elapsed time and does not measure asynchronous GPU execution, shader creation
on first render, or all label work. Stages can overlap, so these medians cannot
be added to calculate total load time.

Pool dispatch queue p95 was at most 0.1 ms in both runs, although the two-worker
run had isolated queue waits up to 181 ms. Extraction, rather than pool
queueing or inverse projection, was the largest measured contour stage. Median
contour vertices were approximately 23,929 for height and 36,180 for
temperature. Repeated contour levels and labels share the field's contour
cache; the 170 extractions cover both contours and labels for 85 frames.

The eight-worker run reported map-load completion at 21.7 seconds; the
two-worker run reported 18.4 seconds. These are single sequential runs with
different warm-cache conditions and instrumentation overhead, not a reliable
worker-count benchmark. They do not justify changing the worker count without
repeated randomized cold/warm tests on the target browser.

Important readiness limitation: upstream `Contour.updateField` schedules
`PolylineCollection.make` via `Promise.all(...).then(...)` without awaiting it,
and `ContourLabels.onAdd` also starts its update without awaiting it.
Consequently, a recorded `frame-added` or `map-load-complete` does not prove
the contour geometry and labels are ready to render. For this profile the
polyline completions were explicitly counted; label completion and actual GPU
render completion were not measured. Investigate readiness separately before
using map-load completion as an end-to-end rendering benchmark.

## Contour readiness and invocation profile — 17 November 2026

Two further exploratory runs used the same 85-frame product and cycle, with
two simulated contour workers and a separately instrumented renderer copy.
The first run recorded all 170 line-collection completions and all 170 label
text-collection completions, with no reported readiness errors. Map-load
completion occurred 18,128 ms after map-load start. All label collections
and 169 of 170 line collections had completed by that event; the final height
line collection completed about 3 ms later. These timestamps come from
different browser clocks with millisecond rounding, so the small difference
is approximate and is specific to this run.

| Per-layer readiness elapsed, ms | Median | p95 |
| --- | ---: | ---: |
| Height lines | 200.4 | 280.2 |
| Temperature lines | 208.3 | 269.5 |
| Height labels | 184.9 | 237.4 |
| Temperature labels | 182.9 | 231.3 |

Elapsed times start at each component's field update and overlap with other
work. Readiness means that line or label collections were constructed, not
that inactive frames were painted or GPU execution completed. The result does
not change the general warning that map-load completion can precede contour
readiness.

The second run instrumented the generated Embind wrapper around the
`makeContours` WASM invoker. Median whole-call time was 163.8 ms for height
and 168.9 ms for temperature; median time outside the invoker was below
0.1 ms for each, and p95 was 0.1 ms. The inner invoker may itself call
JavaScript and materialize output, so this does not distinguish native
marching-squares work from those activities. This measurement excludes
separate level generation, message transfer, and later coordinate conversion.
The 85 height calls had a median of 8 levels and 23,929 vertices; temperature
had a median of 6 levels and 36,180 vertices. Within this run extraction time
and vertex count had Pearson correlations of 0.70 for height and 0.88 for
temperature. These observational correlations do not establish causation.

The results identify the invoker as the next place to investigate, but do not
support increasing the contour-worker pool. For a worker-count decision,
repeat randomized two- and eight-worker runs under controlled cache and
browser conditions, measuring both collection readiness and total load.
For optimization within the invoker, obtain the matching upstream source or
instrument its WASM-to-JavaScript boundary before attributing time to
computation or output materialization.

## SPC REFS viewer comparison — 18 November 2026

The user reported that the SPC REFS viewer prepares a 60-frame 500-mb loop
in approximately 2–3 seconds, with temperature contours enabled in its layer
visibility menu. This report has not yet been reproduced with matching
start/end timing instrumentation.

An exploratory browser inspection of the public viewer's 2026111812 cycle
showed `u500_mean`, `v500_mean`, `z500_mean`, and, after enabling temperature,
`t500_mean`. Each array had shape `[59, 1059, 1799]` and chunks
`[1, 1059, 1799]`: the spatial grid and time chunk shape match the earlier
RRFS workload, though the REFS product is an ensemble mean and includes wind
speed rather than the RRFS product's relative humidity. The viewer logged
that F60 was missing for this cycle, so it was not a complete 60-frame test.

The REFS metadata specifies a quantize filter with `digits=1`, Blosc/Zstd
level 9 and byte shuffle; wind components and temperature use float16 and
height uses float32. The profiled RRFS store's five 500-mb arrays use
float16, Blosc/Zstd level 6 and byte shuffle, without filters. Source data,
filtering and weather differ, so this alone does not identify a cause of the
timing gap or establish acceptable error for RRFS.

Enabling temperature separately requested 59 temperature chunks with
10,554,114 bytes of advertised content length, excluding metadata. The
requests were observed after the other fields were already loaded; response
headers do not establish network transfer after caching or contour readiness.
The reported 2–3 seconds and the earlier WebNMAP 18-second result should not
be treated as a controlled comparison. Next, measure both on the same browser
and machine, with known cache conditions, matched layers and data volumes,
and explicit last-frame geometry/label readiness. Investigate the existing
full-resolution packed encoding experiment in parallel, validating error and
end-to-end loading rather than changing data precision unconditionally.

## RRFS 500-mb quantization comparison — 18 November 2026

The user requested an isolated comparison of SPC-style quantization and scaled
integer packing, not a production rollout. For cycle `2026111618`, all 85
full-resolution 500-mb frames were read from the existing Float16 store and
encoded in isolation. The baseline is the existing Float16 display data, not
the original Float32 model data. The five measured fields and their units,
grid, and timeline were unchanged. Byte totals below cover only compressed
field chunks, not metadata, coordinates, or HTTP overhead.

| Candidate | All 85 frames | Reduction vs current |
| --- | ---: | ---: |
| Existing Float16/Zstd6 | 470.17 MiB | — |
| Quantize digits=1 / Zstd6 | 319.76 MiB | 31.99% |
| Mixed Float16 and scaled integer / Zstd6 | 297.11 MiB | 36.81% |

Both use byte shuffle and full-grid, one-time-step chunks. The quantized
candidate uses the `numcodecs.Quantize` filter, Float32 for height and
Float16 for the other four fields. Float32 height is intentional: applying
the filter's intermediate multiplication to Float16 heights can overflow.
The packed candidate retains Float16 height and temperature, uses Int16
wind with 0.1 m/s increments, and Uint8 humidity with 1 percentage point
increments. Both preserve missing masks throughout the tested cycle.

| Field | Current MiB | Quantized MiB | Packed MiB | Quantized max error | Packed max error |
| --- | ---: | ---: | ---: | ---: | ---: |
| Height | 13.83 | 15.72 | 13.83 | 0 m | 0 m |
| Temperature | 47.51 | 46.79 | 47.51 | 0.03125 °C | 0 °C |
| U wind | 173.32 | 101.53 | 94.39 | 0.03125 m/s | 0.05 m/s |
| V wind | 180.28 | 100.49 | 91.07 | 0.03125 m/s | 0.05 m/s |
| RH | 55.23 | 55.23 | 50.31 | 0 percentage points | 0 percentage points |

Errors are physical storage values relative to the existing Float16 cycle;
the humidity values happened to be integers in this cycle. Neither candidate
changed any RH ≥70% classifications in this cycle, but this does not guarantee
future fractional humidity fields will be unchanged. The `digits=1` filter
uses binary increments, not decimal 0.1-unit rounding.

The installed Zarrita fails on the unmodified filter metadata with
`Unknown codec: numcodecs.quantize`. An experimental, session-only decoder
using the no-op decode semantics for the equal-input/output-dtype candidates
was used to verify sampled F001/F024/F084 chunks in Node 22. Across 15
field/hour samples, in-memory warmed median decode and conversion sums were
132.6 ms for baseline, 173.3 ms for quantization, and 121.3 ms for packing.
The quantized height requires Float32-to-Float16 conversion. These are
sequential codec microbenchmarks with a Float16 polyfill, not browser loop
times, and must not be extrapolated to overall performance. Sampled maximum
wind differences after the packed display conversion were 0.0625 m/s.

No live store, application codec, or production recipe was changed. Only
sample candidate chunks were retained; this was a full-timeline encoding
measurement, not an end-to-end WebNMAP load. Raw reports and experiment
scripts are in the session's `files/rrfs500-quant-compare/` directory and
`files/rrfs500_quant_compare.py` / `files/rrfs500_probe.mjs`.

The prior profile and the rolling pipeline suggest a separate computational
lead: `runRollingFramePipeline` awaits `prepareItem` in input order, while
`addFrame` awaits each frame's layer setup. The prior 84 subsequent frame
additions had a median 222 ms elapsed setup time. This sequential dependency
could substantially constrain total readiness even with faster data transfer;
it requires a controlled profile and a safe bounded-concurrency experiment,
not an unconditional increase in worker count. Compare all-frame readiness,
visual order, errors, memory and interactivity before adopting a change.

## Bounded frame-preparation experiment — 18 November 2026

An isolated development build compared the existing sequential forecast-frame
preparation with an experimental limit of two concurrently preparing frames.
Both used the same local API, RRFS cycle `2026111618`, 500-mb product,
85 frames, five fields, and network concurrency of two. The integrated browser
reported 32 logical processors, so the existing contour-pool cap of eight was
unchanged. This tests frame preparation concurrency, not a larger contour
pool. The prototype waits for the initial frame before starting concurrent
work and commits subsequent frames in input order.

Four runs on the same browser and machine were ordered sequential, parallel,
parallel, sequential (ABBA). Each reload fetched 85 frames according to the
application; browser, OS and server cache state were not controlled, and
the instrumented development build differs from a production build.

| Run | Preparation limit | Map load | Last line/label collection ready | 50 ms timer delay p95 | Sampled peak JS heap |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 1 | 21.23 s | 21.23 s | 71 ms | 2.07 GiB |
| 2 | 2 | 16.63 s | 16.66 s | 133 ms | 2.04 GiB |
| 3 | 2 | 17.00 s | 17.02 s | 142 ms | 2.06 GiB |
| 4 | 1 | 19.08 s | 19.08 s | 54 ms | 2.13 GiB |

Last readiness is relative to map-load start and means CPU-side contour line
and text collections were constructed, not GPU completion or painted frames.
The estimated timer delay is observed excess between 50 ms interval callbacks
during map loading; it is an event-loop responsiveness proxy, not a measured
input latency. Heap is Chromium's sampled `performance.memory.usedJSHeapSize`
for the main page only, not worker memory, GPU memory, or total process RSS.
These sparse samples and possible GC differences do not establish peak-memory
equivalence. In these runs the parallel path was faster but showed notably
larger timer delays. The averages (20.15 s vs 16.82 s, about 17% lower) are
exploratory, not a reliable general speedup or an explanation of the full
REFS performance gap.

Every run recorded 85 frame-added events in time order, 85 registered and
ready entries in each of the six layers, and 340 contour/label readiness
records with frame keys. In the parallel runs, all four contour/label layer
IDs each had exactly one completion per frame; the second sequential run
passed the same per-frame coverage check. No targeted preparation or contour
profiling errors were recorded. This verifies counts and ordering, not
pixel-level output equivalence. A separate fifth parallel run logged a maximum
of two active preparations, with 83 of 84 subsequent starts overlapping an
earlier preparation; all 340 collections completed. Timeline controls in
that run selected frames 1, 2 and 85 in order, but rendering fidelity and
playback under load were not systematically compared.

The prototype is not production-ready: it is specific to this experiment,
does not validate cancellation, failed setup, eviction, or mixed cached and
uncached frames, and does not provide robust ordered-commit error handling.
The results support investigating bounded preparation as a possible speedup,
but the worsened event-loop delay means it should not be enabled without
addressing responsiveness and testing those lifecycle cases. Compare real
input latency and memory, verify rendering against sequential output, and
consider moving or subdividing CPU-heavy label/geometry work. Retain all
85 frames; do not infer that a larger contour-worker pool is needed.

## REFS readiness, layer lifecycle, and static encoding tests — 18 November 2026

These are exploratory development-build tests on the same integrated browser
and machine. The REFS public bundle was instrumented in a separate browser
tab; a session-local copy of WebNMAP and autumnplot-gl ran on port 5174. No
production source, publication recipe, or forecast store was changed.
Browser, OS and server cache state were not controlled. The two viewers were
run sequentially, not simultaneously under identical load.

### REFS collection readiness

The instrumented REFS 500-mb product enabled temperature from the beginning
instead of its usual hidden default. Cycle 2026111812 offered F01–F59; F60
was missing. The product used height, temperature and wind components, with
wind-speed fill and barbs. REFS uses different source data, contour intervals,
styling and frame counts from the five-field RRFS/RH product.

| REFS run | Last successful download | Last contour/label collection |
| --- | ---: | ---: |
| 1 | 6.55 s | 7.16 s |
| 2 | 6.39 s | 7.48 s |
| 3 | 6.62 s | 7.62 s |

Times are relative to the viewer's `downloadstart` event, not to the click
or initial page navigation. Each run recorded 59 unique frame keys in each
of the height and temperature contour and label layers: 236 completed
collections. No uncaught instrumentation errors were recorded. In the last
run, arrow keys advanced F01 to F02 to F03 after readiness; this was a
navigation smoke test, not a playback or pixel-fidelity benchmark.

Collections were constructed, but inactive frames were not all painted and
GPU execution was not measured. The download event precedes final collection
readiness. WebNMAP's timings below start at its `map-load-start` event, which
is not necessarily the same lifecycle point as REFS `downloadstart`. The
remaining gap is therefore real in these observed runs but cannot be
attributed to a specific cause from these unequal workloads or start markers.

### REFS-like single-component fill and barbs

For the same RRFS cycle 2026111618 and all 85 frames, the session-local
prototype retained all per-frame data and contour components but used one
reusable fill component and one reusable barb component, updating them on
frame changes. It also avoided constructing unused fill/barb components for
subsequent frames. Contour-worker configuration and sequential frame
preparation were unchanged. The run order was baseline, prototype, prototype,
baseline; an earlier prototype run that failed to apply the intended layer
class was discarded.

| Run | Lifecycle | Last contour/label collection | Timer delay p95 |
| --- | --- | ---: | ---: |
| 1 | Existing per-frame components | 21.87 s | 61.7 ms |
| 2 | Single fill and barb components | 19.29 s | 26.0 ms |
| 3 | Single fill and barb components | 20.82 s | 31.3 ms |
| 4 | Existing per-frame components | 22.03 s | 60.9 ms |

Each valid run constructed all 340 unique frame/layer line and label
collections. The second prototype run recorded 85 distinct keys in both
single-component layers, 85 successful worker-decoded five-field frames, and
no captured preparation errors. Selecting first, second, and last frames
updated both components with the corresponding keys; a short 500 ms/frame
loop advanced after that. This is not a pixel comparison or proof of
correctness during rapid switching, cancellation, eviction, or failures.
The timer-delay values are event-loop proxies, not measured input latency.
Two runs per condition and uncontrolled cache state do not establish a
reliable speedup or a production-ready lifecycle design.

### Isolated static delivery and end-to-end encodings

The benchmark prepared 85 per-hour, two-dimensional Zarr views in the session
directory, with one full-grid chunk per field and hour. The baseline uses
links to the original compressed chunks; packed and quantized chunks are
new isolated encodings of the same Float16 display data. An Express static
endpoint in the separate webpack development server served these views with
`Cache-Control: no-store`; it did not use FastAPI for their metadata or
chunks. The app retained sequential preparation and used worker decoding.
This tests local direct-file delivery of pre-materialized 2-D views, **not**
native 3-D static-store slicing, Nginx, Cloudflare or production deployment.
The proxy comparison used the existing API and did not impose the same cache
policy, so it is not a controlled origin-server benchmark.

| Run | Delivery / encoding | Chunk bytes | Last collection | Timer delay p95 |
| --- | --- | ---: | ---: | ---: |
| 1 | Static baseline Float16 | 470.17 MiB | 20.14 s | 53.8 ms |
| 2 | Static packed | 297.11 MiB | 18.84 s | 54.4 ms |
| 3 | Static quantized | 319.76 MiB | 19.42 s | 62.7 ms |
| 4 | Static baseline Float16 | 470.17 MiB | 20.73 s | 57.5 ms |
| 5 | Static quantized | 319.76 MiB | 19.81 s | 65.3 ms |
| 6 | Static packed | 297.11 MiB | 20.27 s | 56.6 ms |

Each run received 425 successful chunk responses, decoded five fields for
all 85 frames in workers, and completed 340 unique line/label collections.
No targeted preparation or decoder errors were captured. The recorded byte
totals are response bodies consumed by the worker, not proof of actual
network transfers under cached conditions. The packed run times varied by
1.42 s; the small sample and cache uncertainty preclude a confident speedup
estimate. For context, the two proxy baseline runs above finished collection
readiness in 21.87 and 22.03 s, but the differing static endpoint and cache
policies do not isolate proxy overhead.

The quantized benchmark applies the equal-input/output-dtype quantization
before publication and omits the filter from the test metadata; the filter's
decode for these candidates is a no-op. The installed Zarrita does **not**
understand genuine `numcodecs.quantize` metadata, so this is not a working
production SPC-style filtered store. The prior full-cycle error/mask checks
and sampled decoding checks still apply; browser frame counts do not prove
pixel equivalence or scientific acceptability across future cycles.

These results support further investigation of lifecycle and parallel
preparation, and validate that smaller candidates can traverse the browser's
full loading pipeline. Neither static serving alone nor smaller chunks
closed the observed gap in this local test. Before rollout, benchmark native
3-D stores and production serving under matched cache conditions, validate
encoding against source precision and contours over multiple cycles, and
test actual playback latency and visual equivalence.

## Same-RRFS contour WASM and renderer phase comparison — 18 November 2026

Two session-local WebNMAP development builds rendered the identical RRFS
2026111618 500-mb product, with all 85 frames, the same five inputs, grid,
styles, proxy, sequential rolling pipeline and eight contour workers. Both
used copies of the installed autumnplot-gl JavaScript and the same profiling
hooks. One used the installed marching-squares WASM and generated JavaScript
bindings; the other substituted the paired WASM and bindings extracted from
the public SPC REFS viewer. This is a comparison of the contour WASM builds
inside WebNMAP, **not** a comparison of the entire REFS renderer or viewer.
The WebNMAP and REFS WASM SHA-256 values were respectively
`fde4fb83b35e194bc6fc909a2f2b6aad9ef64e9399e334550d72712e0cab4767`
and `b84d05e003737a3a663f5d5e7c2b05a0e3d80243bc0cfb0aef61fe3adbcf3587`;
HTTP responses from the two test servers were checked against these hashes.

In ABBA order, the four instrumented runs showed:

| Run | WASM build | Last line/label collection | Median height `makeContours` | Median temperature `makeContours` |
| --- | --- | ---: | ---: | ---: |
| 1 | WebNMAP | 22.90 s | 171.8 ms | 175.6 ms |
| 2 | REFS | 21.94 s | 170.0 ms | 176.7 ms |
| 3 | REFS | 19.50 s | 148.4 ms | 154.7 ms |
| 4 | WebNMAP | 21.27 s | 162.0 ms | 172.2 ms |

These are elapsed worker-call times, not pure WASM CPU time: the generated
bindings may execute JavaScript and construct results. Each run recorded 85
successful five-variable worker-decoded frames, 170 distinct contour calls
and 340 unique completed line/label collections, with no captured contour,
decode or layer-preparation errors. A 32-bit signature incorporated every
returned contour level, path length and vertex coordinate before the common
grid transform. All 170 frame/layer signatures, level counts, line counts and
vertex counts matched across the four runs. Hashes can collide, so this is a
strong regression check rather than proof of bit-for-bit or pixel equivalence.
Signature generation itself added measured worker time and affects totals.

The two later runs did not change page visibility during loading; visibility
was not recorded during the first two, and their timer-delay samples showed
large outliers consistent with possible background throttling. Cache state,
other machine load, and browser behavior were not controlled. Two runs per
build do not establish a reliable WASM speed difference. In particular,
neither REFS WASM run approached the 7-second REFS-viewer result with this
same RRFS workload and WebNMAP lifecycle.

### Detailed WebNMAP renderer phases

A fifth, separately instrumented WebNMAP run measured the same RRFS cycle
and product. It completed all 340 unique collections in 21.53 s, decoded
all five fields for all 85 frames, and reported no captured relevant errors
or visibility changes while loading. This run also computed contour
signatures. The following medians are per component, not additive across
concurrently executing height and temperature layers:

| Stage | Height median | Temperature median |
| --- | ---: | ---: |
| Contour level discovery in worker | 4.2 ms | 4.1 ms |
| `makeContours` invocation | 173.6 ms | 175.3 ms |
| Worker round trip, including invocation and result transfer | 198.9 ms | 200.5 ms |
| Grid-to-geographic coordinate transform after worker | 4.4 ms | 6.5 ms |
| Line component wait for shared contour result | 203.2 ms | 206.8 ms |
| Line-data construction and collection dispatch | 2.5 ms | 4.1 ms |
| Line collection completion after dispatch, elapsed | 21.9 ms | 34.4 ms |
| Label component wait for shared contour result | 201.0 ms | 206.0 ms |
| Label placement and text-spec construction, synchronous | 4.1 ms | 8.1 ms |
| Text-collection creation, elapsed | 2.2 ms | 3.0 ms |

Height and temperature, and lines and labels for a field, overlap. Lines and
labels share the cached contour result; their wait times must **not** be
added. Text and line-collection elapsed times can include asynchronous work,
scheduling and GPU setup; the table does not measure GPU execution or paints.
The label-position medians were 271 for height and 599 for temperature.

The instrumented rolling pipeline summed 20.25 s awaiting frame preparation,
0.26 s awaiting the next already-launched frame request and 0.97 s in
browser-yield calls. These stages are sequential wall-clock spans inside the
pipeline, but data fetching/decoding overlaps preparation, so the small
explicit request wait does **not** mean disk, transfer and decoding were
free. It indicates that, in this run, they generally finished before the
pipeline needed the next frame. The first frame has different setup behavior.
Prior parallel-preparation trials reduced readiness to about 17 s, but
increased event-loop delay and did not verify cancellation or fidelity.

The clearest lead is the serial dependency on contour-bearing frame
preparation, with roughly 174–175 ms median in each overlapping contour
invocation. Label placement alone is not supported as the dominant cost in
this run. Instrumentation has not separated native contour computation from
binding callbacks and output materialization, and it cannot establish a
precise end-to-end benefit for changing the implementation. Next compare a
bounded concurrent preparation implementation against this baseline using
identical data, collection readiness, actual input latency, memory, output
equivalence, cancellation and error cases; investigate the matching
marching-squares source and its JS/WASM boundary separately. Keep every
frame and avoid assuming that more workers or static file serving alone
solves the bottleneck.

### Contour WASM-to-JavaScript boundary

The public upstream [`main.cpp`](https://github.com/tsupinie/autumnplot-gl/blob/caec7b55a6153babe2d9bf72f571fc99e9a6cb78/src/cpp/main.cpp)
for v4.1.0, also identical to upstream main at the time of this experiment,
contains five clock readings around input copying, `makeContours`, cleanup,
and constructing the JavaScript result. It constructs a separate JavaScript
array for every vertex, with additional property lookups and calls per vertex.
The installed npm package is 4.1.1; its exact C++ source revision is not
established. Its binary did, however, issue five clock calls per contour
invocation and its observed callback counts were consistent with that source.

In an isolated browser build, the installed WASM's clock import and JavaScript
binding callbacks were instrumented while loading the same 85-frame RRFS
500-mb product and cycle. Across 170 height and temperature contour calls
there were 5,062,475 vertices and exactly 5,062,475 calls creating arrays
from memory views; the instrumented binding also recorded 10,201,232 property
gets and 20,402,820 method invocations. These counts include calls other than
per-vertex result construction. Counters on every callback increased overhead,
so those timings are not a production baseline.

A second run retained only the five clock captures and existing contour
signature instrumentation, not the per-callback counters. All 85 frames,
170 contour results, 170 line collections and 170 label collections were
recorded; the page was visible at the end. Median elapsed time per contour
call was 164.5 ms, of which the intervals corresponding to upstream native
contouring and JavaScript result packing were 69.6 ms and 79.4 ms respectively.
This attribution assumes the installed binary's clock sites match the public
source; the observed five-call pattern supports but does not prove that match.
The intervals are worker elapsed times, not additive end-to-end wall time:
height and temperature run concurrently and system scheduling can affect them.
Cache state and visibility changes during this run were not controlled.

The actionable target is a bulk, packed contour result at the WASM boundary,
rather than an array and multiple cross-boundary calls per vertex, with an
adapter compatible with existing line and label consumers. A session-only
prototype needs a matching Emscripten build and a pinned, license-compatible
source version; `em++` was unavailable in the current environment. No faster
implementation has yet been built, no output equivalence has been established
for one, and this result does not predict the eventual loop speedup. Evaluate
such a prototype against the existing full-loop readiness, responsiveness,
memory and fidelity checks before adopting it; do not patch generated files
inside `node_modules` or fork the whole renderer as a shortcut.

### Packed contour prototype

After Emscripten became available, an isolated prototype was built from the
MIT-licensed upstream v4.1.0 C++ sources at commit
`caec7b55a6153babe2d9bf72f571fc99e9a6cb78` with Emscripten 4.0.9. Only
the result-packing portion was changed: contour values, path offsets, and
coordinates are returned in three copied typed arrays. An adapter reconstructs
the existing nested contour representation. The installed 4.1.1 binary is
the baseline, not a rebuild of v4.1.0; compiler and source differences are
therefore confounders.

The session-only prototype was run on cycle `2026111618`, all F000–F084
frames, the same RRFS 500-mb product, and eight contour workers. The browser
remained visible throughout each reported load. Timings are from the
instrumented map-load-start marker through the last contour line or label
collection completion:

| Renderer variant | Readiness, seconds | Median contour call, ms | Median worker round trip, ms |
| --- | ---: | ---: | ---: |
| Installed baseline | 21.10, 21.17 | 171.6, 168.3 | 195.3, 193.0 |
| Packed output, worker reconstructs nested arrays | 17.36, 17.65 | 72.8, 72.9 | 150.8, 152.3 |
| Packed output transferred to main thread, which reconstructs and transforms | 15.64 | 67.3 | 136.7 |

These are exploratory sequential runs, not a randomized controlled benchmark;
cache state, system load, and the many other browser tabs were not controlled.
All runs recorded 85 frame additions and 170 line plus 170 label collections.
For each packed variant, the 170 height/temperature level, path-count,
vertex-count and 32-bit coordinate-hash signatures matched the earlier
installed baseline; hashes can collide. The transfer variant still performed
the worker-side reconstruction for diagnostic hashing, so it was not a clean
measurement of an uninstrumented build.

In 144 small synthetic cases the packed WASM, reconstructed into nested
arrays, matched the installed WASM exactly using recursive `Object.is` on
values and vertices. These covered Float16 and Float32, three grid sizes,
wave/constant/masked/saddle inputs, both `quad_as_tri` settings, and ordinary,
empty, and out-of-range explicit levels. They do not prove equivalence for all
grids, real-world fields, or rendering results. In the transferred-output
prototype, first, second, last and forward-loop frame selection worked in a
limited after-load smoke test.

The single instrumented runs with a 50 ms main-thread timer had p95 extra
delay of 53.2 ms for the installed baseline, 84.5 ms for the worker-unpack
prototype, and 65.6 ms for the transferred-output prototype. Timer delay is
not a direct measure of input latency, and these single samples cannot
establish a responsiveness regression or improvement. Memory numbers from
the browser's coarse `performance.memory` sampling were not suitable for
isolating these runs.

Neither prototype is enabled in the application. Before shipping, establish
a maintainable integration in the extensions package without replacing the
entire renderer, preserve the upstream license and pin/reconcile the source
revision, test additional grids and contour options, errors and cancellation,
and verify visual output, memory, and actual interaction latency in repeated
full-loop comparisons. The prototype source and build remain in the session
workspace; no installed dependency was modified.
