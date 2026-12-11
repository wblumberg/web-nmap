# Requested dynamical.org forecast products

The requested suites process GEFS, ECMWF IFS ENS and deterministic GFS into local
Zarr v2 stores with WebNMAP grid definitions, field provenance and drawing products.
They use the dedicated `webnmap-model-ingest` conda environment; GEMPAK is not required.

| Suite | Provider dataset | Output fields | Current source gaps |
| --- | --- | ---: | --- |
| `gefs050` | NOAA GEFS 16-day 0.5° virtual | 45 | None in the requested list |
| `ifs_ens` | ECMWF IFS ENS 15-day / 6-day 0.25° virtual | 41 | Tropopause pressure; 0–3 km SRH probabilities |
| `gfs` | NOAA GFS forecast virtual | 47 | None in the requested list |

The model-oriented `ifs_ens` launcher uses the 15-day virtual dataset for 00/12 UTC
and the 6-day virtual dataset for 06/18 UTC. The live feed currently reports
these IFS runs under the upstream ECMWF long/short AWS product IDs, rather
than the virtual dataset IDs. Those reports select the candidate cycle; the
virtual dataset and actual field coverage are checked separately. The
model-oriented IFS ENS launcher publishes eligible forecast hours incrementally
and reports local progress in the dataset selector; see below.

Field counts include individual wind components and separate statistics. The
frontend offers scalar fields, wind barbs and combined height mean/spread plots.
Continuous shading uses filled contours; height/sea-level-pressure lines retain
labels, and ensemble overlays combine mean lines with filled spread contours.
Precipitation type and the discrete Haines index retain category cells; winds
remain barbs.
Only products whose required fields exist in a source appear in its menu.
IFS gaps are recorded as `unavailable_products` in the configuration, manifest
and source API; no approximation is substituted for these missing diagnostics.
AIFS and the original temperature-only examples remain separate configurations.

## Run and visualize

From the checkout root:

```sh
# All requested fields, CONUS, F000, F006 and F012:
tools/launchers/run_dynamical_products.sh --all --preview

# Operational examples: All native provider forecast hours, including F000:
tools/launchers/run_dynamical_products.sh --all

# Metadata plan for one model:
tools/launchers/run_dynamical_products.sh ifs_ens --dry-run
```

Both configurations select 20–55°N, 130–60°W. Defaults use all 31 GEFS or 51 IFS
members, including control, and require 80% valid members per usable grid cell.
`--dry-run` inspects metadata without verifying that advertised field chunks
are populated. Operational processing can fetch large remote chunks even for a
CONUS subset; the default worker count is two.

Preview output is `/data/store/grid/dynamical-products-preview`; operational
output is `/data/store/grid/dynamical`. Override `WEBNMAP_DYNAMICAL_PRODUCTS_ROOT`,
`WEBNMAP_MODEL_INGEST_PYTHON`, `WEBNMAP_DYNAMICAL_WORKERS`, or
`WEBNMAP_FORECAST_CYCLE` (ISO UTC) as needed. Matching published data is
skipped; changing a published configuration requires a separate root/source.

### Incremental local progress

The model-oriented `ifs_ens`, `rrfs`, `gfs`, `gefs050`, and `hrrr` jobs publish one immutable Zarr store
per eligible forecast hour. Schedule the launcher repeatedly, for example
`tools/launchers/run_dynamical_products.sh ifs_ens rrfs gfs gefs050 hrrr`; this command does
not install a scheduler. `latest` processes the newest started run and retries
locally started incomplete cycles still present in the provider feed (RRFS and
IFS) or source coordinates (GFS, GEFS and HRRR). An explicit
`WEBNMAP_FORECAST_CYCLE` processes only that cycle. The individual
`rrfs84`, `rrfs18`, `rrfs_subhourly`, `hrrr18`, and `hrrr48` launcher arguments
also publish incrementally but do not perform model-oriented feed selection or
retry older cycles automatically.

Each hour becomes visible only after its store and manifest are written and
atomically published. Published hours are never replaced, and repeated jobs
skip them. The progress bar counts published forecast hours against the
configured expected hours, optionally restricted to the selected product;
declared missing initialization fields are excluded for that product. It is
not the provider feed's completion percentage. It refreshes while the selector
is open. Existing complete cycle stores remain unchanged and do not have a
progress bar.

