#!/usr/bin/env bash
# One NOMADS polling pass; invoke every five minutes from a scheduler.
set -euo pipefail
sfcoa_fetch_script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
exec "$sfcoa_fetch_script_dir/run_sfcoa_hrrr_ingest.sh" --fetch "$@"
