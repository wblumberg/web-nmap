# SPC SFCOA-HRRR hourly analyses

Source `SPC_SFCOA_HRRR` publishes 144 fields: 85 native scalar diagnostics, 25 isobaric slices, and 34 native wind components: surface-based,
mixed-layer and most-unstable CAPE/CIN and lifted indices; SRH; severe-weather
composites; parcel and effective-inflow-layer heights; lapse rates; surface
thermodynamics, MSLP, precipitable water, freezing level and growth-zone depths.
Ingestion fields, units and native labels live in
`backend/weather_definitions/sfcoa_hrrr_fields.yaml`. Plotting settings live in explicit
`export default {}` entries in `frontend/src/domain/dataProducts/sfcoaHrrr.js`.
Editing plot colors, levels or conversions does not change the ingestion catalog.
The ingestion catalog retains its legacy metadata to preserve existing recipe
hashes; its `style` and `group` fields do not control rendering.
Native parcel definitions are preserved. Pressure-level fields include `uwin`,
`vwin`, `tmpk`, `mixr`, and `hght` at 925, 850, 700, 500, and 250 hPa, with
native units m s-1, m s-1, K, kg kg-1, and m. Each slice is published as a 2D
field such as `uwin_850mb` or `hght_500mb`, compatible with the existing field
transport and `SfcoaHrrrSource.variable_map`. Pressure selection uses coordinate
values, independent of their ordering. The native `isobaric` coordinate is also
retained in Pa; slices record `source_variable` and `pressure_pa` attributes.
These additions are ingest/API fields; plotting recipes remain hand-maintained.
Isobaric ingestion definitions live in `backend/weather_definitions/sfcoa_hrrr.py`.

Run from the checkout root with the backend environment:

```sh
# Validate a local file without writing:
./webnmap ingest run sfcoa-hrrr --dry-run -- /path/spc_post.t13z.sfcoa_hrrr.final.nc
# Import either or both revisions (valid date comes from NetCDF):
./webnmap ingest run sfcoa-hrrr -- /path/spc_post.t13z.sfcoa_hrrr.firstguess.nc /path/spc_post.t13z.sfcoa_hrrr.final.nc
# Fetch the six most recent hourly slots, probing final before firstguess:
./webnmap ingest run sfcoa-hrrr -- --fetch
```

Standalone executable ingest scripts are also available. They resolve the
checkout from their own location, load its `.env` through the pipeline CLI,
record job status, and accept the same native arguments:

```sh
# Validate or ingest local files:
tools/launchers/run_sfcoa_hrrr_ingest.sh --dry-run /path/spc_post.t13z.sfcoa_hrrr.final.nc
tools/launchers/run_sfcoa_hrrr_ingest.sh /path/spc_post.t13z.sfcoa_hrrr.final.nc
# One NOMADS polling pass, suitable for a five-minute scheduler:
tools/launchers/fetch_sfcoa_hrrr.sh --lookback-hours 6
```

Use absolute input paths when invoking from another working directory.
`WEBNMAP_BACKEND_PYTHON` selects the Python environment. The existing
`sfcoa-hrrr` systemd profile invokes the same Python pipeline with `--fetch`;
choose one scheduler for recurring ingestion.

Output defaults to `${WEBNMAP_DATA_ROOT:-/data/store}/grid/spc/sfcoa-hrrr`.
`WEBNMAP_SFCOA_HRRR_ROOT` overrides this for both ingest and API; `--output-root`
overrides a single ingest invocation. `--lookback-hours` accepts 1–48 hours.
HTTP 404 means an unpublished slot/revision; other HTTP errors fail the job.
Completed final hours at the current ingest schema are skipped on subsequent fetches. To import an upstream
correction to an already-published final, pass the corrected file explicitly.

The native 1799×1059 Lambert grid is retained, including its spherical Earth
radius and actual projected endpoints. Source coordinates are retained as `x`/`y` arrays. The renderer uses regular
axes between their endpoints; the sample differs from those axes by at most
28 m. Ingest rejects deviations above 1% of one grid cell and records the maximum
in `coordinate_max_residual_m`. Field values are not interpolated or downsampled.
Each field is compressed Zarr v2 float32 with one full (y,x) grid per chunk and missing values
preserved as NaN. Files are validated and written under a hidden staging
folder, consolidated, and atomically renamed under `.ingest.lock`.

Published filenames contain valid time, `firstguess`/`final`, and a source/recipe
hash. One preferred revision per hour appears in inventory; final always wins.
Old revision URLs stay readable, while the preferred revision has a distinct
cache key. With auto-update enabled and this source dominant, a final analysis
replaces the same-hour first guess without adding a duplicate timeline slot.
Secondary layers pick up revisions on their next time match/reload.

Restart the API after adding this source and rebuild the frontend. In the data
source manager select **SPC SFCOA-HRRR Analysis**, then choose a diagnostic from
the normal meteorological product groups. If using a separate preview root,
set `WEBNMAP_SFCOA_HRRR_ROOT` for the API to that root.

The service profile `sfcoa-hrrr` polls every five minutes. `./webnmap services
render` prepares the timer for review; this implementation does not install or
start services. No retention/deletion policy is enabled. Size retention for
these grids before enabling continuous collection.

Upstream: <https://nomads.ncep.noaa.gov/pub/data/nccf/com/spc_post/prod/>.
Attribution: NOAA/NWS Storm Prediction Center.


Schema version 2 adds the isobaric fields and changes the immutable recipe hash.
Polling refetches available hours whose existing frames use the old schema.
For older hours outside NOMADS availability, re-ingest the original local files.
Existing revision URLs stay readable. Restart the API to load the expanded
variable map. Surface plotting products do not change.


