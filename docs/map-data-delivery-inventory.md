# Map creation and data delivery inventory

Reviewed against the working tree on 19 November 2026. This includes uncommitted
prototype code. “Enabled” below describes checked-in/working-tree defaults;
browser localStorage, source catalog settings, available datasets, and the
running server version can change the path actually used. Timing results are
from existing repository reports, not a new benchmark or live deployment audit.

Subsequent prototype: [500-mb component preparation](500mb-component-prototype.md)
adds an opt-in path for RRFS/RRFS84 and SPC REFS. Independent components start
when their fields arrive and progress across a bounded frame window; complete
frames still publish in order. The baseline/default paths below remain available.

## Data flow

```mermaid
flowchart TD
    A[Upstream forecasts, analyses, satellite and radar] --> B[Ingest and product generation]
    B --> C[Local compressed Zarr stores and manifests]
    C --> D[FastAPI catalog: sources, grids, cycles, fields and leads]
    C --> E[FastAPI Zarr proxy: metadata and compressed chunks]
    C --> F[Optional frame bundle: several unchanged chunks in one response]
    D --> G[App controller: product, times and grid selection]
    G --> H[Data client chooses transport from source settings]
    E --> H
    F --> H
    H --> I[Bounded frame fetching and decoding]
    I --> J[Product preparation: fields, diagnostics and smoothing]
    J --> K[Contours, labels, fills and wind geometry]
    K --> L[Autumnplot MultiPlotLayers on a MapLibre map]
    L --> M[Playback, sampling, GPU eviction and restoration]
    N[Database points and vector geometry endpoints] --> H
```

The app does not build every weather display into map tiles. MapLibre supplies
the map and basemap; Autumnplot supplies weather plots using grids, fields and
WebGL resources. Product definitions select input variables and build the
desired combination of plots. Later frames append to existing MultiPlotLayers;
the first frame can become visible before the whole loop finishes loading.

Primary orchestration: [appController.js](../frontend/src/controllers/appController.js),
[dataClient.js](../frontend/src/services/api/dataClient.js),
[gridFactory.js](../frontend/src/domain/gridFactory.js), and
[layerBuilder.js](../frontend/src/domain/layerBuilder.js).

## 1. Storage, precision and payload reduction

Several independent choices affect size: spatial coverage/resolution, numeric
representation, compression codec/settings, and which fields are published.

| Mechanism | Present behavior and scope |
| --- | --- |
| Float16 storage | Default display policy for many forecast/analysis fields; reduces bytes per element and often improves compression. Float32 remains for known precision/range exceptions. |
| CF integer packing | New model publications default to `packed-v1`: selected temperature/dewpoint and U/V components use Int16 at 0.1-unit increments; RH uses Uint8 at 1-percentage-point increments. Physical values are `stored * scale_factor + add_offset`. |
| Field-specific exceptions | Probabilities, spreads and unrelated diagnostics retain their existing policy. Heights remain Float16. Small concentrations/mixing ratios and other explicit holds retain Float32. SfcOA keeps its Float16 policy rather than adopting model integer packing. |
| Scaled pressure | Float16 hPa backing avoids overflowing Float16 with Pa values; metadata retains physical Pa units with scale 100. Some display fields use a lazy multiplier rather than a full physical-value buffer. |
| Compression tuning | Model display policies generally use Blosc/Zstd6 with byte shuffle; some probability/lapse-rate fields use bit shuffle. Older/unconfigured stores and other ingest paths can use different codecs/settings. |
| One time per chunk | Model publisher uses `(1, ny, nx)` chunks: one full spatial field for one time. This enables unchanged compressed-byte delivery and avoids decompressing unwanted forecast times. |
| Spatial/product selection | Regional forecast recipes select geographic coverage and outputs before publication. This is separate from numeric precision. |
| Selected imagery reduction | Current GOES ingest strides C02 by two in each dimension; C08/C13 use stride one. MRMS rotation tracks use 2×2 maximum aggregation; other MRMS products retain native resolution. |
| MRMS precision guard | Checks every finite value against a product-specific error limit; uses Float16 only if that limit holds, otherwise keeps Float32. |

Integer packing is lossy: maximum storage rounding is half the increment before
any later Float16 plotting conversion. Compression itself is lossless relative
to those encoded values. Smoothing is another operation entirely.

