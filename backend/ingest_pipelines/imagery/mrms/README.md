# MRMS mosaics: LDM GRIB2 → Zarr → WebNMAP

The MRMS ingest reads filed, single-product CONUS GRIB2 messages, including PNG
packing and gzip-wrapped GRIB2, and publishes precision-checked float16 Zarr v2 display images. Rotation tracks
use a fixed 2×2 maximum reduction; other products retain their native grids.
It shares a 52-product catalog with backend sources and frontend drawing products.
The nine requested products are included, along with rotation/hail swath windows,
18/30/50/60 dBZ echo tops, radar-only QPE, multisensor QPE Pass 1/2, precipitation
rate, composite reflectivity, VIL and radar quality index.

The pipeline is:

1. LDM `pqact FILE` writes GRIB2 into `/data/incoming/mrms/CONUS`.
2. The ingest waits for files to settle, validates GRIB identity/time/grid, decodes
   values, normalizes orientation and masks each product's missing-data codes.
3. Completed stores are atomically renamed into
   `/data/store/raster/mrms/CONUS/<PRODUCT>/data_YYYYMMDD.HHMMSS_mrms2.zarr`.
4. Backend source `MRMS_CONUS_<PRODUCT>` advertises the frames, grid and variable.
   The Zarr proxy serves compressed chunks directly to the browser. Atomic moves
   trigger live-update notifications after publication.
5. The MRMS drawing products appear under Reflectivity, Rotation Tracks, Hail,
   Echo Tops & VIL, Precipitation, and Data Quality.

## File the LDM products

The paths in the upstream product identifiers are not local filenames. Match
those identifiers and file their payloads locally. For the nine initial products,
use this entry in the LDM user's active `pqact.conf`. Both separators and the
indentation on the second line are literal tabs:

```text
FNEXRAD	^/data/ldm/pub/native/radar/MRMS/[^/]+/CONUS/(MRMS_(RotationTrackML60min|RotationTrack60min|EchoTop_30|MESH|POSH|ReflectivityAtLowestAltitude|MultiSensor_QPE_24H_Pass1|MergedBaseReflectivityQC|PrecipFlag)_[0-9]+\.[0-9]+_[0-9]{8}-[0-9]{6}\.grib2)$
	FILE	-close -overwrite /data/incoming/mrms/CONUS/\1
```

`deploy/ldm_rules/mrms.pqact.conf` contains an expanded rule for all 52 supported products,
including optional `.gz` filenames. Use either rule, rather than both. `-close`
flushes each product; `-overwrite` prevents duplicate deliveries from appending
multiple GRIB messages into one file. The LDM user needs write access to the
spool; the ingest user needs read access. Check with `ldmadmin pqactcheck` and
reload with `ldmadmin pqactHUP` as the LDM user after updating the active config.

## Prepare, backfill and run

Run these commands from the repository root:

```sh
# Create all product directories before starting/restarting the API watcher:
tools/launchers/run_mrms_ingest.sh --prepare-output

# Convert all settled files currently in the spool; identical replay skips:
tools/launchers/run_mrms_ingest.sh --input-root /data/incoming/mrms/CONUS

# Continue ingesting arrivals (also backfills existing spool contents):
tools/launchers/run_mrms_ingest.sh --input-root /data/incoming/mrms/CONUS --watch

# Convert a specific filed GRIB2 or .grib2.gz:
tools/launchers/run_mrms_ingest.sh /path/to/MRMS_MESH_00.50_YYYYMMDD-HHMMSS.grib2

# Show supported products, units, IDs and missing values:
tools/launchers/run_mrms_ingest.sh --list-products
```

The wrapper defaults to `/opt/miniforge3/envs/webnmap/bin/python`, which has
NumPy, Zarr, numcodecs and ecCodes installed. Set `WEBNMAP_MRMS_PYTHON` to use
another environment. `environments/python/backend.yaml` lists standalone dependencies;
ecCodes must support GRIB2 PNG decoding. No GEMPAK dependency is needed.

