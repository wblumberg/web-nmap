# What this directory does:

For the current API layout and its relationship to ingest/storage, start with
[the backend architecture guide](../ARCHITECTURE.md). The notes below predate
parts of the reorganization and include historical transport/prototype details.

This directory contains the scripts needed by FastAPI to serve data and metadata to the frontend.

## Binary data delivery

Protocol Buffers are mounted at `/api/v1/gridded/{source_id}/field` and
`/api/v1/gridded/{source_id}/forecast`. Request `Accept: application/x-protobuf`;
the browser data client already sends this header. The response is a
`wxdata.GridResponse` from `proto/wxdata.proto`. The analysis/forecast stream
routes send length-prefixed protobuf frames, and database point clients also
request protobuf. JSON remains available through content negotiation.

Sources advertising `zarr_transport: true` use the compressed Zarr proxy instead.
That path serves already-compressed chunks without re-encoding whole fields on
the server. It is the default for current imagery and model sources; there is
no additional protobuf activation step for them. Protobuf responses preserve
NaN samples, use little-endian array bytes, and vary HTTP cache entries and
validators by the requested representation.

For verified Cloudflare sign-ins and attributed Product Generation exports, see
[user accounts](../../docs/user-accounts.md). Map procedures remain browser-local.

## Inventory scheduling and diagnostics

Filesystem and raster sources now keep one complete inventory snapshot per
source per API process. Latest-time, windowed-time, path resolution and status
queries share it; query limits no longer replace the full path index. Snapshot
construction and timestamp indexing run in the bounded inventory thread pool
(`WEBNMAP_INVENTORY_WORKERS=4`, plus two background status workers). Concurrent
cold requests join one refresh, and cancelling a caller does not cancel work
that other clients need. Database sources retain their async APIs; manifest
forecast sources retain their directory-signature inventory and field filters.

MRMS and GOES sources apply ready-publication, replacement, move and removal
events to their sorted snapshots incrementally. Events arriving during a cold
scan or another update are coalesced and replayed before the updater finishes.
Only the changed files are parsed/statted; existing records are reused, and
late arrivals retain chronological ordering. Minute-key collisions preserve
full-scan path resolution. Failed updates keep the last complete index, retain
pending events, and back off for five seconds.

While a source has an active watcher, directory changes no longer force a
full scan on every publication. `WEBNMAP_INVENTORY_RECONCILE_SECONDS=300`
controls fallback full reconciliation of changed directories, recovering missed
notifications. Explicit invalidation still forces a rebuild. Sources without
an active watcher retain immediate off-loop directory-signature validation.
Other filesystem sources, including SFCOA revision ranking, retain full-scan
invalidation. Raster reconciliation enumerates with `os.scandir`, sorts filename
strings and allocates Paths only for accepted records.

Warm status checks use the current snapshot immediately;
`WEBNMAP_INVENTORY_SNAPSHOT_SECONDS=30` controls background validation. Unchanged
directories do not trigger full rescans. Mutable stores whose changes do not
affect their parent must explicitly invalidate the source inventory. Running
filesystem operations cannot be stopped by cancelling their awaiter; timeouts
do not add threads.

`GET /api/v1/catalog/status` returns its last completed status snapshot while
refreshing. `refresh=true` requests a background status refresh with the same
immediate-return behavior. Cold responses have `checked_at=null` and empty
`sources`; `refreshing`, `snapshot_age_seconds`, and `refresh_error` describe
status state. Each filesystem row also reports `inventory_snapshot` freshness
and any inventory error. The frontend polls every second while pending, then
resumes its normal 60-second interval.

Grid-info resolves the requested/latest key without a redundant general
inventory lookup. Zarr grid-descriptor reads run off the API loop and share a
bounded 128-entry cache, coalescing reads for the same store. Store path,
metadata-file signatures and a five-minute TTL control reuse; rewritten root
metadata and newly published store paths invalidate it. The explicit-variable
fallback retains its existing behavior.

Map Diagnostics exports `inventory_snapshots` hit/scan counts and freshness,
`inventory_scans` scan/queue durations, `grid_metadata_cache` counters, and
per-process `event_loop` scheduling delays. A watchdog thread samples Python
stacks when a 250-ms heartbeat is overdue by 100 ms. It retains 24 samples,
up to three per episode, with at most eight threads and twelve frames per
thread. The Backend tab displays the captured stacks; exports include them.
Only filenames, line numbers and function names are captured, with no locals
or source text. A C extension holding the GIL may prevent sampling; missing
samples do not establish that the loop was healthy. Sampling gaps are recorded.