The current GOES converter preserves upstream packed Int16 with scale/offset
and Blosc/Zstd5/bit shuffle. Do not infer every existing GOES store's encoding
from older comments about Uint8: the readers also support earlier stores.

New defaults do not retroactively rewrite existing model cycles. Publication
preserves immutable URLs, validates ranges/fill collisions, and stages output
before publishing. Consequently old Float32/Float16 stores and new packed stores
can coexist. SfcOA and MRMS also use revision-aware identities.

Sources: [encoding activation](encoding-activation.md),
[display policy](../backend/ingest_pipelines/display_encoding.py),
[model storage encoding](../backend/ingest_pipelines/forecasts/dynamical/storage_encoding.py),
[GOES converter](../backend/ingest_pipelines/imagery/goes/run.py),
[MRMS converter](../backend/ingest_pipelines/imagery/mrms/run.py), and
[MRMS catalog](../backend/weather_definitions/mrms.py).

## 2. FastAPI delivery and frame bundles

The normal Zarr path delivers compressed bytes from local stores. The browser
uses Zarrita to interpret metadata and decode chunks. This avoids the old
server-decode → protobuf-serialize → browser-decode chain for opted-in sources.

Forecast URLs expose a virtual 2-D store per cycle/lead:
`/api/v1/zarr/{source}/{cycle}/fhr/{fhr}/...`. The proxy resolves the correct
time index and synthesizes 2-D metadata. With time chunks of one, it serves the
original compressed chunk. Larger time chunks require decoding, slicing and,
where applicable, recompression. Sparse missing chunks and supported Zarr v3
layouts have compatibility handling; unchanged-byte delivery is not universal.

Chunks generally advertise one-hour HTTP caching; metadata advertises five
minutes. Zarr routes are excluded from Brotli middleware so already compressed
chunks and bundles are not compressed a second time. This is an application
proxy, with source/lead resolution and metadata adaptation, rather than a
separate tile server or universal static file service.

The frame-bundle prototype adds
`/api/v1/zarr/{source}/{cycle}/frame/{fhr}?variables=...`:

- One response contains metadata and the original compressed chunks for a
  frame's requested variables. It does not recompress or reduce the fields.
- Its `WNFB` envelope has a versioned JSON header and concatenated payload.
  The worker exposes it as an in-memory Zarr store to the existing decoder.
- V1 supports Zarr v2 with one full spatial chunk per time step, at most 16
  fields, a 1 MiB header and a 128 MiB complete response.
- Bundles are assembled on demand in a backend thread. They are not currently
  prepublished static files or a persistent bundle cache.
- Default use is limited to RRFS/RRFS84's 500-mb Heights / Temperature / Winds /
  RH product. Other products still request individual chunks.
- Unsupported endpoint/layout responses (404/405/501) fall back to individual
  chunks. Malformed envelopes, network failures and other errors are surfaced.
- An opt-in direct backend origin bypasses the frontend development proxy for
  the same eligible data requests; it still uses FastAPI. Catalog/basemap calls
  continue through the frontend origin.

The proven reduction is in HTTP **requests**, not a measured count of TCP
connections. HTTP connections can carry multiple requests.

Sources: [Zarr proxy](../backend/api/routers/zarr_proxy.py),
[bundle endpoint](../backend/api/routers/zarr_frame_bundle.py),
[browser bundle decoder](../frontend/src/services/decoding/frameBundle.js), and
[bundle experiment/results](rrfs-frame-bundles.md).

## 3. Cache inventory

