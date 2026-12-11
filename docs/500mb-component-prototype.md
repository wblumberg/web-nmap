# 500-mb component preparation prototype

This opt-in path prepares independent pieces of a product as their own fields
arrive. A slow field or contour calculation does not hold up ready work from
other components or admitted forecast hours. The timeline still publishes
complete frames in forecast-hour order.

Supported products:

- RRFS/RRFS84: **500-mb Heights / Temperature / Winds / RH ≥70%**
- SPC REFS: **500-mb Mean Heights / Temperature / Winds / Wind Speed**

## Follow-up: disabling the prototype is faster

The subsequent exports ending `21-07-02-909Z` (RRFS) and `21-07-33-125Z`
(SPC REFS) confirm the original pipeline was selected. Setting
`webnmap.componentPipeline` to `off` disables it: only the exact value `on`
enables the prototype. Both new loads have complete traces, all expected frames,
HTTP 200 for all data requests, and no recorded load errors/fallbacks.

| Measurement | Prototype on | Prototype off |
| --- | ---: | ---: |
| RRFS, 85 frames | 14.502 s | **9.893 s** |
| SPC REFS, 60 frames | 16.307 s | **4.987 s** |
| RRFS first frame | 0.556 s | 0.625 s |
| SPC REFS first frame | 0.502 s | 0.303 s |

Off reduces full-loop time by 31.8% for RRFS and 69.4% for REFS in these
captures. For each product, the cycle, frame count, compressed field payload,
contour vertex count and export CPU/GPU estimates match its prototype-on run.
The prototypes genuinely start components early, but their overall throughput
is worse. Leave the prototype disabled as the current performance choice.

### A bottleneck introduced by this implementation

The two-fetch limit changed meaning when jobs changed from frames to fields:

- The original REFS path runs two frame decode jobs. Each worker starts all
  four variables with `Promise.all`, allowing up to eight field requests to
  overlap. It returns one result per frame: 60 worker-result messages.
- The prototype runs two single-field jobs, allowing at most two field requests
  at once, and returns 240 worker-result messages. The scheduler waits for each
  result to pass through the main thread before dispatching the replacement.
- Increasing the component scheduler's fetch limit alone would queue more jobs
  behind the same two single-job decode workers. It would not restore the old
  concurrency inside each worker.

This is a code-established reduction in effective field-fetch concurrency and
batching, not a limitation inherent to dependency-based component preparation.
The captures do not isolate the exact cost of each change, but support this
as a substantial implementation bottleneck. REFS's two-field slot occupancy
alone requires at least 14.23 s in the prototype (sum of field-job durations
divided by two), close to the 16.31 s load.

In the faster REFS off run, the median individual chunk request is actually
longer: 56 ms versus 29 ms. The loop still finishes much sooner because many
more requests overlap and results are batched. One full frame's median
fetch/decode/handoff is 103.5 ms off versus 115.5 ms for just one field on.
These durations describe different job sizes and should not be treated as a
per-field codec comparison.

REFS worker-result delivery falls from 26.5 to 2 ms median, and line-worker
result delivery from 51.5 to 6 ms. Contour kernel time changes modestly, from
59 to 51 ms median. These are client timing observations, not evidence that
the prototype-off path uses a faster contour algorithm. Neither decoded-cache
reuse nor a smaller final GPU working set explains this pair: the stream reports
zero decoded cached frames and export GPU/CPU figures are identical. Fresh
backend request samples exist for both captures, and no REFS chunk response IDs
are shared across the on/off runs. Browser/OS cache state is not fully measured.

### RRFS changes more than the pipeline switch

Turning the prototype off also restores RRFS's configured **frame bundles**:
85 data requests replace 425 individual field requests. Field payload remains
302,820,701 bytes; bundle envelopes add 337,015 bytes. Its original preparation
setting is **four concurrent frame preparations**, with five buffered items;
the prototype instead has a three-frame total admission window.

RRFS contour kernel median is effectively unchanged (75 ms on, 74 ms off).
Contour round-trip time grows from 88 to 139.5 ms while full-loop time improves:
individual task latency and total timeline throughput are different quantities.
The RRFS comparison therefore cannot assign its 4.61 s improvement to bundling,
preparation depth, batching or field scheduling separately.

### What the next revision should preserve

Retain the existing two frame-fetch jobs and each worker's concurrent variable
requests. Add incremental per-field notifications from those jobs so the main
thread can start dependent components before the final frame result arrives.
Keep the existing bundle choice and preparation-depth controls independent of
the component experiment. Continue using the current contour/geometry pools
and ordered complete-frame publication.

This would test early component preparation while preserving the batching and
I/O concurrency that the first prototype lost. Do not start by adding more
workers or changing the REFS GPU cache: the faster off run retains the same
60-frame GPU footprint. A CPU profile could still explain the remaining
message-delivery delays, but the concurrency change is already visible in code.

