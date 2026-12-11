#!/usr/bin/env bash
set -euo pipefail
mrms_script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
mrms_repo_root="$(cd -- "$mrms_script_dir/../.." && pwd)"
cd "$mrms_repo_root"
exec "${WEBNMAP_MRMS_PYTHON:-/opt/miniforge3/envs/webnmap/bin/python}" \
    -m backend.ingest_pipelines.imagery.mrms.run "$@"
