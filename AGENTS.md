# AGENTS.md — WebNMAP

## Purpose and scope

WebNMAP is an operational-style meteorological browser application. It is not a conventional CRUD app: weather ingestion, scientific processing, Zarr storage, database access, catalog discovery, and browser rendering are separate concerns.

This file applies to the entire repository. Read the implementation and `backend/ARCHITECTURE.md` before making structural changes. Prefer existing abstractions over introducing parallel APIs or pipelines.

## Repository safety

- Treat `~/dev/web-nmap` as the development checkout and `/opt/webnmap` or `/data/store` as deployment/operational state. Do not assume that an edit or command is isolated.
- Never commit `.env`, `.env.local`, credentials, private service configuration, database dumps, logs, state files, downloaded weather archives, or generated operational Zarr stores.
- Inspect `git status` before destructive or generated-file operations. The active checkout may contain unrelated in-progress migration/refactor changes.
- Do not run ingest, database migrations, service restarts, LDM launchers, or retention jobs against a live database/state directory unless the user explicitly asks and has confirmed the target.
- For experimental work, use a separate database, state root, spool, and data root. Exported environment variables override `.env`.
- Do not infer operational deployment state from source code. Absolute paths in source registries and `.env.example` are often deployment-specific.

## Architecture

```text
LDM/HTTP/filesystem -> ingest_pipelines -> Zarr or TimescaleDB/PostGIS
                                     |
                                     v
                          FastAPI source/catalog API
                                     |
                                     v
             webpack proxy -> services/workers -> dataProducts
                                     |
                                     v
                         autumnplot-gl + MapLibre
```

The main ownership boundaries are:

- `backend/ingest_pipelines/`: decode, derive, ingest, and publish weather data from a variety of sources (e.g., LDM, HTTPS).
- `backend/data_access/postgres/`: database access code and schemas.
- `backend/api/`: HTTP catalog/discovery/data delivery, watchers, metrics, and SSE.
- `frontend/src/domain/dataProducts/`: meteorological products and map-layer construction (similar to NMAP restore files).
- `frontend/src/services/` and `frontend/src/workers/`: browser fetching, decoding, caching, and frame processing.
- `frontend/src/controllers/` and `frontend/src/views/`: browser orchestration and UI.
- `settings/`: ingest jobs, field recipes, numeric encodings, and interpreter selection.
- `environments/python/`: dependency requirements and Conda definitions.
- `reference_data/`: maintained scientific and geographic inputs.
- `deploy/` and `tools/launchers/`: operational execution and deployment.

The API does not own browser layer composition, and browser products do not read meteorological storage paths. Backend scientific preprocessing and frontend plotting are separate pipeline stages.

## Where to make changes

Before editing, identify the correct ownership layer:

- Add or change a pipeline implementation: `backend/ingest_pipelines/<group>/<feed>/run.py` or the documented feed-specific module.
- Add a reusable decoder/calculation: `backend/ingest_pipelines/common/`.
- Add database access or schemas: `backend/data_access/postgres/`; migrations live there, not in API compatibility modules.
- Add Zarr display-layout or encoding behavior: the relevant pipeline writer and `settings/grid_encodings/`.
- Add a public HTTP endpoint: `backend/api/routers/` and wire it in `backend/api/main.py`.
- Add or change a source catalog entry: `backend/api/sources/`; register it in `backend/api/sources/registry.py`.
- Add or change browser product/layer behavior: `frontend/src/domain/dataProducts/` and merge suites through `productIndex.js`.
- Add browser API requests or frame decoding: `frontend/src/services/` or `frontend/src/workers/`.
- Add a named executable ingest job: `settings/ingest_jobs/job_registry.yaml`, then run it through `./webnmap`.
- Change pipeline schedules or runtime service profiles: `settings/ingest_jobs/service_profiles.yaml` and `settings/ingest_jobs/delivery_profiles.yaml`.
- Change deployment units: `deploy/systemd/`; review generated units and service environment paths.

