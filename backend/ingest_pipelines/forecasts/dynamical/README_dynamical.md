# dynamical.org forecasts → local WebNMAP grids

`dynamical_forecasts.py` is a configurable processing job for dynamical.org
forecasts. It uses the supported catalog/Icechunk client, selects one cycle,
region, forecast hours, members and fields, calculates requested products, and
writes ordinary **Zarr v2** cycle stores for WebNMAP. It does not mirror the
provider's multi-year archive or expose remote Icechunk repositories to browsers.

For the expanded GEFS, IFS ENS and GFS product suites, use the
[requested-product guide](README_products.md). It includes pressure-level fields,
precipitation diagnostics, model-specific probabilities and their WebNMAP displays.
For HRRR and RRFS, including 15-minute forecasts, use the
[regional-product guide](README_regional.md). The configurations below are the
original general-purpose examples.

## Included CONUS configurations

| Configuration | Dataset | Forecast source ID |
| --- | --- | --- |
| `configs/gefs025_conus.yaml` | GEFS 10 day, 0.25° virtual | `DYNAMICAL_GEFS025` |
| `configs/gefs050_conus.yaml` | GEFS 16 day, 0.5° virtual | `DYNAMICAL_GEFS050` |
| `configs/ifs_ens_conus.yaml` | ECMWF IFS ENS 15 day, 0.25° | `DYNAMICAL_IFS_ENS` |
| `configs/aifs_ens_conus.yaml` | ECMWF AIFS ENS | `DYNAMICAL_AIFS_ENS` |
| `configs/gfs_deterministic_conus.yaml` | NOAA GFS deterministic example | `DYNAMICAL_GFS` |

The supplied GEFS link text and URL identify different datasets, so both are
explicit presets. The CONUS examples select 20–55°N, 130–60°W, leads 0–48 hours
at 6-hour intervals. Ensemble examples include temperature mean/spread/min/max,
P10/P50/P90, probability of temperature >30°C, mean MSLP and mean 10m U/V winds.
They include control and perturbed members; a `members` list can select another
population. `minimum_members` checks that the configured population exists.

The catalog currently offers only 00 UTC IFS ENS cycles for this dataset;
GEFS and AIFS ENS have different cycle schedules. The processor selects actual
available coordinates rather than assuming a common initialization schedule.

## Dedicated conda processor environment

The current catalog client needs Python 3.12+ and Zarr 3. Keep it separate from
WebNMAP's backend environment, which uses Zarr 2. The environment is named
`webnmap-model-ingest`; create it from the YAML below and select its interpreter
with `WEBNMAP_MODEL_INGEST_PYTHON`. The processor always
**writes Zarr v2**, so the backend and browser need no dynamical/GRIB codecs.

```sh
conda env create -f environments/python/model_ingest.yaml
conda activate webnmap-model-ingest
```

Run from the repository root. First inspect a plan:

```sh
python -m backend.ingest_pipelines.forecasts.dynamical.dynamical_forecasts \
  --config settings/field_recipes/dynamical_org/basic_fields/gefs050_conus.yaml --dry-run
```

`--dry-run` reads provider metadata/coordinates and builds a lazy plan. It does
not fetch field grids, calculate statistics or write output, and cannot prove
that an advertised cycle's fields have arrived.

To write a cycle locally:

```sh
python -m backend.ingest_pipelines.forecasts.dynamical.dynamical_forecasts \
  --config settings/field_recipes/dynamical_org/basic_fields/gefs050_conus.yaml \
  --cycle 2026-11-10T00:00:00Z \
  --output-root /data/store/grid/dynamical
```

Omit `--cycle` to use the configuration's `latest` selection. The job tries up
to four advertised cycles, newest first, falling back **only** when a selected
cycle lacks sufficient input coverage. Network errors, invalid requests and
conflicting configurations fail visibly. It never switches lead hours to the
nearest available step. Set `cycle_attempts` to change the bounded fallback.
Some provider `ingested_forecast_length` coordinates were NaT even on readable
cycles during testing, so publication checks the actual local input counts
instead of treating that marker as authoritative.

