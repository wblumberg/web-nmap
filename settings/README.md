# Maintained application settings

Use YAML for operator-maintained settings and field recipes. Comments explain
behavior, units and consequences; they are not runtime values. Frontend JSON,
Zarr metadata, publication manifests, and runtime records retain their data formats.

| Location | Responsibility |
| --- | --- |
| `ingest_jobs/job_registry.yaml` | Executable jobs, implementation modules and runtimes |
| `ingest_jobs/service_profiles.yaml` | Execution kind, dependencies, native arguments and intervals |
| `ingest_jobs/delivery_profiles.yaml` | LDM input/framing contracts, waiting slots and timeouts |
| `ingest_jobs/resource_limits.yaml` | Shared CPU/RAM budget and per-job worker requests |
| `ingest_jobs/retention_policies.yaml` | Processed/input retention eligibility and protection rules |
| `field_recipes/` | Scientific field selections, calculations and forecast horizons |
| `grid_encodings/` | Precision, packing, scaling and compression profiles |
| `python_runtimes.yaml` | Interpreter selection and environment YAML references |

## Local overrides

Copy an example to a matching ignored `.local.yaml`, for example
`ingest_jobs/service_profiles.local.yaml`. Mappings merge recursively; lists and
scalar values replace their base values. A complete alternate file selected by
`WEBNMAP_SERVICES_FILE`, `WEBNMAP_RETENTION_FILE`, `WEBNMAP_LDM_FILE`, or
`WEBNMAP_RESOURCES_FILE` bypasses the local overlay. Existing override variable
names are unchanged. Exported environment values continue to take precedence.

Legacy explicitly selected JSON files still load. A legacy `.local.json` overlay
also loads with a migration warning when no YAML overlay exists; having both
formats for one overlay is an error. Both remain Git-ignored to protect private
settings. Repository-maintained configuration has one canonical YAML copy.

## Editing rules

- Use `true` and `false` for booleans. Quote timestamps and ambiguous text such
  as `on`, `off`, `yes`, and `no`; these words are treated as strings.
- Use `null` for an unset value. Durations such as `15m` and `2d` are strings.
- Keep units and pressure selectors explicit. Changing a storage type is a
  scientific precision decision, distinct from compression.
- Duplicate keys, non-string mapping keys, unsafe tags, recursive aliases and
  non-finite numbers are rejected. Do not use YAML merge keys.
- Keep credentials in private environment/deployment settings.
- Job/API discovery requires PyYAML, included in the Conda environments. It
  still does not import NumPy, xarray, SQLAlchemy or weather decoders.

Readers use `backend/configuration_io.py`. Existing domain-specific validation
still checks recipes, numeric encodings, resources and delivery contracts.
Configuration schema versions and job/source IDs did not change in the migration.

## Generated recipes and comments

Model-suite generators emit commented YAML for operational and full-suite preview
recipes through `dump_document(..., kind='recipe')`. Reproducible explanatory
comments live in `backend/configuration_io.py`; scientific defaults live in the
model generators. Extra handwritten comments in generated files are not preserved
by regeneration. Maintain durable changes in the owning generator or comment map.
Basic-field and experimental recipes retain their existing ownership.

Do not regenerate operational suites merely to convert formats: conversion must
preserve existing checked-in customizations, including `stored_contours`.
Publication fingerprints use normalized parsed content, so changing comments or
formatting alone does not change a forecast recipe's identity.

This migration does not change retention values, enable cleanup, start services,
apply SQL migrations or rewrite existing weather stores. Review planned commands
and any installed external references before operational deployment.
