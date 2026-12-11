# Backend architecture and navigation

This guide describes repository ownership after the December 8, 2026 directory
migration. It is a code map; it does not describe installed or running services.

Weather moves through four stages: acquisition and scientific processing,
persistence, HTTP delivery, and browser rendering.

```text
LDM / HTTP / files
        ↓
backend/ingest_pipelines
        ↓
Zarr archives or PostgreSQL + TimescaleDB + PostGIS
        ↓
backend/api → browser services/workers → frontend dataProducts
```

## Directory map

| Path | What belongs here |
| --- | --- |
| [`backend/api/`](api/) | HTTP routes, availability discovery, inventory watchers, diagnostics and live events |
| [`backend/ingest_pipelines/`](ingest_pipelines/) | Acquire, decode, derive and publish weather data; feed guides live with the implementations |
| [`backend/weather_definitions/`](weather_definitions/) | Shared field names, units, provider mappings and weather identities |
| [`backend/data_access/postgres/`](data_access/postgres/) | Database connections, queries, account/forecast persistence and schema migrations |
| [`backend/paths.py`](paths.py) | Explicit roots for settings, recipes, dependencies, reference data and cache |
| [`settings/ingest_jobs/`](../settings/ingest_jobs/) | Named jobs, execution profiles, delivery profiles, resource limits and retention policies |
| [`settings/field_recipes/`](../settings/field_recipes/) | Instructions selecting fields, calculations, domains and lead hours |
| [`settings/grid_encodings/`](../settings/grid_encodings/) | Field-specific numeric encoding profiles |
| [`settings/python_runtimes.yaml`](../settings/python_runtimes.yaml) | Interpreter selection and requirement-file pointers |
| [`environments/python/`](../environments/python/) | Conda YAML environment definitions |
| [`reference_data/`](../reference_data/) | Static scientific and geographic inputs, including station tables and forecast-region geometry |
| [`deploy/`](../deploy/) | Systemd units, LDM rules and environment templates |
| [`tools/`](../tools/) | Launchers, maintenance, diagnostics, asset generation and benchmarks |
| [`frontend/`](../frontend/) | Browser application, plotting products, rendering and generated browser assets |

`data_access` contains source code and schema. Published weather stores, spools,
logs and run history normally live outside the repository under deployment paths.
The disposable basemap download cache lives in `.cache/basemaps/` and is ignored
by Git. Frontend build output remains under `frontend/dist/`.

## Definitions, recipes, availability and rendering

These concepts have separate owners:

| Question | Owner |
| --- | --- |
| What does a field, unit or provider identifier mean? | `backend/weather_definitions/` |
| Which fields should ingest compute, and how? | `settings/field_recipes/` and the scientific implementation |
| What published data is currently available? | `backend/api/sources/` and its inventory implementations |
| How should a field be drawn? | `frontend/src/domain/dataProducts/` |

The API's public catalog endpoints report availability. The ingest job registry
lists executable jobs. Neither is a second copy of the shared weather definitions.
Adding a job, registering an API source and defining a browser product are
independent steps.

## Inside ingest pipelines

| Group | Responsibility |
| --- | --- |
| `observations/` | Surface reports, lightning, VAD, aircraft, alerts, LSR, AirNow, ASCAT, reconnaissance, Synoptic and cyclone tracks |
| `imagery/` | GOES and MRMS publication |
| `forecasts/` | Model processing, SPC REFS, ensemble tracks, Zarr synchronization and GRIB conversion |
| `analyses/` | SPC SfcOA-HRRR processing |
| `gridded_guidance/` | SNODAS, snowfall and Stage IV ingest |
| `common/` | Reusable decoders, calculations, telemetry and progress reporting |

The typical implementation is `<group>/<feed>/run.py`. SPC REFS and some larger
model processors use documented feed-specific modules instead.

Dynamical.org recipes live under `settings/field_recipes/dynamical_org/`:

```text
basic_fields/                 Earlier basic-field recipes
operational/                  Current full processing suites
previews/basic_fields/        Reduced basic-field previews
previews/full_suites/         Full field suites with a small set of lead hours
experiments/                  Explicit experimental recipes
```

Operational and preview recipes retain their original field values and lead-hour
selections. Directory migration does not regenerate scientific recipes or change
published manifests.

## Settings and execution

Use `./webnmap` from the repository root:

```bash
./webnmap ingest list
./webnmap ingest describe surface
./webnmap ingest run surface --plan -- ingest --type metar -
./webnmap ldm list
./webnmap services list
```

`--plan` prints a command without executing the decoder. Native `--dry-run`
behavior depends on the selected feed. See [the operational guide](../docs/pipelines.md).

| File | Purpose | Existing override variable |
| --- | --- | --- |
| `settings/ingest_jobs/job_registry.yaml` | Named jobs, implementation modules, inputs, outputs and guides | No generic local overlay |
| `settings/ingest_jobs/service_profiles.yaml` | Service arguments, execution kind, dependencies and intervals | `WEBNMAP_SERVICES_FILE` |
| `settings/ingest_jobs/delivery_profiles.yaml` | LDM input framing, arguments and concurrency limits | `WEBNMAP_LDM_FILE` |
| `settings/ingest_jobs/resource_limits.yaml` | Shared processing budgets | `WEBNMAP_RESOURCES_FILE` |
| `settings/ingest_jobs/retention_policies.yaml` | Explicit input/output retention behavior | `WEBNMAP_RETENTION_FILE` |
| `settings/python_runtimes.yaml` | Backend and model-processing interpreters | `WEBNMAP_BACKEND_PYTHON`, `WEBNMAP_MODEL_INGEST_PYTHON` select interpreters |