These are sequential captures, not repeated alternating A/B trials. The
observed timings are conclusive for these runs; the exact causal speedup from
each scheduling choice remains unmeasured. Full metrics, configuration events
and input hashes are in [the on/off comparison](benchmarks/500mb-components-ab-20261119.json).

## First real-data captures — 19 November 2026

The user supplied exports ending `20-57-59-428Z` (RRFS) and `20-58-32-212Z`
(SPC REFS). Both confirm `component-fields` delivery, two field-fetch slots,
the three-frame window, packed contours, renderer sharing and two line workers.
They contain complete load traces, HTTP 200 for every data chunk, no recorded
load errors/fallbacks, and ordered publication of every requested frame.
The browser reports visible with no recorded visibility transitions. Smoothing
did not run in either capture.

| Measurement | RRFS | SPC REFS |
| --- | ---: | ---: |
| Cycle and leads | 2026111812, F0–F84 | 2026111706, F1–F60 |
| Complete frames | 85 | 60 |
| First frame from map-load start | 0.556 s | 0.502 s |
| Full-loop readiness | **14.502 s** | **16.307 s** |
| Compressed chunk response bytes | 288.79 MiB | 183.51 MiB |
| Data chunk requests | 425 | 240 |
| Median complete chunk request | 23 ms | 29 ms |
| Median field fetch/decode/handoff | 62 ms | 115.5 ms |
| Median contour kernel | 75 ms | 59 ms |
| Median Zarr result message delivery | 3 ms | 26.5 ms |
| Median line result message delivery | 10 ms | 51.5 ms |
| GPU estimate at export | 82.6 MiB / 8 frames | 619.0 MiB / 60 frames |
| CPU typed arrays at export | 1548.3 MiB | 1117.7 MiB |

The RRFS run finishes sooner despite loading more frames and more bytes. This
supports the user's impression; comparing two products does not isolate the
prototype's speedup.

### The dependency scheduling works

Height preparation starts before all fields arrive in **85/85 RRFS frames**
and **60/60 REFS frames**, with median head starts of 130 ms and 141 ms.
Temperature also starts early in every frame. In RRFS, the next frame starts
component preparation before the previous frame finishes in **51 of 84 adjacent
frame pairs**. For example, F1 height starts at 345 ms after load start while
F0's height/temperature components are still preparing until 547/552 ms.

REFS shows no adjacent-frame preparation overlap by that same definition:
its next frame's inputs become available after the prior frame finishes its
components. Fetching can still overlap preparation. This points to a next
investigation of field delivery/handoff and fetch priority, rather than proof
that the scheduler waits at a frame barrier.

### REFS has different costs

REFS computes contours faster and produces fewer contour vertices (1,737,726
versus 5,213,567). Line-kernel median time is 3 ms versus RRFS's 6 ms, with
negligible queue time in both runs. Its longer component elapsed times therefore
cannot be explained by more expensive contour/line kernels alone.

Both Zarr and line workers show substantially larger result-delivery delays
in REFS. Small cached metadata response bodies also take longer to consume.
These indicate client scheduling/handoff pressure, not simply a slow server;
the trace does not identify the exact main-thread, worker scheduling, garbage
collection or GPU cause. A CPU profile is needed to attribute those delays.

The products differ: REFS uses wind-speed shading and Float32 heights; RRFS
uses RH shading and Float16 heights with packed temperature/winds/RH storage.
REFS retains all 60 frames on the GPU, while RRFS's existing GPU ring retains
eight. Testing equivalent GPU residency limits and profiling setup/handoff are
reasonable follow-ups, not established explanations of the timing difference.

### Comparison with earlier RRFS results

The earlier optimized individual-chunk capture took 66.718 s for the same RRFS
cycle, 85 frames, 302,820,701 compressed chunk bytes and 5,213,567 contour
vertices. The new capture takes 14.502 s with those same workload totals.
However, median browser-observed complete chunk requests also fell from
1064.7 ms to 23 ms, and contour kernel timings changed substantially. This is
an encouraging historical result, not a controlled estimate of scheduling's
contribution. Neither newly supplied file is a prototype-off control.

The next comparison should toggle the prototype on the same RRFS cycle, using
individual delivery and smoothing off in both runs, as described below. It
should preserve map view, visibility, cache policy and renderer settings.

Metrics and input SHA-256 hashes are recorded in
[the comparison artifact](benchmarks/500mb-components-20261119.json). Metrics are
restricted to each export's latest load; the REFS export also includes leftover
RRFS events outside that interval. Metadata metrics include cache replays and
are not additional proof of network requests. Byte totals measure consumed
response bodies, not independently verified physical traffic. Memory figures
are estimates at export rather than total browser memory or high-water marks.

HRRR and other products keep the existing loading path. Existing plots, contour
intervals, labels, colors, wind units, grid-relative winds, sampling and stacking
are built with the same component functions in both paths.

## Run the prototype

Use the updated frontend build or development server, open the browser console,
and run:

```js
localStorage.setItem('webnmap.componentPipeline', 'on');
location.reload();
```