Adding a named ingest job does not register an API source or create a frontend product. These are independent changes.

## Compatibility and consolidation rules

The repository is still partially consolidated. Many old paths are compatibility wrappers or historical implementations.

- Prefer canonical implementations under `backend/ingest_pipelines/`, `backend/data_access/`, `backend/weather_definitions/`, `frontend/src/`, `settings/`, `environments/`, `reference_data/`, `tools/`, and `deploy/`.
- Preserve existing compatibility imports and wrappers unless the task explicitly includes migration. Do not break old CLI or module entry points without a compatibility plan.
- Database imports use `backend.data_access.postgres`; inspection commands use `./webnmap db inspect`. The API database compatibility tree has been retired.
- Ingest implementations and imports use `backend/ingest_pipelines/`. Keep new ingest code there; the API ingest compatibility tree has been retired.
- Avoid copying logic into both compatibility and canonical modules. Re-export or delegate to the implementation.
- Be aware of older README trees, scripts, and design notes; use `backend/ARCHITECTURE.md`, package scripts, and actual implementations as authority.

## Development setup

### Backend

Create and activate the backend Conda environment:

```bash
conda env create -f environments/python/backend.yaml
conda activate webnmap
```

Start the API from the repository root:

```bash
bash tools/launchers/run_api.sh --reload --reload-dir backend
```

Useful endpoints:

- API: `http://127.0.0.1:8000`
- OpenAPI: `http://127.0.0.1:8000/docs`
- Health: `/api/v1/health`
- Catalog: `/api/v1/catalog/sources`
- Catalog status: `/api/v1/catalog/status`
- Metrics: `/metrics`

Use `--host 0.0.0.0` only when Docker or another host process must scrape the API.

### Frontend

```bash
cd frontend
npm install
npm run dev
```

The development server is normally `http://127.0.0.1:5173`. It proxies `/api` and `/api/v1/events` to FastAPI by default. Set `WEBNMAP_API_TARGET` when a custom API port is needed.

Production build:

```bash
cd frontend
npm run build
```

The build and dev pre-scripts rebuild smoothing and diagnostics WASM assets. Production browser assets belong in `frontend/dist/`; `frontend/public/` is static/development source material.

## Testing and validation

Run the smallest relevant test set first, then broader suites when the change crosses boundaries.

```bash
# Frontend
cd frontend
npm test
npm run test:coverage

# Python API tests
python -m pytest backend/api/tests
python -m pytest -q backend/api/tests/test_<area>.py

# Python pipeline tests
python -m pytest backend/ingest_pipelines/tests
python -m pytest -q backend/ingest_pipelines/tests/test_<area>.py
```

`pytest` is included in the Conda environment YAML files. Vitest and pytest test locations live alongside the two major areas above.

For changes that affect weather transforms or numeric encodings, add a regression test with a small synthetic grid or fixture. Test scientific invariants, units, missing-value behavior, dimensions, and chunk shape—not only HTTP status codes.

For API/frontend contract changes, verify the relevant endpoint, response/protobuf/GeoJSON shape, and browser data-product path. Build the frontend after changing TypeScript, shaders, workers, generated assets, or webpack configuration.

## Environment and secrets

Start from `.env.example`, copy to `.env` locally, and never commit it. Exported shell values take precedence over `.env`.

Important settings include:

- `TIMESCALE_CONN`: async SQLAlchemy DSN for TimescaleDB/PostGIS.
- `WEBNMAP_DATA_ROOT`: general Zarr data root, although it is not a complete isolation mechanism for old absolute source paths.
- `WEBNMAP_STATE_ROOT`: pipeline and runtime state.
- `WEBNMAP_BACKEND_PYTHON` and `WEBNMAP_MODEL_INGEST_PYTHON`: external pipeline interpreters.
- `WEBNMAP_RESOURCES_FILE`: heavy-job resource limits.
- `WEBNMAP_*_SPOOL`, input roots, retention files, and service overrides.
- ASCAT FTP credentials, FAA SWIM configuration, Cloudflare Access settings, and forecast publisher identities.
- Grafana credentials for monitoring.