The existing coverage check requires at least one grid point with sufficient
valid input members for each requested field; it does not prove that every
upstream grid cell or member is complete. It also permits explicitly declared
missing initialization fields. Because published hours are immutable, late
provider corrections to an already published hour are not incorporated.
The first publication of an entirely new source still requires a backend
restart for source discovery. Once discovered, new hours appear as inventory
refreshes. A failed or expired upstream run may remain incomplete, and runs no
longer present in the feed are not automatically retried.

The `packed-v1` default uses signed 16-bit integers at 1% resolution for IFS
relative humidity. This retains occasional negative provider values rather than
clipping them; the missing-value and overflow checks remain enforced.

To serve the expanded previews using the development backend:

```sh
WEBNMAP_DYNAMICAL_PREVIEW_ROOT=/data/store/grid/dynamical-products-preview \
  tools/launchers/run_dynamical_preview.sh
```

The wrapper defaults to `/data/store/grid/dynamical-products-preview`, loads the
project root `.env`, and uses the backend's separate conda
environment. Run one development backend on port 8000. Reload WebNMAP at
<http://localhost:5173/>, open the data source manager, select **+ New Source**,
search `HRRR`, `GEFS050`, `IFS_ENS` or `GFS`, choose a product, then **LOAD** and **APPLY**.
Regenerated previews select F000/F006/F012. Existing published previews must be regenerated in a separate output root to include initialization.

## Definitions and source differences

- **CAPE:** GEFS and GFS use surface-based CAPE. IFS uses the current
  `most_unstable_convective_available_potential_energy_surface`, explicitly
  labeled **Most-unstable CAPE**. Its legacy CAPE array was empty in the tested
  current cycle. These are different parcel diagnostics. Ensemble thresholds
  are strictly greater than 1000, 2000, 3000 and 4000 J/kg.
- **Precipitation type:** There is no 0.01-inch accumulation gate. Each type's
  probability is its percentage of all valid ensemble members, including dry
  members in the denominator. Canonical codes are 0 dry, 1 rain, 2 snow,
  3 freezing rain, 4 sleet and 5 mixed/other. GEFS uses its native interval-averaged
  categorical flags; GFS uses instantaneous flags; IFS uses its precipitation-type
  code. Multiple positive native flags are mixed. ECMWF mixed/other categories
  remain mixed rather than being reassigned to a pure type. Consequently the four
  pure-type probabilities need not sum to 100%.
- **Dominant precipitation type:** The modal type among precipitating members;
  dry members do not vote. All-dry cells are dry; ties are mixed/other/tie.
  All-missing cells remain missing. The menu explicitly labels the population.
- **Precipitation amounts:** “Since Initialization” is a run total. GEFS totals
  sum complete nonoverlapping six-hour blocks plus a current partial block when
  needed, avoiding double counting its overlapping native accumulations.
  IFS and GFS use provider run-total fields. “Native Interval” remains separate;
  IFS intervals subtract the preceding actual provider step, even if the selected
  output hours are farther apart. Missing required inputs propagate as missing.
  GEFS precipitation rate is its native period-average rate; IFS/GFS rates are
  instantaneous. Rate displays use mm/h and amount displays use inches.
- **Wind:** Bulk wind difference is 500-mb minus 10-m wind. Ensemble speed is
  calculated for each member before probability reduction; thresholds are
  strictly greater than 30, 40 and 50 kt. U/V components remain processing inputs; the menu exposes paired wind barbs. Surface gust probabilities use the same thresholds; native gust
  time windows differ between models. Vector displays use earth-relative winds
  converted to knots. GFS storm motion uses the provider's 0–6 km vectors.
- **Moisture and snow:** IFS RH is derived from 2-m temperature/dewpoint using
  the Bolton saturation-vapor-pressure expression, bounded to 0–100%. IFS snow
  depth is snow water equivalent times water density divided by snow density;
  zero snow gives zero depth, invalid positive-snow density gives missing.
  Snow depth and water equivalent remain distinct fields. Precipitable-water
  thresholds are strictly greater than 1 and 2 inches.
