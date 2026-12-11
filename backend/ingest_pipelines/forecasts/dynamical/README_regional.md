# HRRR and RRFS forecast products

The requested-product processor includes five deterministic sources:

| Model argument | Source ID | Native forecast leads | Output fields |
| --- | --- | --- | --- |
| `hrrr48` | `DYNAMICAL_HRRR48` | 0–48 h, hourly | 60 |
| `hrrr18` | `DYNAMICAL_HRRR18` | 0–18 h, hourly | 60 |
| `rrfs84` | `DYNAMICAL_RRFS84` | 0–84 h, hourly | 57 |
| `rrfs18` | `DYNAMICAL_RRFS18` | 0–18 h, hourly | 57 |
| `rrfs_subhourly` | `DYNAMICAL_RRFS_SUBHOURLY` | 0.25–18 h, every 15 min | 11 |

All operational configs use `lead_hours: "all"`. Fractional forecast hours are
preserved in processing, manifests, catalog inventories, timeline matching,
frontend frame loading, and the Zarr slice proxy. The native 3 km Lambert grid
retains its spherical Earth radius and exact grid-point endpoints. Projected
subsets select the native rectangle enclosing the requested geographic overlap;
there is no interpolation. Output uses the existing `time,lat,lon` array dimensions;
on Lambert grids `lat`/`lon` contain projected northing/easting in meters, with
projection coordinate standard names and full native CRS/grid attributes.

## Run

Update the dedicated processor environment (the backend stays on its own Zarr):

```sh
conda env update -f environments/python/model_ingest.yaml
tools/launchers/run_dynamical_products.sh hrrr48 hrrr18 rrfs84 rrfs_subhourly --dry-run
tools/launchers/run_dynamical_products.sh hrrr18 --preview
tools/launchers/run_dynamical_products.sh rrfs18 --preview --dry-run
```

Preview configs retain every product and use F000/F001/F002 for hourly models,
or F000.25/F000.5/F000.75/F001 for sub-hourly RRFS. Preview output goes to
`/data/store/grid/dynamical-products-preview`. Omit `--preview` for the full
horizon under `/data/store/grid/dynamical`. `--all` now includes the global and
regional suites. `rrfs` selects exactly one feed from the newest started run
in the dynamical.org status feed: 84-hour at 00/06/12/18 UTC, 18-hour at
03/09/15/21 UTC, and sub-hourly for the other hours. Pending and failed runs
are not selected. `--all` uses this model-oriented selection. Explicit
`rrfs84`, `rrfs18` and `rrfs_subhourly` arguments bypass it and run those
individual configurations directly.

The model-oriented `rrfs` command publishes eligible hours as separate immutable
stores and displays local ingest progress in the model cycle selector. Repeat
the launcher on a schedule to add newly available hours; it also retries locally
started incomplete cycles still listed by the provider. `hrrr` does the same
for locally started runs still in its source coordinates. Individual feed
arguments publish incremental hours but do not retry older cycles automatically.
See `README_products.md` for the
coverage limitations and progress semantics. Existing stores are never
overwritten. The wrapper's
`WEBNMAP_DYNAMICAL_PRODUCTS_ROOT`, `WEBNMAP_FORECAST_CYCLE`,
`WEBNMAP_MODEL_INGEST_PYTHON`, and worker overrides apply to these sources too.

Full native-domain runs are large: 60 fields plus coverage arrays across
49 HRRR leads can exceed 41 GiB uncompressed. HRRR configs guard output at
64 GiB and RRFS84 at 96 GiB; reduce bbox, products or leads for smaller jobs. A small bbox can still
require reading entire upstream GRIB chunks. Dry runs inspect metadata and build
a lazy plan, without proving field coverage. No operational stores, scheduler,
or retention policy are installed by generating these configs.

Restart the backend after publishing a new source. It discovers the manifest
and exposes only fields that were published. Rebuild the frontend for the new
product definitions. Use the usual categories: instability, shear, moisture,
winter, precipitation, basic, composite and overlays.

## Definitions and source differences

- HRRR provides the complete requested suite: precipitation type; aerosol optical
  thickness; composite, 1 km and hourly maximum 1 km reflectivity; column smoke
  mass; 8 m smoke; surface, most-unstable, mixed-layer and 0–3 km CAPE; temperature,
  dewpoint, RH, MSLP and PBL height; effective, 0–1 and 0–3 km SRH; hourly maximum
  up/down velocity; hourly maximum/minimum UH in 0–2, 0–3 and 2–5 km layers; hail
  maxima at the surface, column and 0.1 sigma; maximum 10 m speed; precipitation
  rate and run total; snow depth, SWE, snowfall water equivalent and total snowfall.
