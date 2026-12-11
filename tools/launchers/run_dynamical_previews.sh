#!/usr/bin/env bash
# Generate small CONUS previews using the dedicated conda environment.
set -euo pipefail
forecast_script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
forecast_repo_root="$(cd -- "$forecast_script_dir/../.." && pwd)"
forecast_python="${WEBNMAP_MODEL_INGEST_PYTHON:-${WEBNMAP_DYNAMICAL_PYTHON:-}}"
if [[ -z "$forecast_python" ]]; then
    forecast_python=/opt/miniforge3/envs/webnmap-model-ingest/bin/python
    if [[ ! -x "$forecast_python" ]]; then forecast_python=/opt/miniforge3/envs/webnmap-dynamical/bin/python; fi
fi
forecast_root="${WEBNMAP_DYNAMICAL_PREVIEW_ROOT:-/data/store/grid/dynamical-preview}"
if [[ ! -x "$forecast_python" ]]; then
    echo 'Create webnmap-model-ingest from environments/python/model_ingest.yaml or set WEBNMAP_MODEL_INGEST_PYTHON.' >&2
    exit 1
fi
if [[ $# -eq 0 ]]; then set -- gefs050; fi
if [[ "$1" == '--all' ]]; then set -- gefs050 gefs025 ifs_ens aifs_ens gfs_deterministic; fi
cd "$forecast_repo_root"
for forecast_model in "$@"; do
    case "$forecast_model" in
        gefs025|gefs050|ifs_ens|aifs_ens|gfs_deterministic) ;;
        *) echo "Unknown preview model: $forecast_model" >&2; exit 2 ;;
    esac
    forecast_args=(--config "$forecast_repo_root/settings/field_recipes/dynamical_org/previews/basic_fields/${forecast_model}_conus.yaml"
                   --output-root "$forecast_root" --workers "${WEBNMAP_DYNAMICAL_WORKERS:-2}")
    if [[ -n "${WEBNMAP_FORECAST_CYCLE:-}" ]]; then forecast_args+=(--cycle "$WEBNMAP_FORECAST_CYCLE"); fi
    "$forecast_python" -m backend.ingest_pipelines.forecasts.dynamical.dynamical_forecasts "${forecast_args[@]}"
done