- **Other statistics:** Spread is population standard deviation. Mean/max and
  probabilities exclude missing members and apply configured member coverage.
  SRH thresholds are strictly greater than 100, 200 and 300 m²/s². GEFS SRH
  magnitudes above 2000 m²/s² are masked following the provider's outlier warning.
  Temperatures display in °F; spreads use only the temperature scale conversion.
  Height contours use dam, height spread uses m, and pressure uses hPa.

## Configuration and maintenance

`model_product_catalog.py` is the shared definition of source recipes, derived
fields, thresholds and frontend product metadata. Regenerate the checked-in
full/preview configurations and frontend definitions after changing it:

```sh
/opt/miniforge3/envs/webnmap-model-ingest/bin/python \
  -m backend.ingest_pipelines.forecasts.dynamical.model_product_catalog
```

Generated configurations are in `configs/products/` and `configs/products/preview/`.
Operational suites use `lead_hours: "all"`, resolved from provider metadata before
selection and publication, preserving changing native cadences and the full dataset
horizon. Source timelines use the published maximum lead. Period diagnostics whose
provider has no F000 retain missing values; these exceptions are explicitly marked
in each recipe and recorded in `unavailable_lead_hours` in the manifest. Missing
nonzero frames prevent publication of that hour (or of the whole cycle for
non-incremental jobs). Existing published stores are never overwritten.

Products use the existing meteorological categories and statistical badges. Low
spread bands are transparent below 2 °F, 10 m, or 1 hPa; precipitation rate is
transparent below 0.1 mm/h. Mean/spread overlays use the same thresholds.

Frontend plots are hand-maintained `export default {}` dictionaries in
`frontend/src/domain/dataProducts/dynamicalUpperAir.js`, `dynamicalSurface.js`,
`dynamicalPrecipitation.js`, and `dynamicalEnsemble.js`; `dynamicalRequested.js`
merges them. Each entry owns its fields, source availability, conversions, layer
settings, colorbar and sampler. `dynamical.js` contains the legacy temperature
products. The catalog generator writes the processing recipes and
`backend/weather_definitions/dynamical_products.generated.json` (a validation inventory),
plus frontend source aliases. It never overwrites plotting JavaScript.
After adding a backend product, add its frontend dictionary entry explicitly;
frontend catalog tests report missing entries or mismatched fields/availability. `forecast_diagnostics.py` resolves
surface and pressure groups using one pinned provider snapshot, validates units
and exact coordinates, and calculates member-level diagnostics before reduction.
Output preserves each field's source recipe and grid definition. See
[the processor guide](README_dynamical.md) for publication, grids, statistics,
backend discovery and operational retention considerations.

Targeted validation:

```sh
/opt/miniforge3/envs/webnmap/bin/python -m pytest -q \
  backend/api/tests/test_dynamical_forecasts.py backend/api/tests/test_model_products.py
cd frontend
npm test -- --run src/__tests__/dynamicalProducts.test.js src/__tests__/dynamicalRequested.test.js
```

Real preview checks covered finite values in all 133 fields, probability bounds,
threshold monotonicity, HTTP chunk delivery and browser rendering of combined
heights/spread, wind barbs, IFS MUCAPE probability and dominant precipitation type.

Provider references: [GEFS](https://dynamical.org/catalog/noaa-gefs-forecast-16-day-0-5-degree-virtual/),
[IFS ENS](https://dynamical.org/catalog/ecmwf-ifs-ens-forecast-6-day-0-25-degree-virtual/),
[GFS](https://dynamical.org/catalog/noaa-gfs-forecast-virtual/).
Preserve NOAA/ECMWF and dynamical.org attribution when sharing products.

HRRR and RRFS product suites, source availability, native Lambert grids and
15-minute processing are documented in [the regional guide](README_regional.md).

The shared [upper-air composites and display palettes](README_regional.md#upper-air-composites-and-display-palettes)
also apply to the GEFS, IFS ENS and GFS suites. Regenerate preview stores at a
fresh cycle or root to supply newly added pressure-level fields.