- MUCAPE uses the `255_0mb` source slot (provider documentation identifies a
  lowest-300-hPa search); mixed-layer CAPE uses the lowest-90-hPa native parcel.
  The `180_0mb` maximum over six 30-hPa layers is a different diagnostic.
- U/V shear components are native **grid-relative**, explicitly labeled and
  displayed separately. They are not interpreted as east/north vectors.
- RRFS hourly lacks native 0–1 km shear and 0–2 km maximum/minimum UH. It provides
  surface maximum hail diameter, but not HRRR's additional column/sigma maxima.
  Those omissions are recorded in `unavailable_products`.
- RRFS aerosol species are labeled individually: column dust (<2.5 µm,
  2.5–10 µm and <10 µm), column organic matter <2.5 µm and 8 m organic matter
  <2.5 µm. They are not relabeled as the HRRR smoke tracer.
- Sub-hourly RRFS supplies precipitation type, composite/1 km reflectivity,
  temperature/dewpoint, derived 2 m RH, MSLP, instantaneous precipitation rate,
  total precipitation, snowfall water-equivalent run total and total snowfall.
  Missing hourly diagnostics are documented instead of repeated or interpolated.
- Precipitation and snowfall run totals come directly from native run-total
  fields; interval snowfall water equivalent covers the preceding hour.
  Snow-on-ground SWE, snowfall water equivalent and snowfall depth stay separate.
  Period diagnostics and HRRR aerosol optical thickness may have no F000.
  The existing coverage checks record those declared initialization-only gaps
  in `unavailable_lead_hours`, retaining NaN at F000 and real forecast values
  at subsequent leads. Missing nonzero frames prevent publication of that hour,
  or of the entire cycle for non-incremental jobs.
- Smoke is displayed in µg/m³; historical HRRR smoke before 2021-12-21 14Z is
  corrected from its earlier encoding before applying that display conversion.
  Aerosol optical thickness is dimensionless; column mass displays mg/m².

Recipes live in `regional_product_catalog.py`; regenerate configs and frontend
metadata with `python -m backend.ingest_pipelines.forecasts.dynamical.model_product_catalog`.

Provider references (metadata verified 2026-11-13):
[HRRR 48 h](https://dynamical.org/catalog/noaa-hrrr-forecast-48-hour-virtual/),
[HRRR 18 h](https://dynamical.org/catalog/noaa-hrrr-forecast-18-hour-virtual/),
[RRFS 84 h](https://dynamical.org/catalog/noaa-rrfs-forecast-84-hour-virtual/),
[RRFS 15 min](https://dynamical.org/catalog/noaa-rrfs-forecast-sub-hourly-virtual/).
RRFS is pre-operational and the provider may change its catalog. Preserve NOAA
and dynamical.org attribution and CC BY 4.0 terms when sharing products.

## Upper-air composites and display palettes

Hourly model suites include 850-, 700-, 500- and 300-mb composites, resolving
native fields from the same pinned `pressure_level` group and cycle. Global
ensembles use means of each field and component. Native HRRR/RRFS vectors stay
grid-relative; global model vectors are earth-relative.

| Level | Height spacing | Temperature | Shading | Wind barbs |
| --- | --- | --- | --- | --- |
| 850 mb | 30 m, white | 5°C, orange/red | RH ≥70%, muted green/teal | light cyan, kt |
| 700 mb | 30 m, white | 5°C, orange/red | RH ≥70%, muted green/teal | light cyan, kt |
| 500 mb | 60 m, white | 5°C, orange/red | RH ≥70%, muted blue/teal | light cyan, kt |
| 300 mb | 120 m, white | — | Wind magnitude, WebNMAP 300-mb palette, kt | light cyan, kt |

Temperature contours remain Celsius; height contours in these composites use
meters. Surface temperature products retain their Fahrenheit displays. Each UH
layer has maximum, minimum and combined **Max and Min UH** products, where
available, using `href_maxuh` and `href_minuh`. Sub-hourly RRFS has no matching
pressure group or hourly extrema, so those products are not advertised.

Dynamical probability products use `webnmap_probability`, with ticks at 10, 20,
… 100% and transparent values below 10%. CAPE, aerosol optical thickness, column
smoke, near-surface smoke and SRH use the corresponding WebNMAP color tables.
These tables author a color at each threshold; the renderer registers interval
colors separately from the overflow color. The negative HREF UH table is reversed
together with its interval colors so thresholds increase numerically.

New composites require the added input fields to be processed. Existing cycle
stores are immutable: use a fresh cycle or separate output root when regenerating
older previews. A missing component hides the composite in the product menu.