| Cache | Contents, scope and limits |
| --- | --- |
| Browser HTTP cache | Responses subject to HTTP headers and browser/DevTools policy; separate from application caches. |
| IndexedDB | GOES compressed chunk responses, keyed by URL. Configured budget 768 MiB, TTL 24 hours, least-recently-used eviction. Metadata and usage records are separate from large chunk bodies. Writes run asynchronously after a download. |
| General decoded Zarr cache | In-memory LRU with a 64 MiB field-storage budget (reduced December 3). Explicitly disabled for GOES, MRMS, canonical dynamical HRRR/RRFS and SPC REFS, whose layer ownership/restoration paths differ. Other sources may use it. |
| Grid cache | Reuses Autumnplot grid objects keyed by geometry, including projection parameters. Separate from decoded field data. |
| Zarr metadata caches | Worker cache capped at 128 entries; main-thread forecast metadata cache capped at 256. Forecast metadata URLs collapse the lead segment to reuse identical metadata within a cycle. Analysis metadata stays frame-specific. |
| Model local CPU frame cache | Model products now retain at most 96 MiB of decoded input buffers per source segment (December 3). Old inputs are evicted and requested again if needed. This replaces the RRFS 500-mb cache that retained every selected hour. Resident renderer arrays and in-progress work are separate. |
| Contour results | Weak ownership by immutable scalar field and contour options; line/label consumers can share results. Reusable while owner fields remain alive. |
| GPU frame window | Gridded model products default to a 768 MiB estimated budget per source segment without a fixed frame cap, including component and per-file loading paths. GOES targets 1536 MiB and 64 frames; MRMS targets 128 MiB and four frames. Upload lookahead is also limited by measured texture size. These are per-source estimates, not a global memory limit; active/restoring/in-flight resources, other sources and driver allocations add to usage. |
| Shared renderer resources | Compatible barbs share atlas, geometry, rotations and shaders. Wind-value textures remain frame-specific. |
| Other transport caches | Browser protobuf grids allow 96 MiB and point/profile results 32 MiB (December 3). Together with decoded Zarr, these three limits total 192 MiB, previously 832 MiB. They exclude rendered frames and browser/worker memory. The backend protobuf response cache is separate. |

IndexedDB is therefore not the application's general decoded-grid cache, nor
the RRFS bundle cache. Bundle fetches currently bypass the worker's individual
chunk persistence path. localStorage holds experiment/settings values and is
not the large binary cache.

As of December 3, shrinking a source's selected window keeps at most four
spare frames outside it. Hidden tabs pause animation preparation and defer live
updates, keeping only the latest loop's worth of SSE payloads. Visibility resumes
the bounded queue on the same mutation queue as source edits. In-progress work
can finish after hiding the tab. This policy does not pause a visible page
merely because its user has stopped interacting with it.

The idle-memory audit found missing MRMS GPU limits and large cache/retention
allowances, but did not reproduce Safari's reload. Firefox's synthetic renderer
check passed 40 repeated raster/fill/barb replacement cycles with stable live
allocations (two reusable grid buffers; no remaining textures/programs/shaders
after each cycle). This does not establish total browser memory use or validate
a long-running Safari session. The `release_cpu_after_upload` option passed by
raster products is not implemented by the installed Autumnplot version;
resident rasters still retain CPU data, so the frame window matters for both
CPU and GPU memory. Follow-up model investigation found that only RRFS 500 mb
had a GPU window and that its CPU inputs were unbounded. Model paths now use
the limits above and release template/initial sampler references that could
otherwise keep the first frame reachable after eviction. These are per-segment
budgets, not a total browser/process memory limit.

The [85-frame synthetic browser check](benchmarks/model-memory-window-20261203.json)
uses a 32×32 grid and deliberately small cache limits. It verifies bounded
storage throughout loading, visible first/middle/last frames after restoration,
correct sampler values and removal of frame-owned GPU allocations. Only the
two shared grid buffers remain after removal. This verifies the lifecycle,
not full-resolution model performance or Safari's memory threshold. Rebuild
the check with `webpack --config scripts/model-memory-smoke.webpack.cjs` from
`frontend/` and serve `/tmp/webnmap-model-memory/` with a page containing a
canvas and `smoke.js`; results appear in `window.modelMemoryReport`.

Sources: [imagery source settings](../backend/api/sources/imagery.py),
[worker cache implementation](../frontend/src/workers/zarrDecode.worker.js),
[Zarr client](../frontend/src/services/api/zarrClient.js),
[layer lifecycle](../frontend/src/domain/layerBuilder.js), and
[renderer resource guide](rrfs-renderer-optimizations.md).

## 4. Workers, WebAssembly and browser preparation

| Work | Implementation and current scope |
| --- | --- |
| Fetch/decompress/convert Zarr | Two lazy decode workers. Source catalog settings opt sources in; GOES, MRMS, SfcOA, canonical HRRR/RRFS and SPC REFS enable workers. Other source definitions can use main-thread decoding. |
| Contour computation | Two lazy packed contour workers by default. Bulk WASM output travels as three transferable typed arrays rather than millions of per-vertex binding calls and nested-array copies. An upstream contour path remains for comparison/fallback. |
| Line geometry | Two dedicated workers by default, configurable from one to four. Transfer owned geometry buffers; main thread still constructs/uploads WebGL collections. |
| Grid diagnostics | A bounded worker using WASM for derived fields such as advection, divergence, vorticity, deformation and frontogenesis. Requested products can calculate these in the browser. |
| Smoothing | Float16 binomial/Gaussian WASM kernels with JavaScript fallback for general smoothing. The RRFS contour experiment runs its smoothing inside the contour worker. |
| Lightning age frames | Separate worker fetches/decodes point protobufs and prepares typed columns for age/polarity rendering across frame windows. |