Override output with `--output-root /path/to/store` or `WEBNMAP_DATA_ROOT`.
The backend must use the same `WEBNMAP_DATA_ROOT`. The ingest defaults to a
10-second poll and a 3-second settling interval; both can be adjusted.
A one-shot scan exits nonzero if any settled supported input fails. Watch mode
logs failures and retries them without discarding the inputs. Unsupported products
and unsupported levels are ignored by spool scans; explicit-file conversion rejects
them. Input spool directories must exist.

For continuous operation, the provided systemd unit uses this checkout and the
installed Python environment, running as `gblumberg`. Adjust its user, paths and
permissions for another host. Install it with:

```sh
sudo install -m 0644 deploy/systemd/webnmap-mrms-ingest.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now webnmap-mrms-ingest.service
sudo journalctl -u webnmap-mrms-ingest.service -f
```

Optional environment overrides go in `/etc/webnmap/mrms.env`; see
`deploy/environment_templates/mrms.env.example`. The service prepares output directories before ingesting.
Restart the API once after preparing directories and installing this code: its
source registry and filesystem watches are built at startup. The ingest then
publishes new frames without API restarts. Reload the frontend to load the new
product registry (a production frontend must use the newly built bundle).

Configure raw-spool retention through your LDM file-retention policy. Output
stores are immutable and are not automatically removed by this ingest; set an
appropriate retention policy for the Zarr product directories. Do not scour
individual files inside a live Zarr store independently of its directory.

## Data semantics and displays