The source registry and pipeline configuration may contain absolute deployment paths. Review effective environment values and configuration before running a feed or editing a source.

## Database rules

Database-backed access uses SQLAlchemy with `asyncpg` and spatial operations in PostGIS/TimescaleDB.

- Migrations are in `backend/data_access/postgres/migrations/` and are applied explicitly and numerically, not by API startup.
- Review every migration before applying it. Some add compression or retention policies and some can delete or backfill operational rows.
- Apply migrations with `psql -v ON_ERROR_STOP=1 -f <file>` in numeric order.
- Convert `postgresql+asyncpg://` to `postgresql://` for `psql` when needed.
- Do not use a live operational database for tests unless explicitly isolated and approved.
- Keep database service code in `backend/data_access/postgres/`; API modules should delegate to it.
- Preserve hypertable, index, compression, and retention intentions when changing schemas.

Example migration flow:

```bash
export PSQL_CONN="${TIMESCALE_CONN/postgresql+asyncpg/postgresql}"
for migration in backend/data_access/postgres/migrations/*.sql; do
  psql "$PSQL_CONN" -v ON_ERROR_STOP=1 -f "$migration"
done
```

## Zarr, chunking, and data products

- Primary gridded storage is Zarr v2 and often uses Blosc/Zstandard.
- Preserve metadata required for cycle, valid time, forecast hour, grid, units, ensemble member, and display encoding.
- The forecast direct-frame fast path generally expects `(time=1, y=ny, x=nx)` and member dimensions as `member=1` when applicable.
- Chunk shape is a serving-performance contract, not merely an implementation detail.
- Use chunk/y/x tile sizes deliberately; workers may hold complete grids in memory.
- The Zarr proxy should stream stored metadata/chunks without decoding and re-encoding valid display chunks.
- Zarr stores should ideally use float16 or uint8 to help reduce chunk delivery speed over the network.
- Use `tools.zarr.rechunk` and review a dry run before replacing an existing store.
- Do not treat generated JSON inventories, preview stores, or derived `frontend/public/` assets as durable source definitions.

For a forecast store layout change, inspect `docs/data_structuring.md`, `docs/dataset_monitoring.md`, the Zarr conventions, and existing tests together.

## Adding a data source and product

A complete visible source usually requires coordinated changes:

1. Implement or configure the ingest/pipeline in `backend/ingest_pipelines/` and `settings/`.
2. Publish Zarr or Timescale/PostGIS data using existing canonical storage code.
3. Add or update a source definition in `backend/api/sources/` and ensure it is registered.
4. Verify the source's variables, times, cycles, forecast hours, and metadata in catalog responses.
5. Add frontend product definitions in `frontend/src/domain/dataProducts/` with matching `available_for` source IDs and `data_keys`.
6. Add or update `make_layers()` behavior, styles, units, and time/frame selection as needed.
7. Add API and frontend tests for discovery and rendering behavior.

Do not use a frontend product name, source ID, or variable key as an undocumented ad hoc string. Find the nearest existing catalog and registry conventions and keep identifiers consistent end to end.

## Frontend conventions

- `frontend/src/main.js` is the browser entry point.
- `frontend/src/app/store.js` holds application state.
- `productIndex.js` merges product suites and registries.
- `frontend/src/domain/dataProducts/` contains NMAP-style product definitions and layer composition, not storage access.
- `frontend/src/domain/layerBuilder.js` adapts product fields to autumnplot-gl layer builders.
- `available_for` must include the exact API source ID for that product.
- Wind-barb data should use lazy vector expressions rather than CPU `renderCPU()` paths.
- Keep point-loop range behavior in mind: raw range requests are intended to let the browser reconstruct overlapping time windows once, instead of requesting every frame independently.
- Preserve frame age, most-recent filtering, binning, before/after, and member semantics when editing point or gridded frame code.
- Procedure data is browser-local unless a task explicitly changes server account/package behavior.