Workers improve responsiveness and overlap, but do not eliminate allocation,
queueing, transfer or startup costs. The Zarr worker copies codec-owned output
into owned buffers before transfer so it does not detach reusable codec memory.
Main-thread field construction, some product expressions/preparation, contour
unpacking and coordinate transformation, and WebGL work still exist.

Packed integers decode to physical Float16 plotting values. Cached integer-to-
half lookup tables and direct half-bit writes reduce polyfill overhead and avoid
an intermediate full Float32 array. `preserveNativeDtype` keeps unpacked native
arrays where possible; it does not keep CF-packed integer codes unscaled.

Frame fetching uses a rolling pipeline with backpressure, rather than starting
every frame at once. Defaults are two concurrent frame fetches with worker
decoding, four otherwise, and three buffered items / 128 MiB of settled-buffer
accounting. Already in-flight work can overshoot those buffer thresholds.

The first frame prepares alone. DYNAMICAL_RRFS and SPC_REFS default to a
two-frame preparation window, with ordered publication; other IDs default to
one, including DYNAMICAL_RRFS84 in the present helper. This overlaps preparation
with fetching without presenting frames out of order. Pipeline buffer limits
do not bound all retained CPU arrays, WASM memory or GPU resources.

Sources: [decode pool](../frontend/src/services/zarrDecodeWorkerClient.js),
[rolling pipeline](../frontend/src/services/rollingFramePipeline.js),
[preparation defaults](../frontend/src/services/framePreparation.js),
[packed integer decoder](../frontend/src/services/decoding/packedZarr.js),
[extensions](../frontend/external/autumnplot-gl-extensions/src/PackedContours.js), and
[grid diagnostics guide](grid-diagnostics-wasm.md).

## 5. Rendering and visual experiments

Shared barb resources, dedicated line workers, resource disposal and actual
renderer-readiness waits are implemented. RRFS 500-mb GPU eviction retains
the full timeline in CPU memory, restoring evicted frames locally. Contour
results remain reusable; line/text collections may need rebuilding.

There is also a default-on RRFS/RRFS84 500-mb contour smoothing experiment:
12 km requested Gaussian-equivalent FWHM, using the binomial kernel for height
and temperature contour inputs. On the cited native grid that is six passes
per axis. Lines/labels share the result; source fields, sampling and other
display components retain their original inputs. This changes contour
appearance and adds filtering cost. It must be controlled separately when
comparing delivery, encoding or renderer experiments.

For raster products, releasing CPU arrays after GPU upload avoids retaining
both forms unnecessarily. GOES uses its compressed cache and bounded GPU
window to support restoration. This differs from retaining all RRFS inputs.

Live update handling also exists: server-sent events announce data arrivals,
and rolling frame lifecycle logic adds new frames, removes expired ones and
evicts transport-cache entries when frames cease to be referenced.

## 6. Older paths and prototype leftovers

- **Grid protobuf remains executable.** `dataClient` chooses Zarr for sources
  advertising `zarr_transport`; other sources use the existing grid protobuf/
  JSON functions. Backend grid endpoints and length-prefixed, individually
  gzip-compressed protobuf frame streams still exist.
- **Point protobuf remains a separate active use.** Database point observations,
  including lightning, use it. The grid delivery change does not imply replacing
  point protobufs.
- **AMBP is earlier prototype code.** The small decoder files such as
  `decoding/main.js` and `decoding/grid.js` do not appear on the current data-client
  import path. Do not confuse that `main.js` with the application entry point.
- **Offline contour extraction utilities remain.** Their presence does not mean
  ordinary Zarr products arrive as precomputed server contours.
- **Older comments/docs mix generations.** Examples include descriptions of
  universal Float32 output, Uint8 GOES ingest, or a single streaming connection
  where the active Zarr branch now uses a rolling request pool. Follow imports,
  catalog flags and runtime diagnostics before relying on these comments.
- **Paths have been reorganized.** Current implementations primarily live under
  `backend/ingest_pipelines`, `backend/data_access/postgres`, `backend/weather_definitions`, and `settings`;
  many older ingest/processing files are compatibility entry points or redirects.

