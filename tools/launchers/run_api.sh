#!/usr/bin/env bash
# Bound shutdown so active streams cannot indefinitely block a development reload.
set -euo pipefail
api_script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
api_repo_root="$(cd -- "$api_script_dir/../.." && pwd)"
cd "$api_repo_root"
export WEBNMAP_SFCOA_HRRR_COZOC_ROOT="/home/gblumberg/analysis/cozoc2.0/data/nomads/merged/"
exec "${WEBNMAP_BACKEND_PYTHON:-/opt/miniforge3/envs/webnmap/bin/python}" -m uvicorn \
    backend.api.main:app --host "${WEBNMAP_API_HOST:-127.0.0.1}" \
    --port "${WEBNMAP_API_PORT:-8000}" --timeout-graceful-shutdown 10 "$@"