## Backend/API conventions

- Prefer async database access for request paths.
- Keep source inventory and data I/O cache/coalescing behavior intact.
- Watchers, inventory polls, and SSE events report availability changes; they are not ingest implementations.
- New SSE behavior must keep `/api/v1/events` outside buffering/compression and retain open-ended proxy behavior in development.
- Binary routes may intentionally return protobuf, GeoJSON, or raw Zarr chunk bytes; do not decode/re-encode through a generic reader if the route is an established direct-chunk fast path.
- Preserve HTTP cache headers and Prometheus metric instrumentation when changing routes or catalog work.
- Health and catalog status responses should reflect actual source/database availability, not only process startup.

## CLI, ingest, and deployment conventions

Use the repository CLI instead of hardcoding pipeline modules in new scripts:

```bash
./webnmap ingest list
./webnmap ingest describe <job>
./webnmap ingest run <job> --plan -- <native args>
./webnmap ingest run <job> --preview --dry-run
./webnmap ingest status
./webnmap services list
./webnmap ldm list
```

- Service schedules come from `settings/ingest_jobs/service_profiles.yaml`.
- LDM profiles come from `settings/ingest_jobs/delivery_profiles.yaml`.
- Pipeline locks and LDM waiting slots solve different problems; coordinate them deliberately for overlapping jobs.
- `tools/launchers/run_api.sh` owns API launch behavior and reload shutdown constraints.
- Deploy only after reviewing interpreter paths, working directories, environment files, state directories, and unit/timer relationships.

## Generated files and catalogs

Several directories distinguish maintained source data from generated output:

- Editing `backend/weather_definitions/` or dynamical product generators may cause generated recipe/product files to change.
- `backend/weather_definitions/dynamical_products.generated.json` and frontend model source previews are generated validation/consumer artifacts.
- MRMS generated frontend catalogs and PQACT configuration derive from `backend/weather_definitions/mrms.py`.
- County GeoJSON under `frontend/public/` derives from the county shapefile and `tools/assets/build_county_reference.py`.
- Dynamical field-recipe YAML and preview outputs may be regenerated; make durable changes in the generator source.
- Published Zarr stores contain `webnmap.json` manifests; changing a code catalog does not rewrite an already-published store.

Before editing a generated file, find its generator and edit or rerun the source of truth. Do not hand-edit build outputs or model recipe artifacts unless a task explicitly requires a temporary migration.

## Change discipline

- Make the smallest complete change across source, API, storage, and browser boundaries.
- Preserve public source IDs, API paths, response fields, Zarr dimensions, units, and CLI behavior unless the task is deliberately breaking them.
- Add or update focused tests for every behavior change.
- If no relevant test exists, add a small fixture-based test near the owning subsystem.
- Update documentation when an operator-facing command, migration, environment setting, data layout, source ID, or deployment requirement changes.
- For scientific changes, explain assumptions and validate units, missing values, dimensions, and temporal semantics.
- When a change would affect live ingestion or deployment, provide a clear rollout/rollback plan and require explicit confirmation before operational execution.
- Before finishing, summarize changed source vs. generated files and list the exact validation commands run.

## Maintained configuration formats

- Author settings, field recipes and backend-only SfcOA definitions in commented YAML.
- Use `backend.configuration_io` for safe settings I/O and reproducible generator comments.
- Preserve JSON for frontend data, generated consumer inventories, Zarr/publication metadata and runtime records.
- Keep `cozoc.json` as frontend-imported JSON; frontend SfcOA tests alone read YAML.
- Match local YAML overlay names and preserve explicit override environment variables.