## 7. What the recorded experiments establish

These are different datasets/environments and must not be combined into one
speedup claim. See the linked reports for conditions and limitations.

| Experiment | Recorded result | Interpretation |
| --- | --- | --- |
| RRFS 700-mb isolated encoding publication | Five fields over 85 hours: 1435.35 → 352.94 MiB, 75.41% fewer compressed field bytes. | Substantial storage/payload reduction. Historical selected profile used Float16 temperature; current general `packed-v1` temperature policy differs. |
| Packed vs upstream contours, isolated rendered loop | 27.418 → 25.045 s. | Demonstrated compute/transfer improvement in that environment, not a prediction for remote delivery. |
| RRFS renderer A/B, November 18 | 65.40 → 66.72 s; barb setup median 78.0 → 3.2 ms; GPU estimate 1313.4 → 82.6 MiB. | Strong resource/setup benefit; no full-load speedup in that pair. CPU arrays remained about 1.5 GiB. |
| Same RRFS product, proxied bundles | 425 → 85 data requests; 66.72 → 75.36 s; unchanged 288.8 MiB compressed fields. | Fewer requests did not establish a full-loop improvement. Historical comparison, not simultaneous paired A/B. |
| Direct API bundles | 65.53 s; unchanged payload; decode-frame fetch intervals cover 64.32 s. | Bypass worked; little difference from the earlier individual path. Does not isolate the physical network or prove proxy removal caused the timing difference. |
| Exact existing barb-sample sizing | U/V payload 189.53 → 17.98 MiB; combined product 288.8 → 117.24 MiB, 59.4% smaller. | Sizing only. Product-specific wind delivery and separate full-native interrogation path are not implemented. |

The wind sizing uses the exact native sample positions already selected by the
current barb renderer: every fourth point per axis, 450×265 instead of
1799×1059. Full winds are currently downloaded before this thinning. A separate
lossless codec experiment saved only 6.71 MiB, about 2.3% of total product bytes.

Sources: [700-mb encoding benchmark](benchmarks/rrfs-700mb-encoding.md),
[contour/load history](rrfs-load-performance.md),
[renderer A/B](rrfs-renderer-optimizations.md), and
[bundles/direct delivery/wind sizing](rrfs-frame-bundles.md).

## 8. Controls and evidence for the next comparison

| localStorage key | Current default / effect |
| --- | --- |
| `webnmap.zarrFrameBundles` | Eligible RRFS 500-mb product on; `off` selects individual requests. |
| `webnmap.zarrDirectOrigin` | Unset uses frontend origin; an allowed backend origin opts eligible data into direct delivery. |
| `webnmap.packedContours` | On; `off` selects the upstream contour path and disables the dependent RRFS smoothing experiment. |
| `webnmap.rendererOptimizations` | On; `off` disables shared barbs, dedicated line pool and automatic RRFS GPU cache. |
| `webnmap.lineGeometryWorkers` | Two, valid overrides one through four. |
| `webnmap.rrfsPrepareAhead` | Two for DYNAMICAL_RRFS; `off` means one; valid overrides one through four. |
| `webnmap.spcRefsPrepareAhead` | Two for SPC_REFS, same override convention. |
| `webnmap.rrfs500ContourFwhmKm` | 12 km; `0` or `off` disables smoothing; valid widths zero through 30 km. |

Map Diagnostics records requested/actual delivery, per-request body/header
timings, worker queues/startup, decode conversion, smoothing, contour kernel and
transport, geometry readiness, publication waits, and CPU/GPU estimates.
Backend request IDs and Server-Timing help match the server portion. Memory
estimates do not measure all browser/driver overhead. Stage durations overlap
and cannot simply be added into wall time. Reported response bytes can include
cached responses and are not automatically physical network traffic.

The latest remote captures point toward reducing delivered bytes, especially
full-grid winds fetched for sparse barbs. The earlier local captures show why
contour and renderer work still matters when network delivery is cheap.
Separately, retaining all decoded RRFS frames remains a CPU-memory issue despite
the bounded GPU window. Neither more workers nor fewer requests alone resolves
these distinct costs.

A useful next measurement holds cycle, product, hours, map view, smoothing,
preparation window, visibility, worker settings and cache state constant, then
separates first-frame readiness, full-loop readiness and sustained playback.
No new performance results were generated for this inventory.
