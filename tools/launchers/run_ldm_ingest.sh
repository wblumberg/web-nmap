#!/usr/bin/env bash
# Stable entry point: /opt/webnmap-adapters/webnmap-ldm dev|prod PROFILE [options]
set -euo pipefail
umask 027

ldm_deployment="${1:-}"
ldm_profile="${2:-}"
if [[ ! "$ldm_deployment" =~ ^[A-Za-z0-9_-]+$ || ! "$ldm_profile" =~ ^[A-Za-z0-9_-]+$ ]]; then
    echo 'Usage: webnmap-ldm DEPLOYMENT PROFILE [--dry-run|--execute] [--file PATH] [--plan] [-- decoder options]' >&2
    exit 64
fi
shift 2
ldm_env_file="${WEBNMAP_LDM_CONFIG_DIR:-/home/ldm/etc/webnmap}/${ldm_deployment}.env"
if [[ ! -r "$ldm_env_file" ]]; then
    echo "LDM deployment environment is not readable: $ldm_env_file" >&2
    exit 78
fi
# A previous shell/deployment must not supply another database, output root,
# interpreter, or registry. These values belong in the selected private file.
while IFS= read -r ldm_variable; do
    unset "$ldm_variable"
done < <(compgen -v WEBNMAP_ || true)
unset TIMESCALE_CONN XDG_CACHE_HOME MPLCONFIGDIR PYTHONPATH PYTHONHOME
set -a
source "$ldm_env_file"
set +a
: "${WEBNMAP_CODE_ROOT:?Set WEBNMAP_CODE_ROOT in the deployment file}"
: "${WEBNMAP_BACKEND_PYTHON:?Set WEBNMAP_BACKEND_PYTHON in the deployment file}"
: "${WEBNMAP_STATE_ROOT:?Set WEBNMAP_STATE_ROOT in the deployment file}"
: "${WEBNMAP_LDM_LOG_ROOT:?Set WEBNMAP_LDM_LOG_ROOT in the deployment file}"
if [[ ! -x "$WEBNMAP_BACKEND_PYTHON" || ! -r "$WEBNMAP_CODE_ROOT/backend/ingest_pipelines/ldm.py" ]]; then
    echo 'The selected Python interpreter or LDM runner is not accessible' >&2
    exit 78
fi
export WEBNMAP_LDM_DRY_RUN="${WEBNMAP_LDM_DRY_RUN:-1}"
export PYTHON_DOTENV_DISABLED=1
export XDG_CACHE_HOME="${XDG_CACHE_HOME:-$WEBNMAP_STATE_ROOT/cache}"
export MPLCONFIGDIR="${MPLCONFIGDIR:-$XDG_CACHE_HOME/matplotlib}"
mkdir -p "$XDG_CACHE_HOME" "$MPLCONFIGDIR"
cd "$WEBNMAP_CODE_ROOT"
exec "$WEBNMAP_BACKEND_PYTHON" -u -m backend.ingest_pipelines ldm run "$ldm_profile" "$@"