Schema version 3 adds all 17 native 2D wind/vector pairs (34 components),
in `backend/weather_definitions/sfcoa_hrrr_winds.yaml`:

- 10 m wind: `uwin_10m`, `vwin_10m`.
- Bulk shear: `shear_0_1km_{u,v}`, `shear_0_3km_{u,v}`,
  `shear_0_6km_{u,v}`, `shear_0_8km_{u,v}`, `effective_shear_{u,v}`.
- Mean wind: `mean_wind_0_6km_{u,v}`, `mean_wind_mu_lcl_el_{u,v}`.
- Storm motion: `supercell_left_mover_{u,v}`, `supercell_right_mover_{u,v}`,
  `mcs_downshear_{u,v}`, `mcs_upshear_{u,v}`.
- Storm-relative wind: `srw_0_2km_{u,v}`, `srw_4_6km_{u,v}`,
  `srw_9_11km_{u,v}`, `srw_anvil_{u,v}`, `srw_eff_{u,v}`.

Components retain their native values, signs, missing values, and m s-1 units.
Ingest preserves native `standard_name` and `grid_mapping` where supplied,
including for isobaric wind slices. No rotation or knots conversion is applied.
The native CF names `eastward_wind`/`northward_wind` identify earth-relative
components; derived components with blank CF names retain that absence rather
than receiving an inferred reference frame. Plotting selects the appropriate
`RawVectorField(..., {relative_to: 'earth' | 'grid'})` convention. Autumnplot
handles the projection rotation. Convert m/s to knots in the product before
using a knots-based barb colormap. The added fields are available through the
analysis API; this does not add product-menu entries.

Schema 1, 2, and 3 frames within the polling window are refetched automatically;
older historical frames require the original local files to be re-ingested.


Schema version 4 adds the remaining 35 native 2D diagnostics, defined in
`backend/weather_definitions/sfcoa_hrrr_diagnostics.yaml`. This includes Fosberg Fire Weather
Index (`fosberg_index`), Snow Squall Parameter (`snow_squall`), Critical Angle
(`critical_angle`, degrees), and Pyrocumulonimbus Firepower Threshold
(`pyrocb_firepower_threshold`, GW). All fields retain their original values,
units, and missing-data masks, and use native names through the analysis API.
Plotting products remain separate from ingestion.

Together the catalogs cover every native 2D diagnostic in the checked SPC
firstguess and final files. Latitude, longitude, sine of grid rotation, and
cosine of grid rotation are grid helpers, excluded from the diagnostic list;
the existing projection metadata and x/y coordinates describe the grid.
Restart the API for the expanded field catalog. Polling refreshes earlier-schema
frames within its lookback window; historical local files can be re-ingested.

| Added field | Native units |
| --- | --- |
| `critical_angle` | degree |
| `dcinh` | J kg-1 |
| `dgz_lyr_bottom_hght_agl` | m |
| `fosberg_index` | 1 |
| `hght_sfc` | m |
| `hgz_lyr_bottom_hght_agl` | m |
| `hgz_mu_cape` | J kg-1 |
| `hgz_mu_cape_below` | J kg-1 |
| `mixr_2m` | kg kg-1 |
| `mixr_mean_100hPa` | kg kg-1 |
| `ml_el_pres` | Pa |
| `ml_lcl_pres` | Pa |
| `ml_lfc_pres` | Pa |
| `ml_mpl_hght_agl` | m |
| `ml_mpl_pres` | Pa |
| `mu_el_pres` | Pa |
| `mu_el_tmpk` | K |
| `mu_lcl_pres` | Pa |
| `mu_lfc_pres` | Pa |
| `mu_lpl_hght_agl` | m |
| `mu_mpl_hght_agl` | m |
| `mu_mpl_pres` | Pa |
| `pres_sfc` | Pa |
| `pyrocb_firepower_threshold` | GW |
| `sb_el_hght_agl` | m |
| `sb_el_pres` | Pa |
| `sb_lcl_pres` | Pa |
| `sb_lfc_hght_agl` | m |
| `sb_lfc_pres` | Pa |
| `sb_mpl_hght_agl` | m |
| `sb_mpl_pres` | Pa |
| `snow_squall` | 1 |
| `theta_2m` | K |
| `thetae_2m` | K |
| `vpd` | Pa |


Schema version 5 uses one full-grid chunk per 2D field (1059×1799 for the native
SPC grid). This replaces the previous twelve 512×512 tiles with one data-chunk
request per requested variable and frame; Zarr metadata requests are separate.
Native stored values and units remain float32. Browser plotting and smoothing
use Float16 grids, including the legacy SPC CAPE/CIN contour recipe.
Pressure in Pa is normalized to Float16 hPa backing arrays during SPC decoding
and restored lazily through an Autumnplot scalar expression. Products still see
Pa; this avoids overflowing half precision before a pressure product converts
to hPa. Worker and main-thread fallback decoding use the same normalization.

The half-precision smoother reuses two buffers and reads their Uint16 bit views
to avoid slow per-element proxy access in browsers using the Float16 polyfill.
Its small fixed lookup is shared across grids; it allocates no Float32 grid.

Earlier-schema immutable stores are not rewritten in place. Polling refetches
available older-schema frames in its lookback window; re-ingest historical
NetCDF files to create new single-chunk frame keys. Restart the ingest process
or service to load the new code, and serve the rebuilt frontend.


Schema version 6 defaults display fields to Float16 and pressure to Float16 hPa
with physical Pa scale metadata. Known precision holds remain Float32. The
encoding recipe participates in revision hashes, and polling refreshes older
schema frames still in the requested window. See
[the current storage instructions](../../../../docs/encoding-activation.md).
