# Web-NMAP Backend README

**Start with [Backend architecture and navigation](ARCHITECTURE.md).** It maps
the current directories, explains the different catalogs and compatibility
paths, traces surface/model data flow, and identifies where to make changes.
The older reference below includes historical directory trees and transport
notes; use the architecture guide for current ownership and paths.

To start the API backend, use the following command and run it from the root of the web-nmap repository directory:

For local development:

`bash tools/launchers/run_api.sh --host 0.0.0.0 --reload --reload-dir backend`

The launcher bounds graceful shutdown to 10 seconds. Without a timeout,
long-lived event streams or stalled downloads can leave the reloader waiting
for its previous worker indefinitely; the port remains open but new requests
stop receiving responses. A reload can cancel unfinished responses after the
timeout, and clients can reconnect to the new worker.

Binding to `0.0.0.0` is required when the Dockerized Prometheus service
scrapes the host API through `host.docker.internal`. For a production-style
multi-worker launch, omit `--reload` and use `--workers 2`.

MRMS LDM ingest, Zarr publication, grouped display products, and service setup are documented in [the MRMS ingest guide](ingest_pipelines/imagery/mrms/README.md).

# Backend Infrastructure

Currently, the backend serves data from two primary data structures:

- Zarr v2 (v3 is not supported due to it not being adopted widely)
- A TimescaleDB with PostGIS 

These two data structures are useful for serving various data sets to the frontend rapidly.

## How the backend works and interacts with the frontend:

The backend for this application uses the FastAPI framework.

The following roles for this backend are:

- Providing the frontend a data source catalog and any metadata corresponding to those data (e.g., MRMS, GOES-E, ECMWF, HREF, Surface Obs, Upper air obs).
- Providing the frontend with information about the frames/times available for a specific data source (valid times) to be displayed in the timeline.
- Providing the frontend with information about how many frames/times to show in the timeline by default.
- Providing the frontend with information about how many frames/times should be selected by default for this data source.
- Watching the data directories for new datasets that arrive that the frontend should know about (e.g., auto-updating loops).
- Sending the frontend information about how to configure the AutumnPlot-GL grids for a specific data source (e.g., LambertGrid, Geostationary, PlateCarree, UnstructuredGrid)
- Providing forecast metadata (cycles, forecast hours, valid times, variable inventory) used by the Product Generation forecast-suite workflow.
- Supporting procedure replay by serving consistent source/catalog metadata when the frontend reloads saved procedure definitions.

- Sending the frontend data to be visualized.  For example:
    - Forecast Grids (e.g., mean 2-m dewpoint temperature, paintball plots, forecast precip types.)
    - Analysis Grids (e.g., surface objective analysis, mesoanalysis grids, etc.)
    - Raster Imagery (e.g., MRMS, GOES-E)
    - Point Data (e.g., surface observations, lightning strikes, upper air observations, local storm reports).
    - Geometric Data (e.g., watch outlines, storm-based warnings, outlooks)
        - Forecast tracks of cyclones (e.g., ECMWF ensemble cyclone tracks, ATCF decks, NCEP cyclone tracker, etc.)
        - Individual contours for spaghetti-type plots from ensemble numerical weather prediction.

To optimize the sending of data, we will rely primarily on binary formats, like the ProtocolBuffer format.  The scripts in this repository are there to act as the intermediary between the frontend and the different datasets that exist on disk.

The various dataProduct scripts in the frontend specify the variables we will need to get from the backend for a specific data source.

The Product Generation and Procedure Manager features are frontend-managed:

- Procedure definitions are persisted in browser localStorage and do not currently require backend storage.
- The backend still provides the catalog/timeline/grid metadata required for a loaded procedure to resolve sources and frames.

## Directory ownership

| Directory | Responsibility |
| --- | --- |
| `api/` | HTTP requests, discovery, readers, diagnostics and events |
| `ingest_pipelines/` | Acquire, decode, derive and publish weather data |
| `weather_definitions/` | Shared field meanings, units and provider identities |
| `data_access/postgres/` | Database access and ordered schema migrations |
| `../settings/` | Ingest jobs, field recipes, encodings and runtime selection |
| `../environments/python/` | Dependency requirements and Conda definitions |
| `../reference_data/` | Static scientific and geographic inputs |
| `../tools/` | Launchers, maintenance and generation |
| `../deploy/` | Service units, LDM rules and environment templates |

Use `./webnmap ingest list` from the repository root to discover ingest jobs.
Feed guides live beside their implementations under `ingest_pipelines/`.
See [the architecture guide](ARCHITECTURE.md) for configuration ownership and
migration details.

## Future Backend TODOs:

- Create FAA ASDI endpoint and insert flight tracks into TimescaleDB
- Serve scatterometer data via the API to the frontend.
- Permit datasets with moving grids (e.g., GOES Mesoscale Domains, MIMIC-TC, HWRF)
- Suppliment the ATCF with metadata (https://ftp.nhc.noaa.gov/atcf/docs/nhc_techlist.dat)
- Label the ATCF output by type https://www.nhc.noaa.gov/modelsummary.shtml
- Send data using ProtocolBuffer instead of GeoJSON?

# Additional Analysis Datasets:
- QPE Datasets https://water.noaa.gov/about/precipitation-data-access

# Additional NWP Dataset:

- Ensemble forecasted spaghetti contours.  Could output GeoJSON of the contours when generating the
  ECMWF or GEFS forecast grids and then insert them into the TimescaleDB.  They then could be retrieved
  and set to the frontend.
- Met Office Global Deterministic 10 km (https://registry.opendata.aws/met-office-global-deterministic/) forecasts.
- Met Office Global Ensemble Prediction System (MOGREPS-G; https://registry.opendata.aws/met-office-global-ensemble/) forecasts.
- CMC Global Deterministic Prediction System (GDPS) (https://eccc-msc.github.io/open-data/msc-data/nwp_geps/readme_geps-datamart_en/) forecasts.
- CMC Global Ensemble Prediction System (GEPS) (https://eccc-msc.github.io/open-data/msc-data/nwp_geps/readme_geps-datamart_en/) forecasts.
- NSSL MPAS Runs.
- RRFS (when it becomes operational).
- REFS (when it becomes operational).
- AirNow PM2.5 and PM10 Grids.


https://www.metoffice.gov.uk/api/assets/file/mogreps-g-ps47-asdi-pdf-updates-20pdf?prefix=assets


# Additional Misc. Dataset:
- FAA ASDI Flight Tracks

# Additional Tropical Datasets:
- MIMIC-TC (https://tropic.ssec.wisc.edu/real-time/mimtc2/tc.shtml)
- TC Tracks from NOMADS (https://nomads.ncep.noaa.gov/pub/data/nccf/com/ens_tracker/v1.3/) (FENS is the FNMOC Ensemble)
- TC-Scale Atmospheric Motion Vectors (https://tropic.ssec.wisc.edu/real-time/mesoamv/mesoamv.html)
- GOES Atmospheric Motion Vectors (on the LDM)
- KNMI Scatterometers Grids from ASCAT-B, ASCAT-C, HY-2B, HY-2C, HY-2D, Oceansat-3

# Ideas for Scatterometer Data:

Scatterometer data comes in compressed netCDF files with the dimensions (NUMROWS, NUMCELLS). 
What if we converted this to Zarr and saved each row as a chunk?  Or each chunk was 5-minutes?
Then I could send each relevant chunk to the frontend?  Then the chunks could just be plotted
as barbs.

# Resources:
https://science.nrlmry.navy.mil/atcf/docs/database/new/abrdeck.html
