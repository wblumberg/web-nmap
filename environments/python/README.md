# Conda environments

All Python environment specifications are YAML files in this directory. Use
conda-forge for dependencies; use a YAML `pip:` section only for packages absent
from conda-forge. Do not maintain parallel requirements files or virtualenv setup.

| File | Environment | Purpose |
| --- | --- | --- |
| `backend.yaml` | `webnmap` | API, observation ingest, MRMS/GOES and backend tests |
| `model_ingest.yaml` | `webnmap-model-ingest` | Model grids and ECMWF cyclone-track ingest dependencies |
| `assets.yaml` | `webnmap-assets` | Basemap rasters and AWIPS symbol tools |
| `load_testing.yaml` | `webnmap-load-testing` | Locust weather-delivery workloads and isolated fixture tests |

From the repository root:

```sh
conda env create -f environments/python/backend.yaml
conda activate webnmap
./webnmap ingest list
```

For an existing environment:

```sh
conda env update -f environments/python/backend.yaml
```

Use the matching YAML to create/update the processor or asset environment.
Select a separate development name with `conda env create -n webnmap-dev -f
environments/python/backend.yaml`, then activate it. Explicit
`WEBNMAP_BACKEND_PYTHON` and `WEBNMAP_MODEL_INGEST_PYTHON` settings take precedence;
the backend also recognizes an activated environment's `CONDA_PREFIX`. Keep the
processor separate: backend readers use Zarr v2, while the processor uses Zarr v3
and publishes WebNMAP-compatible local output.

Conda-forge metadata was checked on 2026-12-08. The only pip fallbacks are
`fm35-decoder`, `pymetdecoder` and `shef-parser` in the backend, plus `dynamical-catalog` and
`gribberish` in the processor. All other declared packages use conda-forge.
Standard uvicorn and PyJWT extras are supplied as explicit Conda dependencies.
`pytest` is included for backend/processor verification. Interpreter-selection
metadata lives in `settings/python_runtimes.yaml`.

Environment creation/update is an explicit operator action; changing these files
does not modify installed environments or restart services. A Conda dry-run checks
Conda dependency resolution; it does not install or validate the pip section.

For HTTP load testing, use the separate pinned Locust environment and follow
[the load-testing guide](../../docs/load-testing.md). The harness does not import
the API, load checkout `.env`, or configure Cloudflare. Its fixture server uses
only loopback and synthetic Zarr data.

## Model ingest and ECMWF cyclone tracks

`model_ingest.yaml` defines `webnmap-model-ingest`. It retains the existing
Dynamical.org/Icechunk stack and adds Conda packages for ECMWF model-track work:

- `ecmwf-opendata`: ECMWF open-data download client.
- `eccodes` and `python-eccodes`: native BUFR tools and Python bindings.
- `pandas` and `requests`: tabular track handling and HTTP transfers.
- `netcdf4`: NetCDF track interchange through xarray.

ECMWF documents [cyclone-track downloads](https://github.com/ecmwf/ecmwf-opendata#download-the-tropical-cyclone-tracks-from-ecmwfs-00utc-hres-forecast)
and [tropical cyclone BUFR decoding](https://confluence.ecmwf.int/spaces/ECC/pages/52462870/bufr_read_tropical_cyclone).
These direct clients support download/decoding without requiring CLIMADA's
hazard and impact framework. This change prepares dependencies; an ECMWF track
parser, schema mapping, ingest job and live-data validation remain separate work.

Create the new environment explicitly:

```sh
conda env create -f environments/python/model_ingest.yaml
conda activate webnmap-model-ingest
export WEBNMAP_MODEL_INGEST_PYTHON="$CONDA_PREFIX/bin/python"
```

The internal `dynamical` runtime ID remains compatible with existing jobs.
`WEBNMAP_MODEL_INGEST_PYTHON` takes precedence over the legacy
`WEBNMAP_DYNAMICAL_PYTHON` override. Interpreter discovery tries the new Conda
location before the existing `webnmap-dynamical` installation. Existing
installations are neither renamed nor expanded automatically; select the new
environment to use its ECMWF dependencies. The two pip-only packages remain
unchanged. All newly added packages are from conda-forge.

TODO: Add in the ECMWF track ingest pipeline to the backend suite of data products.
