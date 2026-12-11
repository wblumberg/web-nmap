#!/usr/bin/env bash
# Run from any working directory. WEBNMAP_PYTHON can select the backend Conda environment.
set -euo pipefail

vad_script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
vad_repo_root="$(cd -- "${vad_script_dir}/../.." && pwd)"
vad_env_file="${WEBNMAP_ENV_FILE:-${vad_repo_root}/.env}"

if [[ -f "$vad_env_file" ]]; then
    set -a
    source "$vad_env_file"
    set +a
fi
: "${TIMESCALE_CONN:?Set TIMESCALE_CONN or WEBNMAP_ENV_FILE to the WebNMAP environment file}"

cd "$vad_repo_root"
exec "${WEBNMAP_PYTHON:-python}" -m backend.ingest_pipelines.observations.vad.run "$@"
