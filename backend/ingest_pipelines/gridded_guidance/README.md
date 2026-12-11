# NOAA native gridded analyses and aviation guidance

Five ingest commands share a downloader and an atomic Zarr v2 publisher:

| Command | Provider input | Output source directories |
| --- | --- | --- |
| `snodas` | NSIDC/NOHRSC daily masked or unmasked binary archives | `snodas`, `snodas_unmasked` |
| `snowfall` | NOHRSC snowfall_v2 geographic netCDF | `nohrsc_snowfall_<duration>` |
| `stage-iv` | NCEP Stage IV 1/6/24-hour GRIB analyses | `stage_iv_<region>_<duration>` |
| `gtg` | NCEP DAFS GTG forecasts | `gtg_<region>` |
| `icing` | NCEP DAFS IFI forecasts and/or CIP analyses | `ifi_<region>`, `cip_conus` |

SNODAS snowpack/snow-water-equivalent fields and the National Gridded Snowfall
Analysis are different datasets. The netCDF option comes from the NOAA page
linked below; it does not replace SNODAS. DAFS currently publishes forecast icing
as IFI; no unavailable legacy FIP URL is silently substituted. Historic/local
GRIB inputs are accepted by the same decoder with an explicit source identity.

## Examples

From the repository root, inspect available downloads before fetching:

```sh
./webnmap ingest run snodas -- --date 2026-12-02 --days 1 --dry-run
./webnmap ingest run snowfall -- --date 2026-12-02 --days 1 --dry-run
./webnmap ingest run stage-iv -- --days 2 --dry-run
./webnmap ingest run gtg -- --forecast-hours 0,1,2,3,6 --dry-run
./webnmap ingest run icing -- --icing-kind both --forecast-hours 1,2,3,6 --dry-run
```

Remove `--dry-run` to download, decode and publish. The default polling window is
today and yesterday, with at most **four changed files** decoded per invocation.
Repeat polls advance past unchanged published files. Use `--max-files 0` for an
unlimited backfill, or a positive limit to bound a run. GTG files can exceed
150 MB each and contain over 200 altitude/layer fields: plan storage and network
capacity before backfilling. Latest available DAFS cycle per day is selected;
valid time, forecast lead and cycle are preserved separately, never merged into
one analysis. `--region ak` selects Alaska Stage IV/aviation inputs where the
provider publishes them. CIP discovery is CONUS-only; snowfall uses its native
CONUS grid. SNODAS `--unmasked` selects the larger unmasked North American grid.

Decode local files without using the network:

```sh
./webnmap ingest run snodas -- --input /archive/SNODAS_20261202.tar --dry-run
./webnmap ingest run stage-iv -- --input /archive/st4_conus.2026120200.01h.grb2
./webnmap ingest run snowfall -- --input /archive/sfav2_CONUS_24h_2026120300.nc
./webnmap ingest run gtg -- --input /archive/dafs.t00z.gtg.3km.conus.f001.grib2
./webnmap ingest run icing -- --icing-kind current --input /archive/cip.t00z.3km.grib2
```

For renamed local icing inputs, supply `--icing-kind current` or `forecast`, or
`--source-id`, to prevent mislabeling a CIP analysis as a forecast. `--source-id`
is available for all local inputs. The default output root is
`/data/store/grid/guidance` (`WEBNMAP_GUIDANCE_ROOT` or `--output-root` overrides).
Raw downloads remain under `/data/store/cache/guidance`
(`WEBNMAP_GUIDANCE_CACHE` / `--cache-root`). Local inputs are never removed.
Remote dry runs list discovered URLs without downloading binary data or writing
outputs; local dry runs actually decode/validate all fields but write nothing.
The common pipeline launcher may still record its usual job diagnostics.

## Storage and scientific behavior

* Native projections are retained: geographic SNODAS/snowfall, Lambert GTG/IFI,
  and polar-stereographic Stage IV. No unrequested interpolation is performed.
* Fields use float32, y/x orientation with increasing axes, 512×512 chunks,
  Zstandard compression, NaN masks, and consolidated `.zmetadata`.
