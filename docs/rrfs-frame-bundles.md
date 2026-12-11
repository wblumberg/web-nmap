# RRFS frame delivery experiment

RRFS **500-mb Heights / Temperature / Winds / RH** now requests each frame's
five existing compressed chunks together. An 85-frame loop uses **85 bundle
requests instead of 425 individual chunk requests**, plus the usual catalog
requests. The native grid, published encodings, smoothing, contours and wind
values are unchanged. No new ingest or Zarr conversion is needed.

This targets request overhead observed in the remote renderer A/B test. It
does not reduce the compressed field payload (288.8 MiB in that test), and an
end-to-end speedup needs to be measured over the user's connection. The first
remote result below did not show a speedup.

## First remote result — November 18, evening EST

Export `web-nmap-diagnostics-2026-11-19T02-39-43-292Z.json` used bundles
successfully for all 85 RRFS 2026111812 frames. All responses returned HTTP 200,
with no fallback or errors. The trace is complete and records no visibility
changes. The earlier optimized individual-delivery export is
`web-nmap-diagnostics-2026-11-19T01-12-07-659Z.json`. Both use the same native
grid, smoothing off, two-frame preparation, two contour and two line workers,
and the eight-frame GPU cache. Contour output is identical in vertex count
(5,213,567). This is a historical comparison, not a contemporaneous paired A/B;
connection conditions may have changed.

| Measurement | Individual chunks | Frame bundles |
| --- | ---: | ---: |
| Full-loop readiness | 66.72 s | 75.36 s |
| First-frame readiness from load start | 5.16 s | 4.66 s |
| Physical data requests | 425 | 85 |
| Logical chunks | 425 | 425 |
| Compressed field payload | 288.8 MiB | 288.8 MiB |
| Median decoded-frame fetch | 1.43 s | 1.64 s |
| Median contour computation | 151.4 ms | 148.8 ms |

The bundle run is **8.64 s (13.0%) longer**. Bundling reduced requests but did
not establish an end-to-end improvement in this capture. The envelope adds only
337,015 bytes across the entire loop (0.11%). All 302,820,701 compressed payload
bytes match the previous run's total.

Delivery remains the dominant elapsed path: decoded-frame fetch intervals cover
74.05 s of the 75.36 s load. With two fetch slots, their measured occupancy alone
requires at least 73.24 s. Median bundle request time is 1.542 s: 709 ms until
headers and 812 ms reading the body (these separate medians need not add).
Unpacking takes 0.2 ms and decoding all five fields takes 73.7 ms per bundle at
the median, with cold-start decode outliers of 1.71/0.99 s for the first two
frames. The two line workers have median queue time zero, 3.35 ms compute and
1.0 ms main-thread upload/setup. All 85 backend request IDs are matched: median
application duration is 3.62 ms, median application TTFB 2.96 ms. Backend response
completion does not mean that bytes have reached the remote browser.

Delivery varies considerably within the run: ten-frame sections near F20 have
median bundle request time 2.50 s, while F60–F79 sections are about 0.99 s.
The export cannot separate port-forwarding, dev-server proxy buffering/queues,
or raw link bandwidth. Effective payload throughput over the whole load is
32.1 Mbps; that is not a measured network capacity ceiling. At that effective
rate, transferring 288.8 MiB takes about 75 s. Three seconds would require about
808 Mbps of useful payload throughput or substantially fewer payload bytes.

This result motivated the direct-origin comparison below, bypassing the
frontend `/api` proxy for the same bundled bytes. These
measurements do not support adding contour workers or expecting static serving
of individual Zarr chunks to eliminate the current delay. Keep this result
separate from the earlier renderer A/B: fewer requests alone have not solved
remote delivery. Reproducible metrics and input hashes are in
[`rrfs-frame-bundle-20261118.json`](benchmarks/rrfs-frame-bundle-20261118.json).

## Direct API result — November 18, evening EST

Export `web-nmap-diagnostics-2026-11-19T02-58-56-181Z.json` confirms successful
bypass: all 85 bundle requests report actual origin `http://localhost:8000`,
HTTP 200 and no fallback. The load trace is complete, the browser remains
visible, and renderer, contour, preparation, cycle and payload settings match.

| Measurement | Individual chunks | Proxied bundles | Direct API bundles |
| --- | ---: | ---: | ---: |
| Full-loop readiness | 66.72 s | 75.36 s | 65.53 s |
| First-frame readiness from load start | 5.16 s | 4.66 s | 2.90 s |
| Data requests | 425 | 85 | 85 |
| Compressed payload | 288.8 MiB | 288.8 MiB | 288.8 MiB |

The direct run is 9.83 s (13.0%) shorter than the proxied bundle run, but only
1.19 s (1.8%) shorter than the earlier optimized individual-chunk run. Different
capture times and variable transfer conditions prevent assigning the whole
9.83 s difference to proxy removal. This has not established a major speedup
over the starting remote case.