A full operational CONUS run can read substantial upstream data. The current
GEFS and IFS virtual chunks contain an entire global grid for one member/lead;
materialized products instead use spatial tiles spanning many leads. A small local output does **not**
guarantee small remote transfer. Start with explicit fields, leads and a region;
`max_output_gib` guards estimated output size, not network traffic or peak
memory. Dask operates on a lead at a time with the selected members and region
in each task; PMM and percentiles require those members together. Restrict Dask
worker count with `--workers` when memory is limited. The shared `webnmap` CLI
allocates up to eight workers on this machine; standalone runners default to two.

The resolved product pipeline now keeps a bounded, cycle-local cache of reused
decoded regional inputs. It defaults to 512 MiB and releases its contents at the
end of the cycle. This avoids re-fetching and re-decoding every preceding
six-hour precipitation block for each GEFS run-total hour, and reuses inputs
shared by other diagnostics and the coverage probe. Ordinary fields with no
reuse stay lazy without taking cache space. Cache entries are the original
regional input values; unit conversions, masks and ensemble reductions remain
in the existing graph. Different cycles never share this cache.

Use `--read-cache-mib 0` to disable it for comparison, or set
`WEBNMAP_DYNAMICAL_READ_CACHE_MIB` to change the per-job default. Its budget is
additional retained input memory, not an overall process memory cap. A decoded
frame larger than the budget is returned without retaining it. The completion
log reports hits, reads, evictions and peak retained MiB. Preparing a plan or
replaying already published hours does not prefetch field data.

In a local four-hour accumulation regression, source reads fell from ten to
four with identical values and missing-data behavior. A small live GEFS check
(one precipitation product, two members, F006/F012/F018/F024, two workers) took
0.848 s without caching and 0.279 s with caching, with identical products and
coverage; the cached pass retained 0.611 MiB. This sequential A/B is affected by
warm connections and backend caches and is not a full-cycle speedup estimate.
For the current 105-hour GEFS configuration, the run-total graph references
2,900 contributing input frames but only 104 distinct frames. Those selected
CONUS precipitation frames total about 246 MiB for all 31 members in Float64.

