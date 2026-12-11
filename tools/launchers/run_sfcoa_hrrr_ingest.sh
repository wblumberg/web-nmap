#!/usr/bin/env bash
# Import local SPC SFCOA-HRRR files; arguments match the sfcoa-hrrr pipeline.
set -euo pipefail
sfcoa_script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
sfcoa_repo_root="$(cd -- "$sfcoa_script_dir/../.." && pwd)"
cd "$sfcoa_repo_root"
# The pipeline CLI loads the checkout .env and records job status.
exec "${WEBNMAP_BACKEND_PYTHON:-/opt/miniforge3/envs/webnmap/bin/python}" \
    -m backend.ingest_pipelines ingest run sfcoa-hrrr -- "$@"