Decoded-frame fetch intervals cover **64.32 s of 65.53 s**. Their occupancy
requires at least 63.63 s with the current two slots. Median bundle fetch is
1.284 s (323 ms to headers, 993 ms body read; medians do not add). All 85 backend
request IDs match; backend duration is 3.51 ms median, unpack 0.2 ms, decoding
all five fields 73.2 ms, and contour compute 150.4 ms. Line-worker median queue
time remains zero. Effective whole-load payload throughput is 37.0 Mbps, not
an independent network-capacity measurement. These observations support
stopping further proxy/static routing changes as the main optimization target.
They do not establish why forwarding/delivery has this effective rate.

### Largest remaining payload: winds

The actual published chunks for all 85 frames contain:

| Field | Compressed MiB |
| --- | ---: |
| Height | 14.16 |
| Temperature | 32.78 |
| U wind | 96.33 |
| V wind | 93.19 |
| Relative humidity | 52.33 |

U/V account for 65.6% of the payload. The RRFS 500-mb recipe uses winds for
barbs and point sampling; its fill is RH, not wind magnitude. The installed
renderer uses `thin_fac=256` and the app's `maxZoom=7`, which select native wind
samples every four points in each direction: 450 by 265 samples instead of
1799 by 1059. The application downloads the full wind arrays before this
existing thinning operation.

An in-memory measurement over all 170 U/V chunks used those exact packed
integer samples and the unchanged Blosc/Zstd6/byte codec, checking integer-exact
round trips. This reduces wind payload from **189.53 MiB to 17.98 MiB**, making
the combined five-field display payload **117.24 MiB**, a **59.4% reduction**.
Height, temperature and RH stay on their full native grids. This is a sizing
result, not an implemented product or a measured browser timing. An integration
must preserve the existing barb positions, density tiers and grid rotations,
avoid thinning the prepared wind samples a second time, and handle density or
maximum-zoom changes. Full native wind sampling/diagnostics must remain accurate
through a separate on-demand path; the sampled barb field cannot replace them.
Full native stores remain unchanged.

A separate lossless full-grid Zstd6/bit-shuffle measurement on all U/V chunks
saves just **6.71 MiB** across the loop, about **2.3% of total payload**. Every
candidate decoded byte-for-byte to the original integer grid. This is too small
to explain or solve the desired speed improvement. Current temperatures/winds
are already Int16 at 0.1-unit increments and RH is Uint8; simply enabling integer
storage again would not reduce this existing payload.

The next material implementation target is product-specific delivery of the
wind inputs already used by the barb renderer, with native wind data retained
for interrogation and other diagnostics. This remains separate from the
original local computation problem: remote delivery dominates these captures,
while a fully local browser load can expose a different bottleneck.

Metrics, input hashes and sizing details:
[`rrfs-direct-api-20261118.json`](benchmarks/rrfs-direct-api-20261118.json).

## Bypass the frontend proxy

Direct data delivery is opt-in because the backend's forwarded port can differ
between browser computers. It applies only to the RRFS/RRFS84 500-mb experiment.
The default continues to use the frontend origin.

1. Forward the desktop's FastAPI port **8000** to your browser computer in
   addition to the frontend port 5173. If you map it to a different local port,
   use that port in the URL below. `localhost` means the computer running your
   browser. Restart FastAPI to apply CORS changes (unless auto-reload already
   did so), then reload the frontend.
2. Run this in the WebNMAP browser console:

   ```js
   localStorage.removeItem('webnmap.zarrFrameBundles');
   localStorage.setItem('webnmap.zarrDirectOrigin', 'http://localhost:8000');
   location.reload();
   ```

3. Load the same RRFS 500-mb cycle/hours with the tab visible, wait for completion,
   and export Map Diagnostics JSON. Keep renderer, lookahead, smoothing, map view
   and browser cache settings the same as the proxy run.

For a proxy control run, keep bundling enabled and clear only the direct origin:

```js
localStorage.removeItem('webnmap.zarrDirectOrigin');
location.reload();
```

The export's `zarr-delivery-config` and `zarr-frame-ready` events now report
`frontendOrigin`, `transportOrigin`, and `frontendProxyBypassed`. Direct data
requests should report `http://localhost:8000` (or your mapped port),
`frontendProxyBypassed: true`, and `workerRequests[].origin` matching the backend.
There should still be 85 successful bundle requests and 425 logical chunks.
Unsupported bundles fall back to individual chunks **on the selected backend
origin**. Direct connection/worker errors are recorded and are not retried
through the frontend proxy, so a broken port forward cannot masquerade as a
successful bypass. Network/CORS errors appear as `zarr-frame-bundle-error`.

Catalog calls, backend diagnostics polling, basemap assets and worker/WASM
downloads still use the frontend. This experiment bypasses its proxy for the
gridded forecast data. The origin setting also applies when bundling is disabled,
but keep bundling enabled in both proxy/direct runs to change just one variable.