`garbage_collection` records cyclic-GC counts by generation, total/max pause
milliseconds and up to 64 collections lasting at least 10 ms. Each slow event
has start/end epoch timestamps, duration, generation, collector thread and the
active inventory source/operation when known. Collection callbacks are installed
and removed with the event-loop monitor; automatic GC policy is unchanged.
The Backend tab displays GC pauses and incremental-event counts. Correlate event
timestamps with loop stalls; the maximum GC value covers the monitored process
lifetime. No heap traversal or object-value capture is performed.

The [local MRMS inventory benchmark](../../docs/benchmarks/inventory-snapshots-20261130.json)
indexed about 12,600 stores once in 373 ms; thirty concurrent warm catalog
queries completed together in 1.8 ms and thirty warm status queries in 0.3 ms.
This is a filesystem microbenchmark, not an end-to-end Cloudflare load result.
The [raster indexing benchmark](../../docs/benchmarks/raster-incremental-20261130.json)
uses a separate temporary 12,600-entry fixture. Incremental publication/removal
completed in 10.2/6.0 ms with one initial scan. Peak Python allocation during full
scanner runs decreased from 13.2 to 8.0 MB. Timed full scans and separate tracemalloc
measurements are retained in the artifact; neither establishes a production
GC-pause or map-load improvement.

Backend changes require restarting Uvicorn; reload/rebuild the frontend to show
new diagnostics.

# What the directory structure is:

The directory structure is as follows:

- `ambp/` a prototype AutumnPlot Meteorological Binary Protocol (AMBP) to help transport data from the backend to the frontend (has been superceded by using ProtocolBuffers)
- `docs/` various documentation of the API
- `readers/` various readers for the files that exist on disk that can be served.  The individual readers will return information such as:
    - The grid information needed by AutumnPlot to plot the data via a base.py GridInfo object.
    - A GriddedResult object (compressed by a ProtocolBuffer) if it's a gridded dataset that needs to be returned.
    - A PointResult object (currently using GeoJSON) if it's a point-type dataset that is being returned.
    - A GeometryResult object (currently using GeoJSON framework) if it's a geometry-type dataset that is being returned.
    - A list of the forecast hours (valid times)
- `routers/` various endpoints for the API.  This includes queries about:
    - The data source catalog via `catalog.py`.  These endpoints tell the frontend what data sources are available, metadata about each data source, what times these data are valid for, and information about their grid (if true).
    - Data events (such as new data has arrive) via `events.py`.  This endpoint has not been tested yet.
    - Gridded datasets via `gridded.py`.  This endpoint has been tested rather extensively.
    - Geometric data via `geometries.py`.  This endpoint has not been tested yet.
    - Point data via `points_db.py`.  This endpoint has not been tested yet.
    - Lightning data via `lightning.py`.  This endpoint should be consolidated into the point data type.
    - Time matching help via `timematch,py`.  This endpoint has not been tested and currently its role is occupied by code on the frontend.
- `services/` includes some various services the API provides, such as interacting with a SQL database for observations and caching the grids that get served.
    - Access Alerts in the TimescaleDB SQL service via `alerts_sql.py`
    - Create a cache of the gridded datasets using `grid_cache.py`
    - Access Point-type data in the TimescaleDB SQL service via `points_sql.py`
- `sources/` is a directory where all of the data sources in the catalog are specified (where they are found, how they are read, what their name is, any other descriptive information)
    - Within `registry.py` are a number of data sources (some active, some inactive) for testing.  Included is a filename glob, source_id, source_type, data_catagory, etc.
    - Other `.py` files are individual data sources not added to the primary registry.  Some of these are those that I have added.  
    - If custom data sources need a custom reader, we need to write that and put it in the `readers/` directory.
- `utils/` provides some other various utilities to quantize the data types (lat, lon, delta encodes) to encode the data before being sent.  Not all of these are currently being used.

# What are any extra files?

within the main directory are the following extra files:

`main.py` - runs the API and is run when uvicorn is run.
`metrics.py` - code to compute metrics about API responsiveness, etc.
`watcher.py` - code to run the watchdog that monitors the data directories and the TimescaleDB for new data.

