# Stored model contours

GEFS (`DYNAMICAL_GEFS050`), GFS (`DYNAMICAL_GFS`), and ECMWF ENS
(`DYNAMICAL_IFS_ENS`) support the experimental **500-mb Height Spaghetti**
product under their existing model entries. No separate contour data source
needs to be selected.

| Height | Color |
| --- | --- |
| 5880 m | Red |
| 5760 m | Green |
| 5520 m | Blue |

Every available ensemble member is contoured separately. The ensemble mean
is computed from the height fields before contour extraction, using the same
minimum member coverage as the gridded mean. Mean lines are thicker and labeled
with height values only (`5880`, `5760`, `5520`). Labels follow the local contour
direction, remain upright as the map rotates, and use Autumnplot-GL's spacing,
zoom thinning and font renderer. Members are not labeled. GFS contributes its
deterministic field with the same numeric labeling.

## Ingest and retry behavior

The three production recipes in `settings/field_recipes/dynamical_org/operational/`
enable `stored_contours: ["height_500hpa"]`. Other models and preview recipes
are unchanged. [ContourPy](https://contourpy.readthedocs.io/en/latest/usage.html)
extracts paths directly, using its serial algorithm and separate line output;
this path does not call Matplotlib. Missing cells are masked, including cells
touching a missing corner. There is no smoothing, extrapolation or invented
contour where a member or level has no crossing.

New stores archive `_contour_height_500hpa`, a full-precision float32 input
with time/member/latitude/longitude dimensions. It is excluded from the public
product list and display packing. This adds one member height field per lead
to disk usage, bounded by the existing ingest output-size guard. Extraction
loads one lead at a time. Geographic coordinates come from the selected native
regular lon/lat grid; projected and dateline-crossing grids are rejected by
this initial product.

After each Zarr publication, member and mean contours are written to
TimescaleDB/PostGIS. A ready-frame record and all member/level geometries
commit in one transaction, including valid frames with no contour crossings.
Signatures and a transaction lock make retries safe. A DB failure leaves the
immutable grid store available and causes ingest to fail for retry; it does
not silently mark contours ready. The next ingest attempt reuses the grid
and retries contour publication.

Existing immutable Zarr stores are not rewritten when this option is enabled.
They lack archived member inputs and require an explicit upstream backfill.
Explicit backfills are marked in DB metadata as upstream reconstructions,
not inputs archived with the original gridded publication. Other forecast hours
become selectable as they are ingested or backfilled. On December 3, the installed
hourly cron jobs were verified to use these three production recipes. ECMWF ENS
2026120312 had automatic contour publications in both its ingest log and the DB;
the GEFS/GFS frames present at that check were upstream backfills. Enabling a
recipe does not retroactively populate older immutable stores.

Apply `backend/data_access/postgres/migrations/018_model_contours.sql` before
enabling the recipes. It creates `model_contours` and `model_contour_frames`,
partitioned by initialization time, with 48-hour retention targets and six-hour
chunks. Actual removal follows TimescaleDB policy scheduling. Product identities,
contour values and metadata allow future variables without new per-level tables.
Processor dependencies are recorded in `environments/python/model_ingest.yaml` and
`dynamical.yml`. The migration and dependencies were installed locally during
implementation; restart FastAPI and reload the rebuilt frontend to expose the
new source capabilities.

Retry a store that contains archived member inputs:

```bash
python -m backend.ingest_pipelines.forecasts.model_contours --store /path/to/published.zarr
```

Explicitly backfill selected hours of an old run, reading only its 500-mb
height inputs from the pinned upstream cycle:

```bash
python -m backend.ingest_pipelines.forecasts.model_contours \
  --config settings/field_recipes/dynamical_org/operational/gefs050_conus.yaml \
  --cycle 2026120312 --lead-hours 0 6 12
```

## Catalog and rendering

The normal source catalog advertises `contour_products.height_500hpa`.
The test dataProduct selects `transport: "stored_contours"`; selector, timeline,
loader and renderer dispatch internally. The existing gridded products continue
to use their ordinary transport.

The normal cycles and forecast-hours routes accept
`contour_product=height_500hpa` and query ready frames in TimescaleDB. Thus a
published grid hour does not imply its contours have been stored. Geometry is
retrieved by exact source, run, product and forecast hour:

```text
/api/v1/catalog/DYNAMICAL_GEFS050/cycles?contour_product=height_500hpa
/api/v1/catalog/DYNAMICAL_GEFS050/cycles/2026120312/fhrs?contour_product=height_500hpa
/api/v1/geometries/DYNAMICAL_GEFS050/contours?cycle=2026120312&fhr=0&contour_product=height_500hpa
```

Missing hours return 404; an ingested hour with no crossings returns a ready
empty FeatureCollection. No nearest-run substitution is made. The browser
draws stored geometry and labels, with a bounded resident frame window.

### Loop preparation and memory

The product uses the extensions' `createSpaghettiPlot` and `GeometryComponent`.
Before diagnostics or frame caching, fetched lon/lat tuples are packed into
Float64 coordinate buffers. This preserves every coordinate without retaining
the expanded JSON object graph. `PackedLineString` is an internal geometry
representation; the public API still returns normal GeoJSON. The geometry
worker expands compact inputs and uses the existing polyline algorithm. The
fallback without the worker pool also supports compact paths.

Two frames may prepare concurrently, with ordered publication and the existing
three-frame fetch/preparation buffer. Geometry and path labels share identical
shader programs and font atlas textures per WebGL context. Each collection owns
its vertices and tangent attributes; shared resources are released only after
the final owning collection is removed. Label tangents remain specific to each
frame even when text shader programs are shared.

Playback restoration is also limited to two active frames per source, with a
moving look-ahead window of at most six future frames. A newer seek discards
obsolete queued requests; work already uploading finishes safely. The line
worker pool admits a bounded queue and waits for capacity instead of rejecting
valid frames with a backpressure error. Fully resident frames bypass restoration
and eviction scans. `docs/benchmarks/radar-contour-playback-20261203.json` records
a real-map stress check with 150 rapid seeks and direction changes under a
deliberately small GPU budget, with no restoration errors or additional fetches.

The contour product uses an estimated 192 MiB GPU residency budget and a
64 MiB local coordinate-buffer cache. It no longer imposes an additional
eight-frame limit: small frames that fit the byte budget remain ready for
immediate display. If GPU resources must be evicted, cached coordinates support
rebuilding without another geometry request. Inputs evicted from the local
cache can be fetched again. These budgets measure retained arrays and estimated
GPU allocations, not total browser RSS, driver overhead or other loaded sources.

The 42-frame ECMWF ENS 2026120312 renderer benchmark contains about 2.35 million
coordinates (46 MB of uncompressed GeoJSON). In local Firefox, initial loading
fell from about 17.8 seconds to 7.6 seconds; median forward/reverse frame changes
fell from 267/329 ms to about 25/20 ms. The baseline made 75 additional requests
during stepping; the revised loop made none. All 42 frames fit the byte budget,
using about 183 MiB of estimated GPU storage and 36 MiB of local coordinate
buffers. This is a renderer/controller benchmark over local DB-derived files,
not an end-to-end production or Safari timing. See
`docs/benchmarks/model-contour-loop-20261203.json` for results and scope.

### Larger-loop delivery revision

The 85-frame ECMWF test exposed additional API delivery work. The contour
endpoint now requests PostGIS geometry as JSON text, preserving its seven-digit
coordinate output without building and serializing a Python coordinate graph.
JSON assembly and Brotli/gzip compression run off the serving event loop at
interactive compression quality. The route supplies its encoding and
`Vary: Accept-Encoding`; the global compression middleware excludes this route
to avoid repeating high-compression work. Normal GeoJSON and exact-run lookup
semantics remain the API contract.

`GeometryComponent` supports opt-in `thin_lines` for solid one-pixel members.
It uploads two projected endpoints per segment rather than the expanded
wide-line join/extrusion buffers. Paths remain disconnected, every input point
is retained, and mean/deterministic lines continue using the existing wide-line
renderer. The spaghetti product enables this option through the same geometry
helper. Other geometry products retain their configured rendering options.

In a local controlled 85-frame API comparison, the original path took 39.4 s
and the revised path 2.9 s, with identical decoded GeoJSON byte counts. A separate
real Firefox/MapLibre run through the revised API loaded and prepared all 85
frames in 20.5 s, including explicit per-frame rendering. All 85 GPU frames fit
the budget at about 81 MiB; forward and reverse stepping had 16 ms median
latency and required no additional fetches. The 64 MiB CPU cache evicted six
inputs, preserving its limit. These are local measurements, not production
network or Safari timings. The API requires a restart/reload for the delivery
changes. Full scope and results are in
`docs/benchmarks/loop-wrap-contour-delivery-20261203.json`.

## Validation

`backend/api/tests/test_model_contours.py` covers analytic member/mean paths,
missing data, source restrictions, archived inputs and exact API selection.
`test_model_contours_db.py` is opt-in with `WEBNMAP_TEST_DB=1`; it creates and
drops an isolated schema to verify PostGIS storage, idempotency, ready-empty
frames, atomic replacement and the database cycle inventory.

`frontend/src/__tests__/modelContours.test.js` checks styling, labels and
capability filtering. `pathContourLabels.test.js` checks path placement, tangent
attributes and disposal. `frontend/scripts/model-contours-smoke.browser.js`
renders a DB-derived GEFS fixture with WebGL and actual font glyphs. Its report
checks visible red/green/blue pixels, a rendered-label pixel difference,
rotated projection rendering and resource cleanup. Build with the adjacent
Webpack configuration and serve `fixture.json` and
`/static/font/Trebuchet MS/0-255.pbf` alongside its output. The numeric-label
revision report is `docs/benchmarks/model-contour-labels-20261203.json`.

`model-contours-loop.browser.js`, built with its adjacent Webpack configuration,
loads DB-derived `frames.json` and `frame-N.json` fixtures from a local test
server. It exercises the app's progressive controller, worker pool, byte budgets,
forward/reverse stepping, forced eviction/local restoration and cleanup. Serving
the app's pinned MapLibre script and opening with `?map=1` adds a real map,
globe/Mercator projection checks, bearing and pitch. Font glyphs must be served
at the same path as the single-frame smoke check.
