# Reference assets

## Terrain and population basemap tiles

`python tools/assets/download_basemap.py` downloads NOAA ETOPO terrain and
Copernicus GHSL population data, then builds local PNG tiles through WebNMAP's
maximum zoom of 7. See [basemap assets](../../docs/basemap-assets.md) for sources,
dependencies, resolution, restart behavior, regional builds, and credits.

## Surface station override CSV

The surface decoder uses MetPy's station tables by default, but those tables
can omit stations in the LDM feed (for example K1GN). Build a combined override
table from [NOAA AWC's daily aviation station listing](https://aviationweather.gov/data/api/#cache-files)
and [NOAA NDBC's active marine station listing](https://www.ndbc.noaa.gov/activestations.xml),
with the [worldwide OurAirports catalog](https://ourairports.com/data/) as a
fallback for valid station identifiers missing from AWC:

```sh
python -m tools.assets.build_surface_stations
./webnmap ingest run surface --dry-run -- ingest --type metar \
  --stations reference_data/surface-stations.csv /path/to/bulletin.wmo
./webnmap ingest run surface --dry-run -- ingest --type marine \
  --stations reference_data/surface-stations.csv /path/to/marine.wmo
```

The output is `reference_data/surface-stations.csv`, with station IDs, decimal
latitude/longitude and elevation in meters. Invalid entries are excluded and
counted; NDBC stations with valid positions but unpublished elevations are kept
with blank elevation cells. The decoder represents those elevations as unknown
(`null`), not zero. AWC entries need valid positions and elevations. Valid MetPy
stations remain the METAR fallback.

The catalog has no country or CONUS restriction. Numeric-leading identifiers
such as `00CA` are supported. Airport reference elevations are converted from
feet to meters, and unpublished elevations remain unknown. Ambiguous airport
identifiers with conflicting locations are excluded rather than guessed.
AWC entries take precedence over the airport fallback; NDBC entries take
precedence over AWC entries for matching marine IDs.
Maintained additions in `reference_data/surface-stations-overrides.csv` are
applied last. A failed download/conversion leaves the previous CSV intact. For
offline conversion, pass `--source /path/to/stations.cache.json.gz`,
`--airports-source /path/to/airports.csv`, and
`--ndbc-source /path/to/activestations.xml`. `--no-ndbc` omits NDBC and
`--no-airports` omits the airport fallback. Run the builder again to refresh the
table; no scheduler is installed.

Supplemental metadata checked on 2026-11-20:

- ENUN: Aasta Hansteen offshore helideck, 67°04′08″N 007°05′50″E,
  helideck elevation 213 ft (64.9224 m), from the
  [Norwegian AIP reproduced by Eurocontrol](https://www.nm.eurocontrol.int/RAD/additional%20doc/Sector%20data/EN_ENR_2_2_en_2022_10_06.pdf).
  The location/identifier is also listed in the
  [ICAO European Air Navigation Plan, October 2025](https://www.icao.int/sites/default/files/EURNAT/Documents/EUR%20Documents/_eANP%20EUR%20Doc7754/Doc-7754-EUR-eANP-Vol-II_October-2025.pdf).
  AWC's entry currently has invalid latitude/longitude placeholders. The
  maintained elevation is the helideck reference elevation, not a measured
  meteorological sensor height.
- PFSV: Stevens Village, 66.01717°N 149.05436°W, station elevation 93 m,
  from the [Iowa Environmental Mesonet station catalog](https://mesonet3.agron.iastate.edu/sites/site.php?network=AK_ASOS&station=PFSV).
  This is the station-catalog elevation, which can differ from airport elevations.
- PAAC: Pilot Station, 61.9615°N 162.9424°W, station elevation 134 m, from the
  [IEM Alaska station catalog](https://mesonet.agron.iastate.edu/geojson/network.php?network=AK_ASOS).
  This station began reporting in November 2026 and is absent from the downloaded
  AWC and airport catalogs.
- NCNS and NCPL: coordinates from the
  [IEM Cook Islands station catalog](https://mesonet.agron.iastate.edu/geojson/network.php?network=CK__ASOS).
  Their elevations are left unknown; the published NCNS elevation is implausible
  and NCPL is identified only as an unknown site. These entries provide reference
  coordinates without presenting questionable heights as measurements.

For the shared LDM launcher, set `WEBNMAP_SURFACE_STATIONS` to an absolute,
ldm-readable path in its private deployment file. Manual `./webnmap ingest`
commands require `--stations` explicitly. The combined table covers active NDBC
stations, including CMAN IDs such as SKXA2; historical or non-NDBC coastal
stations may still need maintained entries. Mobile ship/buoy positions remain
those encoded in their reports, rather than positions from this table.

## County selection GeoJSON

Product Generation fetches `/assets/counties_select.geojson` for interactive
county selection. Build it from the backend NWS county shapefile using the
backend Python environment, from the repository root:

```sh
/opt/miniforge3/envs/webnmap/bin/python -m tools.assets.build_county_reference
```

The defaults are:

- Input: `reference_data/geography/counties/c_18mr25.shp`.
- Output: `frontend/public/assets/counties_select.geojson`.

For a newer source file:

```sh
python -m tools.assets.build_county_reference --source /path/to/counties.shp
```

The generator uses GeoPandas, Shapely, and the source CRS. It reprojects to WGS84,
merges forecast-office pieces into one feature per five-digit FIPS code, and
retains `FIPS`, `COUNTYNAME`, `STATE`, and joined `CWA` codes. Polygon holes and
islands remain part of the selected county. The current source contains 3,359
records representing 3,269 unique counties/territorial equivalents.

The selection geometry is simplified with topology preservation at 0.0005°
(roughly 55 m in latitude) and rounded to five decimal places. Rounding falls
back to original coordinates if it would invalidate a polygon. Use
`--tolerance 0` to disable simplification. Alert ingestion continues to use its
original backend reference geometry. Output is validated and published
atomically with public-readable file permissions.

The webpack development server and FastAPI static mount serve the file directly
from `frontend/public/`. The production webpack build copies it into
`frontend/dist/assets/counties_select.geojson`, preserving the same URL. A
missing generated file produces a build error with the regeneration command.
The development asset compression middleware includes this GeoJSON; production
hosting should also enable HTTP compression for GeoJSON files.

After generating it, reload Product Generation if it previously failed to load
the reference. Updating a county shapefile does not regenerate this file
implicitly: run the command again and rebuild the production frontend.