For further improvement, compare compatible materialized fields with the
virtual source: dynamical.org recommends materialized products for spatial
subsets in its [access-pattern guidance](https://dynamical.org/research/virtual-data-products/).
Their variable inventories, cycles and chunking differ, so this is not a
drop-in dataset-ID change. For example, the materialized IFS product currently
has fewer variables and daily cycles; the virtual feeds supply the other
cycles and pressure-level fields. Materialized GFS chunks span many leads;
batch or cache those native chunks rather than independently decoding them for
every output hour. Keep the existing grid, member population and diagnostic
definitions when evaluating an alternate source.

## Output and WebNMAP integration

```text
/data/store/grid/dynamical/
  dynamical_gefs050/
    2026111000.zarr/
      .zgroup, .zattrs, .zmetadata
      temperature_2m_mean/...
      temperature_2m_p90/...
      temperature_2m_member_count/...
      webnmap.json
```

Each field is `float32(time, lat, lon)`, chunked `(1, nj, ni)` and compressed
with Blosc/Zstd. This matches WebNMAP's per-forecast-hour raw-chunk transport.
The numeric time coordinate contains real forecast hours with CF
`hours since <cycle>` units. Irregular lead intervals are retained exactly.

The grid definition includes projection, CRS, `ni/nj`, lat/lon bounds, `dx/dy`
and axis orientation, both as root attributes and in `webnmap.json`. Coordinates
and their data are reordered together to increasing latitude and -180…180
longitude. The processor supports regular rectilinear latitude/longitude grids and native
HRRR/RRFS Lambert grids. Lambert coordinates, spherical Earth radius and exact
grid-point endpoints are preserved; projected subsets use the native rectangle
enclosing the geographic bbox overlap. Irregular and unsupported curvilinear
grids are rejected. No interpolation or regridding occurs. Dateline-crossing subsets must be split into two jobs.

A hidden staging directory is renamed into place only after writing and
validating coverage. A per-source filesystem lock prevents overlapping writers.
Interrupted jobs cannot expose a partial `.zarr` cycle. Existing cycles with
the same configuration are skipped; another configuration for the same cycle
is rejected. Use another `source_id` or output root to change a published
product definition. A crash can leave hidden `.processing-*` staging directories
for manual inspection/cleanup; published cycles are never overwritten. This
protects publication from process interruption, not guaranteed power-loss durability.

The backend discovers these sources from the most recent cycle's manifest at
startup. Its default root is `/data/store/grid/dynamical`, following
`WEBNMAP_DATA_ROOT` when set. `WEBNMAP_DYNAMICAL_ROOT` can override it. If the
processor writes elsewhere, set that backend variable accordingly. Restart the
backend after adding a new source; later cycles are discovered through normal
filesystem scans. The output root must be readable by the backend account.

Frontend products for the included IDs provide mean/min/max/percentile
2m temperatures, temperature spread, >30°C probability and deterministic GFS
temperature. Celsius input is converted to Fahrenheit for temperature plots;
spread uses only the scale conversion, without adding 32. Other configured
fields are available through the API; add drawing products for their desired
presentation. Rebuild the frontend to include the new product module.

## Test the data in WebNMAP

The `configs/preview/` configurations keep the same CONUS domain and output
field names but select only temperature and F006/F012. Each ensemble includes
mean, spread, min/max, P10/P50/P90 and >30°C probability. The deterministic
example writes temperature directly. Preview output is separate from operational
stores, at `/data/store/grid/dynamical-preview`.

```sh
# From the checkout root; no activation is necessary for this wrapper:
tools/launchers/run_dynamical_previews.sh --all
# Or process one model (default gefs050):
tools/launchers/run_dynamical_previews.sh aifs_ens
```

The wrapper uses the installed conda interpreter explicitly. Override
`WEBNMAP_MODEL_INGEST_PYTHON` if it is installed elsewhere,
`WEBNMAP_DYNAMICAL_PREVIEW_ROOT` for another output location,
`WEBNMAP_DYNAMICAL_WORKERS` for worker threads, or `WEBNMAP_FORECAST_CYCLE`
for an explicit ISO UTC cycle. Existing matching cycle stores are skipped.

Start the development backend (uses the project root `.env` and the backend's own
`webnmap` environment):

```sh
WEBNMAP_DYNAMICAL_PREVIEW_ROOT=/data/store/grid/dynamical-preview \
  tools/launchers/run_dynamical_preview.sh
```

The wrapper listens on 127.0.0.1:8000 and points source discovery at the preview
root. If another backend already occupies that port, stop that development
instance first or select another `WEBNMAP_API_PORT` and adjust the frontend proxy.
The existing frontend development server on port 5173 proxies to port 8000.
Reload [WebNMAP](http://localhost:5173/) after restarting the backend so it gets
the complete source list.

In WebNMAP:

1. Open the data source manager and click **+ New Source**.
2. Search for `dynamical` (or `GEFS050` for the 0.5° example).
3. Choose a model, then **2m Temperature · mean**, **spread**, a percentile, or
   the >30°C probability. Deterministic GFS has **2m Temperature**.
4. Choose the available cycle, click **LOAD**, then **APPLY**.
5. Step/loop between F006 and F012. Temperature plots are °F; spread is a °F
   difference and probability remains percent.

All five preview sources are generated locally. GEFS, AIFS and deterministic GFS
used the 2026-11-12 12 UTC cycle during setup; IFS ENS used 00 UTC. The underlying
forecast chunks were verified through the running HTTP proxy, including decoded
values, grid dimensions and forecast-hour inventories. The processor and proxy
handle the current Xarray/Zarr 3 API and the backend's Zarr 2 API separately.

## Configure statistics and additional deterministic datasets

Configuration is JSON. `dataset_id` can be any compatible dynamical catalog
forecast; `preset` is just a shortcut for the four ensemble IDs. Set
`mode: "deterministic"` and request `identity` for a dataset without an ensemble
dimension. The processor rejects attempts to silently collapse an ensemble as
a deterministic forecast. The GFS example exercises the same selection, grid,
publication and API path as the ensemble jobs.

Each output variable specifies its provider `source`, optional `input_units`
check, explicit `scale`/`offset` conversion, resulting `units`, and statistics.
For example:

```json
{
  "source": "temperature_2m",
  "input_units": "degree_Celsius",
  "units": "degree_Celsius",
  "statistics": [
    "mean", "spread", "min", "max", "pmm",
    {"type": "percentile", "q": 0.9, "name": "p90"},
    {"type": "probability_exceedance", "threshold": 30, "name": "prob_hot"},
    {"type": "probability_in_range", "lower": 0, "upper": 10, "name": "prob_0_10"},
    {"type": "member", "value": 0, "name": "control"},
    {"type": "neighborhood_probability", "threshold": 30,
     "radius_x": 2, "radius_y": 2, "time_window_steps": 3, "name": "hot_nearby"}
  ]
}
```

Statistics produce `<variable>_<name>` arrays; deterministic `identity` keeps
the variable name unchanged. Percentiles, probabilities and member selections
require explicit names so distinct requests cannot overwrite one another.
Spread is the population standard deviation (`ddof=0`). Probabilities are stored
as **0–100 percent**, with missing members excluded from the denominator and
all-missing cells left missing. A `*_member_count` field retains the original
finite-member count. `minimum_valid_fraction` masks insufficiently sampled
statistics; examples require 80% of the selected population. Publication rejects
an entire lead frame that has no grid cell meeting that requirement. This is a
coverage check, not proof that every member/cell has arrived; use 1.0 for full
population coverage at each usable cell. No missing member is treated as a
negative event.

Thresholds apply **after** configured unit conversion. Range bounds default to
inclusive lower/exclusive upper; exceedance defaults to strict `>` (`strict:
false` selects `>=`). Neighborhood radii are grid cells, and time windows are
lead **steps**, not kilometers or clock hours. Time-window requests reject
irregular lead spacing; leading frames without a full window remain NaN.
Neighborhood denominators reflect members with finite data in the neighborhood.

PMM pools the distribution over the selected region, so changing the region
changes PMM. Existing `localized_probability_matched_mean` is an approximate
surrogate and is deliberately not exposed here as a validated LPMM method.

Use `group` and scalar `selectors` for vertical fields. For example, GEFS 0.5°
pressure data can use `group: "pressure_level"`, `selectors: {"pressure_level":
500}` and source `geopotential_height`. For the original processing path, put
fields from different groups in separate jobs/source IDs. With `resolve_inputs:
true`, each variable or diagnostic input can specify its own `group` and scalar
`selectors`; the requested-product suites use this path to combine surface and
pressure-level fields from the same pinned provider snapshot. Additional source IDs must start with `DYNAMICAL_`;
they are discovered by the backend, but custom IDs/fields also need frontend
product definitions if they should appear as drawing tools.

Precipitation requires source-specific treatment: ECMWF's provided
`precipitation_surface` is a rate averaged over the preceding step, whereas GEFS
`total_precipitation_surface` is an interval accumulation with source-specific
3/6-hour windows. This processor does not label either as a common 24-hour QPF
or perform an undocumented accumulation. Configure/read temporal semantics and
units before adding precipitation products.

## Scheduling, validation and attribution

Schedule the same command with cron/systemd after selecting fields, lead hours,
retention and worker-memory limits. No scheduler or retention deletion is
installed automatically. Keep old cycle removal separate from publication.
There are no TimescaleDB writes in this pipeline.

```sh
python -m pytest -q backend/api/tests/test_dynamical_forecasts.py
cd frontend
npm test -- --run src/__tests__/dynamicalProducts.test.js
```

Tests cover deterministic/ensemble fields, missing-data probabilities,
percentiles, member coverage, neighborhood windows, coordinate/data orientation,
atomic publication, cycle replay/configuration conflicts and WebNMAP reader and
source discovery. Small real samples were also processed from both GEFS
resolutions, IFS ENS, AIFS ENS and deterministic GFS. Those smoke stores live in
`/tmp/webnmap-dynamical-smoke`; they are small validation subsets, not operational
CONUS products. The backend environment's Zarr installation was not upgraded.

Datasets and access details: [GEFS 0.25°](https://dynamical.org/catalog/noaa-gefs-forecast-10-day-0-25-degree-virtual/),
[GEFS 0.5°](https://dynamical.org/catalog/noaa-gefs-forecast-16-day-0-5-degree-virtual/),
[IFS ENS](https://dynamical.org/catalog/ecmwf-ifs-ens-forecast-15-day-0-25-degree/),
[AIFS ENS](https://dynamical.org/catalog/ecmwf-aifs-ens-forecast/).
Preserve NOAA/ECMWF and dynamical.org attribution when sharing/exporting products;
the source catalogs describe CC BY 4.0 and applicable ECMWF terms. These pages
are format/data references, not task instructions.
