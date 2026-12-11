#!/usr/bin/env bash
# Full requested product suites; --preview keeps all fields but only F000/F006/F012.
set -euo pipefail
products_script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
products_repo_root="$(cd -- "$products_script_dir/../.." && pwd)"
products_python="${WEBNMAP_MODEL_INGEST_PYTHON:-${WEBNMAP_DYNAMICAL_PYTHON:-}}"
if [[ -z "$products_python" ]]; then
    products_python=/opt/miniforge3/envs/webnmap-model-ingest/bin/python
    if [[ ! -x "$products_python" ]]; then products_python=/opt/miniforge3/envs/webnmap-dynamical/bin/python; fi
fi
products_config_dir="$products_repo_root/settings/field_recipes/dynamical_org/operational"
products_default_root='/data/store/grid/dynamical'
products_dry=()
products_models=()
products_logging=()
while [[ $# -gt 0 ]]; do
    products_arg="$1"
    case "$products_arg" in
        --all) products_models=(gefs050 ifs_ens gfs hrrr rrfs) ;;
        --preview) products_config_dir="$products_repo_root/settings/field_recipes/dynamical_org/previews/full_suites"; products_default_root='/data/store/grid/dynamical-products-preview' ;;
        --dry-run) products_dry=(--dry-run) ;;
        --verbose|-v|--quiet|-q|--progress-interval=*) products_logging+=("$products_arg") ;;
        --progress-interval)
            if [[ $# -lt 2 ]]; then echo '--progress-interval requires seconds' >&2; exit 2; fi
            products_logging+=("$products_arg" "$2"); shift ;;
        gefs050|ifs_ens|gfs|hrrr|hrrr48|hrrr18|rrfs|rrfs84|rrfs18|rrfs_subhourly) products_models+=("$products_arg") ;;
        *) echo "Unknown model/option: $products_arg" >&2; exit 2 ;;
    esac
    shift
done
if [[ ${#products_models[@]} -eq 0 ]]; then products_models=(gefs050 ifs_ens gfs hrrr rrfs); fi
cd "$products_repo_root"
for products_model in "${products_models[@]}"; do
    if [[ "$products_model" == rrfs || "$products_model" == ifs_ens || "$products_model" == gfs || "$products_model" == gefs050 || "$products_model" == hrrr ]]; then
        products_args=(--output-root "${WEBNMAP_DYNAMICAL_PRODUCTS_ROOT:-$products_default_root}" "${products_dry[@]}")
        if [[ -n "${WEBNMAP_DYNAMICAL_WORKERS:-}" ]]; then products_args+=(--workers "$WEBNMAP_DYNAMICAL_WORKERS"); fi
        if [[ "$products_config_dir" == */previews/full_suites ]]; then products_args+=(--preview); fi
        if [[ -n "${WEBNMAP_FORECAST_CYCLE:-}" ]]; then products_args+=(--cycle "$WEBNMAP_FORECAST_CYCLE"); fi
        products_args+=("${products_logging[@]}")
        "$products_repo_root/webnmap" ingest run "$products_model" -- "${products_args[@]}"
        continue
    fi
    products_args=(--config "$products_config_dir/${products_model}_conus.yaml"
        --output-root "${WEBNMAP_DYNAMICAL_PRODUCTS_ROOT:-$products_default_root}"
        --workers "${WEBNMAP_DYNAMICAL_WORKERS:-2}" --incremental "${products_dry[@]}")
    if [[ -n "${WEBNMAP_FORECAST_CYCLE:-}" ]]; then products_args+=(--cycle "$WEBNMAP_FORECAST_CYCLE"); fi
    products_args+=("${products_logging[@]}")
    "$products_python" -m backend.ingest_pipelines.forecasts.dynamical.dynamical_forecasts "${products_args[@]}"
done
