# Source catalogs and API startup

Model source registration no longer enumerates the local archive while importing
FastAPI. The five canonical models (GEFS, GFS, ECMWF ENS, HRRR and RRFS) register
from fixed metadata, including HRRR/RRFS aliases. Their inventory starts empty
and populates in background work after the application lifespan yields. Optional
additional dynamical sources are discovered in that background work. Canonical
sources remain registered even on a machine with no local stores.

`backend/api/services/source_startup.py` warms inventories in the bounded
background inventory executor and installs filesystem watchers in a thread.
Watcher setup receives the serving event loop explicitly, preserving safe
thread-to-loop notifications. Shutdown owns and joins a watcher even when it
finishes starting after its startup task is cancelled. Initialization errors are
logged, and request-driven inventory refresh remains available.

`ForecastModelSource` caches compact records for immutable published stores.
A directory change still enumerates its store names and stats their manifests,
but only new or replaced manifests are parsed. Removed stores leave the cache.
Records retain routing, grids, units and availability; they discard full ingest
recipes and product provenance. Full recipes remain on disk.

On the local archive on December 3, metadata registration took about 1.4 ms
with no manifest reads. A cold scan took about 4.0 seconds and read 6,859
manifests (407 MB of JSON); compact inventory records serialized to 33 MB.
Rechecking the same archive after directory invalidation took 0.22 seconds
with no manifest reparsing. These are cached-filesystem measurements of the
current implementation, not end-to-end server startup timings or process RSS
measurements. See `docs/benchmarks/model-source-startup-20261203.json`.

The API can serve unrelated requests while initialization runs. A first request
for a particular model can still wait for that model's cold inventory. Threads
share CPU, filesystem bandwidth and the Python process, so this change does not
provide the isolation or persistent catalog of a separate service.

## Proposed persistent availability catalog

Use the PostgreSQL database already running TimescaleDB to store model store and
field availability. Ordinary indexed PostgreSQL tables fit this metadata; model
grids should remain in Zarr and contour geometry in its existing database tables.
This catalog has not yet been implemented.

The ingest publisher should register a store only after its atomic filesystem
publication succeeds. A store record needs its canonical source and native feed,
initialization, lead time or times, relative store path, grid identity, manifest
fingerprint, product units, unavailable hours and expected forecast hours. The
record must preserve exact cycle/field routing and native subhourly lead times.
Use idempotent updates and a per-source revision so multiple API workers can
load or refresh one small inventory snapshot without scanning directories.

A separate catalog worker should reconcile preexisting stores, missed ingest
updates, replacement and retention deletions. It must retain the existing
record until a replacement is ready, avoid marking a transiently unavailable
filesystem as empty, and retry a database update that fails after a store has
been published. Database notifications can trigger API refresh, with revision
polling to recover missed notifications. Watchdog alone cannot supply durable
availability or recover events missed while it was stopped.

Roll out with a backfill and parity checks against filesystem inventories,
including source aliases, fractional leads, per-field missing hours and expired
stores. Then switch the model catalog and exact path resolver to the database.
Keep filesystem reconciliation in the worker rather than reintroducing a full
archive scan on API startup or an HTTP request. Contour availability already
comes from `model_contour_frames`; gridded model availability currently remains
file backed.