* SNODAS is signed big-endian int16. The decoder masks its native nodata, applies
  header slope/intercept, and converts unit divisors such as `Meters / 1000`.
  Grid benchmarks and validity/interval times come from the header, not guessed
  filename hours. Tiny differences in printed coordinate precision are grouped;
  each field retains its complete original header.
* Snowfall netCDF uses its geographic CF coordinates, native meter units, nodata
  mask and accumulation start/stop metadata. The projected `_grid184.nc` variant
  is deliberately rejected by this decoder; choose the geographic `.nc` file.
* GRIB1 and GRIB2 preserve parameter codes, local-table versions, altitude and
  layer fixed-surface values/scale factors, accumulation/statistical intervals,
  cycle and validity. Missing bitmap cells remain missing. ecCodes decodes data;
  grib2io's NCEP parameter tables supplement local aviation names and units.
  Unknown parameters retain their native codes rather than fabricated labels.
* GRIB array keys contain the short name and an identity suffix. The root `fields`
  mapping and array attributes expose the full semantic metadata. This prevents
  different altitudes, layers and statistical products overwriting each other.
* Per-input transactions stage hidden directories and validate every field before
  publishing complete frames via rename. Duplicate field identities and unsupported
  grids fail visibly; no partial Zarr frame is exposed. Inputs are retained.
* File hashes and schema versions make published paths immutable and replay-safe.
  Conditional HTTP requests avoid retransferring unchanged cached inputs. Changed
  upstream analyses produce new immutable revisions. Receipts are scoped to the
  output root and source identity, and missing output stores are rebuilt.

The web app includes catalog sources and sample plotting recipes for snowfall,
CONUS Stage IV, and CONUS GTG, including native polar stereographic grid support
for Stage IV (see below). Service profiles are registered but no timer is
installed. Retention is registered but disabled;
choose retention and recovery requirements before enabling cleanup. All commands
participate in the existing shared heavy-job pool with one worker each.

## Validation and dependencies

Use the configured backend environment with numpy, requests, zarr, numcodecs,
netCDF4, pyproj, ecCodes and grib2io. These are already available in the inspected
WebNMAP backend environment; no packages are installed by these scripts.

```sh
python -m pytest -q backend/ingest_pipelines/tests/test_gridded_guidance.py
```

Tests cover native byte order/masks, axis flips, header validity, units, unsafe
archives, cycle selection, geographic netCDF, idempotent publication and failure
cleanup. Real NOAA samples were additionally decoded and published under `/tmp`;
see `docs/benchmarks/gridded-guidance-validation.json`. Full aviation sample
files are decoded to check all parameter/altitude identities separately from
single-message output checks. This does not establish operational completeness
for every date, Alaska grid, or legacy GRIB table.

## Provider references

* [SNODAS archive format and header definitions](https://ftp.nohrsc2.noaa.gov/archived_data/instructions.html)
* [NSIDC SNODAS user guide](https://nsidc.org/sites/default/files/g02158-v001-userguide_2_1.pdf)
* [National Gridded Snowfall Analysis and netCDF downloads](https://www.nohrsc.noaa.gov/snowfall_v2/)
* [NCEP DAFS files](https://nomads.ncep.noaa.gov/pub/data/nccf/com/dafs/prod/)
* [NCEP Current Icing Product files](https://nomads.ncep.noaa.gov/pub/data/nccf/com/cip/prod/)
* [NCEP Stage IV files](https://nomads.ncep.noaa.gov/pub/data/nccf/com/pcpanl/prod/)

## Web app sources and sample products

The web app now registers the NOHRSC snowfall durations, CONUS Stage IV
accumulations, and CONUS GTG as catalog sources. `backend/api/sources/gridded_guidance.py`
reads completed stores and resolves stable semantic fields from native metadata.
The sample plotting recipes live in `frontend/src/domain/dataProducts/griddedGuidance.js`.
Source visibility follows actual field availability. GTG samples include column
maximum EDR and native levels near 18,000 and 30,000 ft MSL. Stage IV has native
polar stereographic frontend support, without reprojecting or resampling data.
After updating an existing installation, restart/reload the API and frontend so
the new catalog sources and plotting definitions are loaded.
