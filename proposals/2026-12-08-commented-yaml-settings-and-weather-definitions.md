# Commented YAML for maintained settings and weather definitions

Date: 2026-12-08  
Origin: AI-assisted infrastructure proposal requested by the project owner  
Status: Implemented locally; operational deployment not performed

## Problem and decision

JSON made operator settings and scientific recipes difficult to annotate. Use
commented YAML for maintained configuration. Keep JSON where it is a frontend
consumer artifact, publication/storage contract, generated inventory or runtime
record. The owning directory and consumer determine the format.

## Scope

Forty-four files were converted without changing their parsed scientific or
operational values, apart from updating explanatory path references:

| Group | Files | Format |
| --- | ---: | --- |
| Ingest jobs, profiles, limits, retention and local examples | 7 | YAML |
| Basic, operational, preview and experimental field recipes | 27 | YAML |
| Numeric encoding profiles | 7 | YAML |
| SfcOA surface, wind and diagnostic definitions | 3 | YAML |

All 41 maintained JSON documents under `settings/` become `.yaml`. The three
SfcOA definitions under `backend/weather_definitions/` become `.yaml`.
Existing Conda environment specifications and runtime selection already use YAML.

These files remain JSON:

- `backend/weather_definitions/cozoc.json`, directly imported by browser products.
- `backend/weather_definitions/dynamical_products.generated.json`, a generated
  inventory consumed by frontend validation.
- Browser-generated metadata, GeoJSON/TopoJSON, Zarr metadata and `webnmap.json`.
- Status, metrics, run history, saved provider responses and representative data
  fixtures.

## Readers and compatibility

`backend/configuration_io.py` provides `load_document` and `dump_document`.
Readers reject duplicate keys, unsafe YAML tags, non-string keys, non-finite
numbers and recursive aliases. Timestamp-like values remain strings. Only
explicit `true` and `false` receive implicit boolean typing. Existing schema and
scientific validation remains in the owning modules; retention additionally
rejects a non-boolean `enabled` value.

The job registry, service/delivery/resource/retention settings, recipe reader,
encoding reader and SfcOA definition reader use YAML. Runtime interpreter settings
use the same loader. JSON output options remain JSON.

Canonical local overlays are `.local.yaml`. Mapping merge, list replacement and
explicit-file precedence are preserved. Existing `WEBNMAP_*_FILE` names remain
unchanged. Explicit legacy JSON files still load. Existing `.local.json` overlays
load with a warning if there is no YAML equivalent; both formats present together
are an error. Ignore rules protect both private overlay names during migration.

CLI discovery now requires PyYAML from the declared Conda environment. Tests
verify it remains independent of scientific/decoder imports; site-packages-free
Python is no longer the discovery contract.

## Comments and generated material

Comments explain operational effects rather than merely repeating key names:

- Retention eligibility, protected newest stores, idle-time guards and roots.
- Service execution modes, intervals, native argument ordering and dependencies.
- Delivery framing, input contracts, concurrency and separate waiting/execution
  timeouts.
- Shared CPU/RAM budget, worker estimates and native threads.
- Field units, selectors, statistical operations, valid-member requirements and
  forecast-hour semantics.
- Numeric precision, physical scaling and compression.

The model generator writes operational and full-suite preview recipes as YAML.
Its comments are emitted by a shared writer, so the standard explanations survive
regeneration. Extra handwritten comments in generated files require moving into
the comment map or owning generator to become durable. The migration converts
existing checked-in recipes directly and does not regenerate scientific settings
or discard custom contour configuration.

Frontend production code keeps JSON consumption. Only SfcOA frontend tests parse
YAML, using a development-only `yaml` dependency. The browser bundle receives no
YAML loader for this migration. PyYAML is explicitly declared for model ingest.

## Scientific and operational invariants

Conversion compares the parsed YAML with the pre-migration JSON. Recipe hashes
continue to use normalized parsed content, making comments and formatting
irrelevant to product identity. Metadata formats, dimensions, units, source/job
IDs and publication paths are unchanged. No published store or SQL schema is
rewritten. No retention job, service restart, live ingest or cleanup is executed.

## Validation

- Compare all 44 converted documents with the saved pre-migration parsed values.
- Test duplicates, unsafe tags, scalar types, non-finite values and error paths.
- Test local overlay merging, legacy compatibility, conflicting overlays and
  explicit override precedence.
- Verify comments do not affect recipe fingerprints and generator output
  includes reproducible comments.
- Run pipeline/API suites with database/LDM integration opt-ins disabled.
- Run SfcOA frontend tests, shared-definition/preview tests and the frontend build.
- Check canonical settings references, documentation links and Git whitespace.

Existing unrelated suite failures and the FAA collection issue should be reported
separately from migration regressions.

## Deployment and rollback

Update external command/configuration references to the new YAML paths. Review
local overlays before deployment; the compatibility warning identifies legacy
files that still need conversion. JSON publication and runtime-record paths need
no migration. Restore the prior code and maintained JSON configuration together
for rollback, while keeping operational data/state intact. Resolve local overlay
formats deliberately so that an old overlay is not silently lost.

See [settings editing guidance](../settings/README.md) and
[backend architecture](../backend/ARCHITECTURE.md) for current ownership.

## Local validation results

All 44 conversions were compared to the pre-migration parsed JSON. Values match;
only explanatory local-overlay path strings changed. Frontend-consumed Cozoc
and generated model-inventory JSON files remain byte-identical.

- Backend regression: 684 passed, 18 skipped, 7 known pre-existing failures.
  These concern retention defaults, registry/service coverage, inventory refresh,
  model generated-definition checks and MRMS catalog/precision expectations.
  The existing FAA collection error was excluded.
- Focused loader/CLI/delivery checks: 40 passed.
- SfcOA, Cozoc and preview-generation frontend checks: 21 passed.
- Frontend production build passed with existing bundle-size warnings.
- API imports and OpenAPI generation passed; all 48 paths were produced.
- Canonical CLI discovery, database inspection help, documentation links,
  Python parsing and `git diff --check` passed.

Representative verification commands (from the repository root, except the
frontend commands):

```sh
# Database/LDM integration opt-ins were cleared for the regression run.
/opt/miniforge3/envs/webnmap/bin/python -m pytest -q backend/ingest_pipelines/tests backend/api/tests --ignore=backend/api/tests/test_faa_asdi_ingest.py
/opt/miniforge3/envs/webnmap/bin/python -m pytest -q backend/ingest_pipelines/tests/test_configuration_io.py backend/ingest_pipelines/tests/test_configuration.py backend/ingest_pipelines/tests/test_cli.py backend/ingest_pipelines/tests/test_ldm.py
./webnmap ingest list --json
./webnmap ldm list
./webnmap db inspect --help
git diff --check
```

From `frontend/`:

```sh
/opt/miniforge3/envs/webnmap/bin/node node_modules/vitest/vitest.mjs run src/__tests__/sfcoaHrrr.test.js src/__tests__/sfcoaHrrrComposites.test.js src/__tests__/productPreviewGenerator.test.js src/__tests__/cozoc.test.js
PATH=/opt/miniforge3/envs/webnmap/bin:$PATH npm run build
```
