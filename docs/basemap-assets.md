# Terrain and population basemap assets

Run from the repository root. The builder downloads two official global raster
datasets and creates the PNG tiles used by the Basemap panel's **Terrain — color**,
**Terrain — grayscale**, and **Population density** switches. Both terrain
switches use the same colored tiles; MapLibre desaturates the grayscale layer.
There is no API key, subscription, tile-server dependency, or recurring ingest.

## Sources and resolution

| Layer | Source | Native resolution | Download |
| --- | --- | --- | --- |
| Terrain | [NOAA NCEI ETOPO 2022, ice surface elevation](https://www.ncei.noaa.gov/products/etopo-global-relief-model) | 30 arc seconds, about 930 m north–south | 1,585,813,987 bytes (1.48 GiB) |
| Population | [European Commission JRC GHS-WUP-POP R2025A, epoch 2025](https://human-settlement.emergency.copernicus.eu/ghs_wup_pop_r2025a.php) | 1 km equal-area Mollweide | 325,558,986 bytes (310 MiB), ZIP |

Download URLs and sizes were checked on December 1, 2026. The 2025 population
layer is a **projection**, not a census taken in 2025. See the product page for
its methodology. It is useful for geographical context, not precise local counts.

WebNMAP currently limits the map to zoom 7 in
`frontend/src/controllers/appController.js`. With 256-pixel XYZ tiles, raster level 7 has
approximately 1.22 km/pixel at the equator and 0.94 km/pixel at 40° latitude.
MapLibre can overscale these source tiles at its highest camera zooms. These
sources provide regional detail without downloading 30 m elevation or
100 m population grids. Detail is lower at high latitudes because Web Mercator
stretches the map. The builder deliberately caps output at zoom 7. If the app's
zoom limit increases, reconsider source resolution and the tile count together.

Global coverage through zoom 7 needs **21,845 tiles per layer**, **43,690 total**.
Zoom 8 would quadruple the number at the most detailed level. PNG disk usage
depends on image complexity; no fixed compressed-size estimate is guaranteed.
The verified source cache, including the ZIP and extracted population GeoTIFF,
occupies about 2 GiB. A 10 GiB working-space budget leaves room for tiles and
temporary files; monitor usage during the first full build.
The complete generated PNG pyramids verified below total approximately 641 MiB
of image data, before filesystem allocation overhead.

## Build the assets

Use a Python environment containing NumPy, Pillow, and Rasterio:

```sh
conda env update -f environments/python/assets.yaml
python tools/assets/download_basemap.py --plan
python tools/assets/download_basemap.py
```

On this workstation, the existing `research-core` environment has these
dependencies, so no installation is needed:

```sh
/opt/miniforge3/envs/research-core/bin/python tools/assets/download_basemap.py
```

Output paths match the existing frontend sources:

```text
frontend/public/static/basemap/terrain/{z}/{x}/{y}.png
frontend/public/static/basemap/population/{z}/{x}/{y}.png
```

They are 256×256 RGBA Web Mercator **XYZ** tiles (north-to-south Y indices,
not flipped TMS). Both layers now advertise source zooms 0–7. The development
server and FastAPI static mount serve them at `/static/basemap/...`. If production
serves a separate frontend build or document root, copy the generated
`static/basemap/` directory there too; the current webpack configuration does
not copy this directory into `dist`. Reload the browser after generating tiles
if a missing-tile response was previously cached.

The script writes directories with mode 0755 and PNGs with mode 0644. The
web server also needs traversal permission on the parent directories.

For one layer or a bounded region:

```sh
python tools/assets/download_basemap.py --layer terrain
python tools/assets/download_basemap.py --bounds -130 20 -60 55
```

Bounds are west, south, east, north. Regional runs still download the global
source rasters but generate only tiles intersecting those bounds at each zoom.
They write full tiles, without clipping image content at the regional boundary.
Outside that region the map will have missing tiles. A later global run fills
the gaps. Split regions crossing the antimeridian into two runs. Geographic
latitude bounds are clamped to Web Mercator's ±85.05113° limit.

For a small smoke build outside the live asset directory:

```sh
python tools/assets/download_basemap.py --max-zoom 2 --output /tmp/basemap-preview
```

The script reports per-level counts and progress about every 15 seconds while
tiles or download chunks are processed. Network read timeouts are 60 seconds.
RAM use is bounded by row reads of at most 34 MiB (plus the padded row), a
128 MiB GDAL block cache, and a 128 MiB warp buffer. Actual process memory includes library
overhead. Processing is sequential to keep resource use modest.

## Restart, cache, and backup

The default cache is `.cache/basemaps/`. Both this directory and generated
public tiles are Git-ignored. Keep a backup of the script, its requirements,
and optionally the cache or finished tiles on another disk. The source URLs
are versioned, so a fresh machine can rebuild without the lost tiles.

```sh
# Fetch and extract sources now; generate later without network access.
python tools/assets/download_basemap.py --download-only
python tools/assets/download_basemap.py \
  --terrain-source .cache/basemaps/ETOPO_2022_v1_30s_N90W180_surface.tif \
  --population-source .cache/basemaps/GHS_WUP_POP_E2025_GLOBE_R2025A_54009_1000_V1_0.tif
```

HTTP downloads use `.part` files, byte-range resume, validators when provided,
retries for transient errors, and atomic publication. Completed cached files
are checked against locally recorded SHA-256 digests. These detect local
corruption; they are not independent upstream checksums. ZIP extraction checks
the member CRC and only extracts the single GeoTIFF. Verified source caches
are reused without HTTP requests. Use `--cache-dir` and `--output` to relocate
the large files. The cache and output each have a nonblocking process lock;
avoid changing those paths while another build is running.

Rerun the same command after interruption. Completed PNGs are decoded and
validated before being skipped; corrupt or truncated tiles are regenerated.
`--overwrite` rebuilds selected tiles using the same source and style. Each
layer's `manifest.json` records provenance, source digest, style version, and
whether the **most recent requested region/zoom range** finished. It does not
assert global completeness after a regional run. A changed source/style, or
pre-existing tiles without a manifest, requires a new output directory to avoid
mixing imagery across interrupted rebuilds. Build there and replace the served
directory after checking the result.

## Rendering and interpretation

Terrain uses a green-to-tan-to-white elevation ramp and northwest hillshade
with 4× vertical exaggeration. Oceans are a muted blue. The hillshade uses a
one-pixel neighborhood around each tile to avoid interior tile-edge seams.
The source has ice surface elevations over Greenland and Antarctica.

Population uses a muted gray-blue logarithmic ramp with stops at 0, 1, 10, 100,
1,000, 10,000, and 50,000 people/km². Brightness increases gently with density;
the low saturation and narrow brightness range keep weather data prominent. Zero and nodata
cells are transparent. The original values are inhabitants per 1 km² equal-area
cell, so they numerically equal people/km². Rasterio reprojects and averages
the numerical density before applying the color ramp. The result is a visual
basemap; it is not a population-count raster and must not be summed. The tool
rejects geographic count rasters rather than treating their varying cell areas
as square kilometers. Low-zoom reprojection averages valid source cells;
coastline/nodata treatment and resampling affect the visual density.

## Credits and reuse

Terrain: NOAA National Centers for Environmental Information (2022),
*ETOPO 2022 15 Arc-Second Global Relief Model*,
[doi:10.25921/fd45-gt74](https://doi.org/10.25921/fd45-gt74), using its published
30-arc-second ice-surface GeoTIFF. WebNMAP reprojects, resamples, colors, and
shades the data.

Population: Schiavina, M.; Freire, S.; Carioli, A.; MacManus, K.;
Jacobs-Crisioni, C.; Claassens, J.; Hilferink, M.; Dijkstra, L. (2025),
*GHS-WUP-POP R2025A – GHS-WUP population spatial raster dataset, derived from
GHS-POP (R2023) and projected using the CRISP model, multitemporal (1975–2100)*,
European Commission, Joint Research Centre,
[doi:10.2905/adba95af-db56-4569-acd3-9513201eba30](https://doi.org/10.2905/adba95af-db56-4569-acd3-9513201eba30).
Used under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/);
WebNMAP reprojects, resamples, and colors the data. No endorsement is implied.

Methodology: Pesaresi et al. (2024), *Advances on the Global Human Settlement
Layer by joint assessment of Earth Observation and population survey data*,
[doi:10.1080/17538947.2024.2390454](https://doi.org/10.1080/17538947.2024.2390454);
Jacobs-Crisioni et al. (2025), *Population projections by degree of urbanisation
for the UN World Urbanization Prospects: introducing the CRISP model*,
[doi:10.2760/7163875](https://doi.org/10.2760/7163875).
See the [GHSL use conditions](https://human-settlement.emergency.copernicus.eu/GHSLhowToCite.php).

Offline verification:

```sh
python -m unittest tools.assets.test_download_basemap
```

Validation on December 1, 2026: all eight offline checks passed, including
regional/global row equivalence and the muted logarithmic population ramp.
Both complete global pyramids through zoom 7 were generated into the served
`frontend/public/static/basemap/` directory: 21,845 terrain PNGs and 21,845
population PNGs. All files passed PNG integrity, size, mode, and readable-file
permission checks; both manifests record global completion. Interrupted builds
reused completed tiles and cached sources.

A headless Firefox check against the running WebNMAP frontend at port 5173
enabled color terrain, grayscale terrain, and population through the actual
Basemap controls. Screenshots and pixel measurements confirmed all three
rendered, grayscale removed terrain color, and population remained muted.
Every tile URL used in that browser check returned HTTP 200 with PNG content.