Select one supported product and load its forecast loop normally. Export Map
Diagnostics after loading. No backend restart, re-ingest or dataset conversion
is required for this change.

Restore the existing path with:

```js
localStorage.removeItem('webnmap.componentPipeline');
location.reload();
```

## What runs independently

| Component | Inputs | Output prepared |
| --- | --- | --- |
| Height | Height | Contour lines and labels sharing a contour result |
| Temperature | Temperature | Contour lines and labels sharing a contour result |
| Shading | RH for RRFS; U and V for SPC REFS | RH or wind-speed fill |
| Wind | U and V | Barbs |

The initial load admits at most **three unpublished frames**, including frames
currently being fetched, prepared, held for ordered publication or committed.
A shared fetch queue allows **two field-fetch/decode jobs** at once. Each field
is requested once per frame, even when more than one component needs it. The
existing two Zarr decode workers handle those single-field jobs.

When a field finishes, its fetch slot is released immediately. Components whose
dependencies are complete start staging independently on the mounted map. The
existing contour and line pools take the next ready job as workers become free,
including jobs from a later frame. A pending contour does not occupy a fetch
slot. The initial frame uses this same component path, without waiting for a
whole-frame template to be constructed.

Final Autumnplot setup and WebGL uploads remain on the main thread. This
prototype changes scheduling and field delivery; it does not fuse the Zarr and
contour kernels into one worker or move MapLibre rendering into workers.

The component layers are mounted in their fixed stacking order before fetching.
Prepared components remain hidden until all required components and the sampler
for that frame are ready. A complete later frame waits for earlier frames before
publication. Finished work can continue within the three-frame window during
that wait; the window intentionally stops further admission when full.

The frame window bounds pending work by count, not by a hard total byte budget.
GPU staging can temporarily exceed the normal residency target. The existing
RRFS GPU ring and local CPU restoration cache still apply when renderer
optimizations are enabled; CPU retention of the complete loop is unchanged.
Live-update additions and restoration use the existing whole-frame methods.

On error or clear, new work stops, active callbacks drain, and unpublished
staged resources are discarded. Already committed frames are managed by the
existing layer lifecycle. There is no silent retry of the entire experiment
through the old pipeline.

## Transport and experiment settings

The prototype always uses **individual field requests**, overriding the RRFS
frame-bundle setting for this load. Current bundles buffer the complete response
before decoding; they cannot expose early-arriving fields. The selected direct
API origin, if configured for RRFS, still applies.

The prototype's two field jobs differ from the control's two concurrent
whole-frame jobs, each of which can request several variables. This is a bounded
scheduling prototype, not a comparison with identical HTTP concurrency.

Smoothing and renderer optimization settings are honored in both paths. For a
comparison focused on scheduling, use individual requests in both runs and
disable the separate RRFS smoothing experiment in both:

```js
localStorage.setItem('webnmap.zarrFrameBundles', 'off');
localStorage.setItem('webnmap.rrfs500ContourFwhmKm', '0');
```

Run the control with `webnmap.componentPipeline` absent, then the prototype with
it set to `on`, reloading between runs. Keep the same cycle, hours, map extent,
zoom, visibility, renderer settings and browser-cache policy. Repeat alternating
runs if delivery conditions vary. Keep startup/first-frame time, full-loop time,
and playback behavior separate. Remove these keys afterward to restore defaults.

## Reading diagnostics

- `zarr-delivery-config.mode = component-fields` verifies actual path selection.
- `component-pipeline-start` includes the product's dependencies and scheduling
  limits. `component-pipeline-complete` records the finished load; errors emit
  `component-pipeline-error`.
- `component-field-ready` identifies each decoded variable and its fetch/decode
  elapsed time, including pool waiting.
- `component-start` and `component-ready` show component staging by frame. A
  later frame's start before an earlier frame's completion demonstrates overlap.
- `component-frame-published` records complete ordered publication and time
  since frame admission.
- `zarr-frame-ready` now appears once per single-field fetch in this mode;
  inspect its `variables` and `workerRequests`, rather than counting these as
  complete product frames.
- `frame-added` with `componentPipeline: true` measures final commit, after
  component setup. Its near-zero `layerSetupMs` does not mean contour/geometry
  work vanished; those times appear in component and existing renderer events.
- Existing contour, smoothing, line geometry, request and memory events remain
  available. Overlapping elapsed durations must not be summed as load wall time.

Scheduling and layer tests exercise slow dependencies, cross-frame progress,
shared U/V fetching, ordered publication, pending-frame limits, setup failure,
cancellation and GPU restoration. These establish behavior, not an end-to-end
browser speedup. A real-data browser comparison is still required.

Implementation: [pipeline](../frontend/src/services/componentFramePipeline.js),
[product plan](../frontend/src/domain/dataProducts/dynamicalUpperAir.js),
[SPC REFS recipe](../frontend/src/domain/dataProducts/spcRefs.js),
[layer staging](../frontend/src/domain/layerBuilder.js), and
[controller integration](../frontend/src/controllers/appController.js).