Maintained settings and recipes use commented YAML; see
[settings editing guidance](../settings/README.md).

The four profile/policy files support corresponding ignored `.local.yaml`
overlays, for example `service_profiles.local.yaml`. Explicit override variables
select a complete alternate file and bypass the local overlay. Legacy JSON
overlays remain supported with a migration warning; simultaneous YAML and JSON
overlays are rejected. Exported values
continue to override checkout `.env` settings.

LDM environment templates are in `deploy/environment_templates/ldm/`. Feed
examples for MRMS, surface direct input and Zarr sync live alongside them.
Actual private deployment files remain external, such as
`/home/ldm/etc/webnmap/dev.env`. The shared LDM launcher reads that explicit file
and disables automatic checkout `.env` loading. LDM rules live in
`deploy/ldm_rules/`. Neither directory is installed automatically.

CLI run history retains `WEBNMAP_STATE_ROOT/pipelines/`; normal ingest/retention
locks remain under `WEBNMAP_STATE_ROOT/locks/`. LDM waiting slots retain their
separate locations. Job IDs, environment-variable names, public source IDs and
published data paths are unchanged.

## Database and reference data

Database code lives in `backend/data_access/postgres/`. Ordered migrations live
in its `migrations/` directory. Apply them explicitly after review; API startup
and this repository migration do not apply database migrations.

Reference data has one canonical root:

- `reference_data/geography/counties/`: county boundary source files.
- `reference_data/forecast_regions/`: maintained forecast-region geometry.
- Station CSVs directly under `reference_data/`: observation decoding inputs.

The old backend asset symlink has been removed. Browser-facing derived assets,
such as `frontend/public/assets/counties_select.geojson`, remain generated by
`tools/assets/`. Updating reference inputs does not implicitly rebuild them.

## Generated files and maintenance

Edit maintained definitions and generators before regenerating outputs:

- `backend/weather_definitions/mrms.py` generates browser MRMS metadata and
  `deploy/ldm_rules/mrms.pqact.conf`.
- Model-suite generators publish operational and full-suite preview recipes,
  `backend/weather_definitions/dynamical_products.generated.json`, and browser
  model source aliases. Hand-maintained browser plotting dictionaries stay
  separate.
- `tools/assets/` builds station tables, county-selection GeoJSON and other
  assets. Basemap downloads default to `.cache/basemaps/`.
- `tools/zarr/` owns rechunking, re-encoding, delivery checks and benchmarks.

Published Zarr `webnmap.json` manifests describe actual stored fields, cycles and
lead hours. Source edits do not rewrite an already-published store. Numeric
encoding behavior remains owned by the relevant writer and encoding policy;
there is no unused central Zarr-constants module.

## Inside the API

`routers/` owns HTTP endpoints, `sources/` describes published datasets,
`services/` owns inventory/cache/request support, and `readers/` interprets
formats when server-side reading is needed. The raw Zarr proxy normally serves
stored compressed chunks directly. Mounted protobuf and streaming grid routes
remain separate delivery options.

A few older API import paths remain compatibility wrappers into canonical code:
SQL-named modules in `api/services/`, `api/mrms_catalog.py`, and shared decoder
aliases in `api/readers/`. Environment definitions live exclusively in `environments/python/*.yaml`.
New code uses canonical owners.

The API database compatibility directory has been removed. Database imports use
`backend.data_access.postgres`, migrations use its `migrations/` directory, and
inspection runs through `./webnmap db inspect` or `python -m tools.database.inspect`.
Update external commands using the retired API database paths before deployment;
this cleanup does not apply SQL migrations or change database contents.

## Ingest package migration

`backend/ingest_pipelines/` replaced the earlier pipeline package. The API ingest
compatibility tree was removed in the first migration. The subsequent ownership
migration also removed `backend/processing/`, the backend asset symlink, and
unused Zarr constants. The processing wrappers' callers now use canonical
scientific modules and `tools/launchers/`.

The previous root `config/` was split among `settings/`, `environments/python/`
and deployment templates/rules. Backend catalog definitions moved to
`weather_definitions/`, database support moved to `data_access/postgres/`, and
static inputs moved to `reference_data/`. Existing external scripts using retired
paths must be updated before deployment.

Review generated units and deployment paths from the new checkout before
installation. Stop old workers before starting replacements that share outputs.
To roll back, stop replacement workers and restore the prior code and unit files
together. Weather archives, database schemas and run-state directories require
no migration. Repository edits do not restart services or change external cron.

## Where to make a change

| Desired change | Start here |
| --- | --- |
| Decode observations differently | `ingest_pipelines/common/decoders/` and the feed's `run.py` |
| Add an ingest job | `settings/ingest_jobs/job_registry.yaml` |
| Configure scheduling or LDM delivery | Service/delivery profiles and `deploy/` examples |
| Change model calculations | The model processor and `settings/field_recipes/` |
| Change numeric encoding | `settings/grid_encodings/` and the relevant writer |
| Change shared field meanings | `weather_definitions/` |
| Change database queries or schema | `data_access/postgres/` |
| Change availability discovery or delivery | `api/sources/`, `api/services/`, `api/routers/` |
| Change plotting | Frontend `domain/dataProducts/`, services and workers |
| Change static geographic inputs | `reference_data/` and the relevant asset builder |