Catalog identities and missing values follow the
[NOAA/NSSL operational MRMS table](https://www.nssl.noaa.gov/projects/mrms/operational/tables.php)
and precipitation classifications follow the
[NOAA flag table](https://github.com/NOAA-National-Severe-Storms-Laboratory/mrms-support/blob/main/GRIB2_TABLES/UserTable_MRMS_PrecipFlags.csv).
The decoder validates numeric GRIB IDs rather than depending on whether ecCodes
recognizes MRMS local short names or units.

- **Reflectivity:** stored/displayed in dBZ. Valid negative reflectivity is
  preserved; `-99` and `-999` become NaN.
- **Rotation tracks:** the filename `ML` means the 3–6 km layer; other tracks use
  0–2 km. Encoded values are thousandths per second, displayed as `10⁻³ s⁻¹`.
  The table uses zero for missing/no coverage; those cells become NaN. A zero
  signal cannot be distinguished from missing coverage in these fields.
- **Echo tops:** native km MSL, displayed in thousands of feet MSL. The filename
  `00.50` is the product level token, not the echo-top altitude.
- **MESH:** estimated hail diameter in mm, displayed in inches. **POSH** is the
  MRMS probability of severe hail in percent, not an ensemble statistic.
- **QPE:** stored as native mm and displayed in inches. Every accumulation window,
  RadarOnly/MultiSensor method, and Pass 1/2 is a separate source. No intervals or
  passes are merged, and valid time is the product timestamp rather than arrival.
- **PrecipFlag:** native codes are 0 no precipitation, 1 warm stratiform rain,
  3 snow, 6 convective rain, 7 rain mixed with hail, 10 cold stratiform rain,
  91 tropical/stratiform mix and 96 tropical/convective mix. Unknown/missing codes
  are masked; raster rendering preserves categories without interpolation.
- Other missing/no-coverage sentinels and bitmap missing values become NaN.
  Low hail, rotation, QPE, rate and echo-top display bands are transparent.

Every revised store has a root-level float16 display array (float32 on precision
fallback), a full-image zstd level 3 + bitshuffle compressed chunk,
consolidated v2 metadata, exact grid cell centers, valid time including seconds,
source-file SHA-256, parameter IDs, and product metadata, including quantization
error, permitted error, native dimensions and aggregation method. Grids are normalized
south-to-north and west-to-east. One chunk avoids hundreds of requests per
animation frame. Browser rasters release CPU buffers after GPU upload; these
products do not retain full-CONUS arrays for point sampling.

### Display precision and rotation overview

Quantization is performed once at ingest. The browser preserves the stored dtype,
so float16 frames avoid a full float32 allocation and per-cell JavaScript cast.
No identity scale/offset attributes are written, preventing the CF packing decoder
from allocating a float32 buffer for already physical display values.

Every finite cell is checked against these absolute error limits in native units:

| Product type | Maximum float16 error |
| --- | ---: |
| Reflectivity, rotation, POSH, precipitation flags | Exact |
| Echo top | 0.01 km (10 m) |
| MESH, QPE | 0.05 mm |
| Precipitation rate | 0.05 mm/h |
| Radar quality index | 0.001 |
| VIL | 0.1 kg/m² |

If any finite value exceeds its limit or overflows float16, that entire frame
retains float32. The browser also preserves this fallback precision. Missing
values remain NaN. The original GRIB2 files are unchanged.

Rotation products are explicitly labeled **2×2 Maximum**. Each output cell takes
the maximum finite value in a 2×2 native block, retaining the strongest signal;
all-missing blocks stay missing. Coordinates are the block centers, with twice
the original spacing. Odd outer edges are padded with missing cells so the
output stays regular. A 14000×7000 input becomes 7000×3500: float16 decoded size
falls from 186.9 MiB to 46.7 MiB. This sacrifices native spatial detail. There is
one fixed display grid, with no tiles or multiresolution hierarchy.

Revised files and frame keys carry the `mrms2` suffix so cached float32 metadata
or chunks cannot collide with new encodings. Old stores are retained untouched
and excluded from the new source inventory. Rerun the spool ingest to generate
revised frames. Restart the ingest process and API, then reload the frontend to
use the new inventory and dtype flags. New encoding URLs are distinct even when
the product/time matches an older frame.

Identical file replay is idempotent, including after touching a file. A different
payload for an already published product/time fails explicitly instead of changing
cached chunk contents. Concurrent ingest/backfill processes serialize by product.
Truncated files, identity/time mismatches, unsupported scan modes and multiple
messages are rejected before publication. Staging directories are hidden from
inventories and cleaned up on normal errors.

## Verify serving

After the API restart, select **+ New Source → MRMS → CONUS**, choose a product,
then load and apply. For example:

```sh
curl http://localhost:8000/api/v1/catalog/MRMS_CONUS_MESH/times
curl http://localhost:8000/api/v1/catalog/MRMS_CONUS_MESH/grid_info
# Use a key returned by /times, preserving the seconds and revision suffix:
curl http://localhost:8000/api/v1/zarr/MRMS_CONUS_MESH/20261113_023640_mrms2/MESH/.zarray
```

Regression tests generate real GRIB2 messages, verify decoding/masking/scanning,
gzip support, idempotence, partial-input retries, second-resolution inventories,
atomic-move notifications, grid metadata and browser-decodable API chunk bytes.

```sh
/opt/miniforge3/envs/webnmap/bin/python -m pytest -q backend/api/tests/test_mrms_zarr_ingest.py
/opt/miniforge3/envs/webnmap/bin/node frontend/node_modules/vitest/vitest.mjs run --root frontend src/__tests__/mrmsProducts.test.js src/__tests__/frameKeys.test.js
```

All nine requested product types were also decoded from public NOAA samples.
The rotation overview is generated from each input’s actual dimensions. Real LDM spool inputs were backfilled into `/data/store`.

The shared definitions live in `backend/api/mrms_catalog.py`; the processing module provides the regeneration command.
Regenerate frontend metadata and the expanded LDM rule after changes:

```sh
/opt/miniforge3/envs/webnmap/bin/python -m backend.ingest_pipelines.imagery.mrms.product_catalog
```
