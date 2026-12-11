#!/usr/bin/env bash
# Compatibility launcher; see docs/pipelines.md.
set -euo pipefail
compat_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
exec "$compat_root/tools/launchers/run_dynamical_preview.sh" "$@"
