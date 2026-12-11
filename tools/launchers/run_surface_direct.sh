#!/usr/bin/env bash
# Direct LDM PIPE -close consumer. Install a copy outside the LDM versioned bin/.
set -euo pipefail
umask 027

surface_kind="${1:-}"
case "$surface_kind" in
    metar|marine) shift ;;
    *) echo 'Usage: webnmap-surface-direct metar|marine [ingest options]' >&2; exit 64 ;;
esac

surface_env_file="${WEBNMAP_ENV_FILE:-/home/ldm/etc/webnmap-surface.env}"
if [[ ! -r "$surface_env_file" ]]; then
    echo "Surface ingest environment is not readable: $surface_env_file" >&2
    exit 78
fi
# Require this file to choose the database, rather than inheriting another
# checkout's connection from the calling shell or LDM environment.
unset TIMESCALE_CONN
set -a
source "$surface_env_file"
set +a
: "${WEBNMAP_SURFACE_CODE_ROOT:?Set WEBNMAP_SURFACE_CODE_ROOT in the surface environment file}"
: "${WEBNMAP_PYTHON:?Set WEBNMAP_PYTHON to the backend Python interpreter}"

surface_dry_run="${WEBNMAP_SURFACE_DRY_RUN:-1}"
case "$surface_dry_run" in 0|1) ;; *) echo 'WEBNMAP_SURFACE_DRY_RUN must be 0 or 1' >&2; exit 78 ;; esac
for surface_argument in "$@"; do
    if [[ "$surface_argument" == '--dry-run' ]]; then surface_dry_run=1; fi
done
if [[ "$surface_dry_run" == 0 && -z "${TIMESCALE_CONN:-}" ]]; then
    echo 'Set TIMESCALE_CONN explicitly in the surface environment file before enabling writes' >&2
    exit 78
fi
if [[ ! -x "$WEBNMAP_PYTHON" || ! -r "$WEBNMAP_SURFACE_CODE_ROOT/backend/ingest_pipelines/observations/surface/run.py" ]]; then
    echo 'The selected backend Python or surface decoder is not accessible' >&2
    exit 78
fi

export XDG_CACHE_HOME="${XDG_CACHE_HOME:-/home/ldm/var/cache/webnmap-surface}"
export MPLCONFIGDIR="${MPLCONFIGDIR:-$XDG_CACHE_HOME/matplotlib}"
mkdir -p "$XDG_CACHE_HOME" "$MPLCONFIGDIR"
# python-dotenv 1.2.4 in this host's backend environment supports this flag.
# The ldm-owned file above is authoritative; never open the checkout's private
# root .env (which can contain unrelated provider credentials).
export PYTHON_DOTENV_DISABLED=1

surface_args=(ingest --type "$surface_kind")
if [[ -n "${WEBNMAP_SURFACE_STATIONS:-}" ]]; then
    if [[ ! -r "$WEBNMAP_SURFACE_STATIONS" ]]; then echo 'Surface station CSV is not readable' >&2; exit 78; fi
    surface_args+=(--stations "$WEBNMAP_SURFACE_STATIONS")
fi
if [[ "$surface_dry_run" == 1 ]]; then surface_args+=(--dry-run); fi
surface_timeout="${WEBNMAP_SURFACE_TIMEOUT_SECONDS:-60}"
if [[ ! "$surface_timeout" =~ ^[1-9][0-9]*$ ]]; then echo 'Surface timeout must be positive integer seconds' >&2; exit 78; fi
cd "$WEBNMAP_SURFACE_CODE_ROOT"
exec >> "${WEBNMAP_SURFACE_LOG:-/home/ldm/var/logs/webnmap-surface.log}" 2>&1
exec /usr/bin/timeout --signal=TERM --kill-after=5s "${surface_timeout}s" \
    "$WEBNMAP_PYTHON" -u -m backend.ingest_pipelines.observations.surface.run \
    "${surface_args[@]}" "$@" -