FastAPI allows `http://localhost:5173` and `http://127.0.0.1:5173` by default and
exposes request IDs, server timings, compression and bundle headers to the
browser. If your frontend uses another origin, set `WEBNMAP_CORS_ORIGINS` in the
backend process environment to additional exact origins, separated by commas
(for example, `http://localhost:5174`), and restart FastAPI. An HTTPS frontend
requires an HTTPS backend origin. Enter an origin only, with no `/api` path,
credentials, query or fragment. These settings require no data conversion.

## Compare individual chunks and bundles

Restart FastAPI if it does not reload Python changes automatically, then reload
the frontend. Use the same cycle, forecast hours, map view, browser computer and
connection for both runs. Keep WebNMAP in the visible active tab. Keep renderer,
smoothing and lookahead settings the same. Leave renderer optimizations enabled
so this comparison measures delivery alone. Keep `webnmap.zarrDirectOrigin`
the same in both runs; the separate procedure above compares proxy versus direct.

1. Select individual delivery in the browser console:

   ```js
   localStorage.setItem('webnmap.zarrFrameBundles', 'off');
   location.reload();
   ```

   Load RRFS 500 mb F0–F84, wait for completion, export Map Diagnostics JSON.

2. Enable the new default:

   ```js
   localStorage.removeItem('webnmap.zarrFrameBundles');
   location.reload();
   ```

   Repeat the same load and export. Send both files with which used bundles.

The switch is independent of `webnmap.rendererOptimizations`. Bundles default
on only for RRFS/RRFS84's `dynamical_suite_upper_air_500hpa_grid`. Other products
retain individual delivery. Use the same browser cache policy for both runs;
disabling cache in DevTools requires keeping DevTools open during both.
Reloading clears the application's decoded frame cache.

## Diagnostic accounting

- `zarr-delivery-config` records requested delivery; each `zarr-frame-ready`
  records actual `deliveryMode`, `frameBundle` timings and any fallback.
- Both events record `frontendOrigin`, `transportOrigin`, and
  `frontendProxyBypassed`; each worker request records its actual `origin`.
- `frameBundle` contains field/logical chunk counts, compressed payload and
  envelope bytes, fetch/header/body times, unpack time and decoding elapsed time.
- `workerRequests` contains one entry per physical HTTP request. Bundles have
  `isBundle: true`, `isChunk: true`, `requestKind: 'frame-bundle'`;
  `responseBytes` includes the envelope, `chunkPayloadBytes` excludes it.
  Request IDs link to backend diagnostics. There are no metadata HTTP requests
  for fields decoded from a bundle.
- Per-field `bundleChunkCount: 1` is logical, not another HTTP request.
  `chunkRequestCount` is zero. `postBundleBodyMs` measures field readiness
  after the response body arrives.
- Server timing preserves `bundle-plan`, `bundle-read`, `bundle-pack` and the
  enclosing `app` duration. Frame and field timings overlap; do not add them
  to infer wall time.

Unsupported endpoints/layouts (HTTP 404/405/501) fall back to individual chunks
and record `zarr-frame-bundle-fallback` and `frameBundleFallback`. Failed probes
are counted once. Verify **85 successful bundles, no fallback, 425 logical
chunks** before interpreting a full-loop comparison. Malformed or mismatched
bundles, network failures and other HTTP errors are reported without silently
retrying every field through the main thread.

## Endpoint and storage

`GET /api/v1/zarr/{source}/{cycle}/frame/{fhr}?variables=field1,field2,...`

Every field resolves against the exact cycle and lead, including same-cycle
feeds with different cadences. V1 requires Zarr v2 with one full spatial chunk
per time step, `(1, ny, nx)`; other layouts use the existing fallback.

The `application/vnd.webnmap.frame-bundle` response contains four-byte magic
`WNFB`, a uint32 little-endian UTF-8 JSON header length, the JSON header, then
concatenated original compressed chunks. Header version 1 includes source,
cycle, lead, payload size and ordered fields. Each field includes virtual 2-D
`.zarray`/`.zattrs`, chunk key, payload-relative offset and length. Limits are
16 fields, a 1 MiB header and a 128 MiB response.

The worker validates frame identity, expected fields, array layout and contiguous
byte ranges, then exposes an in-memory Zarr store to the existing Zarrita
decoder. CF scale/offset and missing values follow the same decoding path.
Assembly does not decode or recompress data. Additional HTTP compression is
disabled explicitly.

Responses are assembled on demand in a backend thread; this first implementation
does not publish or cache bundles on disk. Static serving of individual chunks
would still require five requests per frame. If bundling improves remote loads,
the same format can later be published as static frame files.

## Validation

Endpoint tests compare a backend-produced envelope with the browser's fixture,
verify exact lead/field resolution and reject invalid paths/layouts. Real worker
tests decode publisher-produced float16/int16/uint8 chunks and preserve physical
values and missing cells, with fallback and request-count assertions. The full
application route/middleware is covered. A local check of the actual
2026111812 store at F0/F42/F84 found all 15 compressed chunks identical to both
disk and individual HTTP delivery. These checks establish delivery correctness;
the remote full-loop timing remains the browser A/B experiment above.
