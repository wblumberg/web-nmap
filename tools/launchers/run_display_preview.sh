#!/usr/bin/env bash
# Serve the opt-in display-v1 data on an isolated API port.
set -euo pipefail
display_script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
display_repo_root="$(cd -- "$display_script_dir/../.." && pwd)"
display_env_file="${WEBNMAP_ENV_FILE:-${display_repo_root}/.env}"
if [[ -f "$display_env_file" ]]; then
    set -a
    source "$display_env_file"
    set +a
fi
export WEBNMAP_DYNAMICAL_ROOT="${WEBNMAP_DISPLAY_MODEL_ROOT:-/data/store/grid/dynamical-display-v1}"
export WEBNMAP_SFCOA_HRRR_ROOT="${WEBNMAP_DISPLAY_SFCOA_ROOT:-/data/store/grid/spc/sfcoa-hrrr-display-v1}"
cd "$display_repo_root"
exec "${WEBNMAP_BACKEND_PYTHON:-/opt/miniforge3/envs/webnmap/bin/python}" -m uvicorn \
    backend.api.main:app --host 127.0.0.1 --port "${WEBNMAP_DISPLAY_API_PORT:-8001}" --timeout-graceful-shutdown 10 "$@"
