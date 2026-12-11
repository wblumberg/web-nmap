#!/usr/bin/env bash
# Start the development API against the local dynamical preview stores.
set -euo pipefail
preview_api_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
preview_repo_root="$(cd -- "$preview_api_dir/../.." && pwd)"
preview_env_file="${WEBNMAP_ENV_FILE:-${preview_repo_root}/.env}"
if [[ -f "$preview_env_file" ]]; then
    set -a
    source "$preview_env_file"
    set +a
fi
export WEBNMAP_DYNAMICAL_ROOT="${WEBNMAP_DYNAMICAL_PREVIEW_ROOT:-${WEBNMAP_DYNAMICAL_ROOT:-/data/store/grid/dynamical-products-preview}}"
cd "$preview_repo_root"
exec "${WEBNMAP_BACKEND_PYTHON:-/opt/miniforge3/envs/webnmap/bin/python}" -m uvicorn \
    backend.api.main:app --host 127.0.0.1 --port "${WEBNMAP_API_PORT:-8000}" --timeout-graceful-shutdown 10 "$@"
