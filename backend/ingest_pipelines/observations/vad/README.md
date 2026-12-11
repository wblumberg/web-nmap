# NEXRAD VAD vertical wind profile ingest

Run from this repository with the backend Python environment. The reader scans
`/data/nexrad/NVW/<SITE>/NVW_<SITE>_YYYYMMDD_HHMM.nids` recursively and inserts
profiles into TimescaleDB's `profiles` table under source `VAD_PROFILE`.
Migration `006_create_profiles.sql` must already be applied.

Use the existing environment file for database access. The standalone runner
loads `/opt/webnmap/.env` and locates the repository relative to itself, so it
works from any working directory without a hardcoded checkout path:

```sh
WEBNMAP_PYTHON=/home/gblumberg/opt/miniforge3/envs/webnmap/bin/python \
  tools/launchers/run_vad_ingest.sh --dry-run
```

Remove `--dry-run` to insert. Set `WEBNMAP_ENV_FILE` to use another environment
file; an already-exported `TIMESCALE_CONN` also works if no file exists. The
runner's Python defaults to `python` in PATH; select the backend interpreter
explicitly in scheduled jobs. Database credentials are never required on the
command line.

By default, ingest the newest two products per site within the last 20 minutes.
The longer window accounts for delayed generation/delivery of volume products.
For more history, increase **both** the lookback and per-site limit:

```sh
WEBNMAP_PYTHON=/home/gblumberg/opt/miniforge3/envs/webnmap/bin/python \
  tools/launchers/run_vad_ingest.sh \
  --lookback-minutes 60 --files-per-station 15
```

To inspect or replay individual archives irrespective of their age:

```sh
python -m backend.ingest_pipelines.observations.vad.run --dry-run --files \
  /data/nexrad/NVW/FWS/NVW_FWS_20261112_0306.nids
```

For direct module invocation without the runner, activate the backend environment
and export `TIMESCALE_CONN` first. `--write-netcdf --output-dir /path` optionally
writes summary NetCDF files; it is independent of database insertion.

## Schedule

Example user crontab entry (substitute the actual checkout/interpreter paths):

```cron
* * * * * WEBNMAP_PYTHON=/home/gblumberg/opt/miniforge3/envs/webnmap/bin/python /home/gblumberg/dev/web-nmap/tools/launchers/run_vad_ingest.sh >> /home/gblumberg/vad-ingest.log 2>&1
```

Use one scheduled VAD entry. The older combined `ingest_1min.sh` references an
obsolete checkout and environment; the standalone runner avoids those paths.
No cron or systemd jobs are installed automatically. Monitor exit status and
rotate the log. Repeated/overlapping invocations skip existing station/scan-time
rows, with a transaction advisory lock serializing cooperating profile writers.

## Decoding and timestamps

All algorithm-output table pages are read; adaptable-parameter pages are skipped.
The actual FWS regression product has 22 levels across two pages. Products
without valid wind solutions produce no rows. Corrupt products or malformed
tables cause a nonzero exit before insertion so the next run can retry.

`valid_time` is the radar **volume scan time**, including seconds, taken from
`vol_time` in the product. The filename is a fallback only if scan metadata is
missing; the ingest never substitutes the current time. Product-generation time
and source path are retained in row metadata. File selection uses the full UTC
filename timestamp; legacy `<SITE>_DDHHMM` filenames remain supported.

Units match the existing VAD API/frontend:

| Quantity | Raw NVW units | Stored units |
| --- | --- | --- |
| Profile altitude MSL | hundreds of feet | km (`100 ft = 0.03048 km`) |
| Radar elevation MSL | feet | meters |
| U/V | m/s | m/s |
| Speed and RMS | knots | knots |
| W | cm/s | cm/s |
| Slant range | nautical miles | km |
| Divergence | 10^-3/s | 10^-3/s |

Missing values become JSON null. Levels without altitude or U/V are excluded.
The `profile_format: nexrad-vad-v2` metadata identifies these corrected units.
Previously ingested profiles are not rewritten or deleted by this change.

## Fixed-height display

The frontend's 500 m, 1 km, 3 km and 6 km products use heights **AGL**. Profile
altitudes are MSL, so each requested height includes the radar's elevation.
The altitude units come from the profile metadata; missing altitude entries
retain their array positions alongside U/V. Missing station elevation or unknown
height units produce no fixed-height wind.

Wind interpolation is linear in U and V. A target requires either an exact
usable observation or usable levels on both sides separated by at most **1 km**.
This gap limit is a conservative display policy, maintained in
`frontend/src/domain/vadWinds.js`, rather than a radar retrieval quality flag.
The display never extends the bottom or top wind beyond the observed profile.
Unsupported winds remain missing; their station labels can still be shown.

The December 1, 2026 03:19–03:31 UTC audit reproduced incorrect 3/6-km
northerlies by extending shallow southeastern profiles. FFC's highest wind was
at 2.45 km AGL (351° at 27 kt), yet previously appeared at both 3 and 6 km.
Eight selected station profiles matched their raw NIDS height, U/V, direction
and speed arrays exactly. See
[`docs/benchmarks/vad-interpolation-audit.json`](../../../../docs/benchmarks/vad-interpolation-audit.json)
and the frontend VAD regression fixtures for the snapshot and validation.

The [NOAA product specification, section 12.2.4.1](https://www.roc.noaa.gov/public-documents/icds/2620003AC.pdf#page=41)
defines table heights as hundreds of feet MSL and U/V as eastward/northward m/s.

## Tests

```sh
python -m pytest -q backend/api/tests/test_vad_ingest.py
```

The checked-in binary fixture is an actual NOAA FWS NVW product from the local
LDM archive. Tests do not need `/data` or a network connection. Set `VAD_TEST_DSN`
to a **disposable** TimescaleDB/PostGIS database with migration 006 applied to
add real concurrent-insert, replay, JSONB and rollback tests. Those tests create
and delete only temporary test station IDs.

## Stage 1 canonical profile integration

VAD rows are also adapted to the shared `vertical-profile-v1` contract. The
compatibility `/api/v1/db-profiles/VAD_PROFILE` route retains its existing
GeoJSON and profile JSON fields while adding a `vertical_profile` property.
An exact `station_id` query parameter supports bounded station history.

The canonical VAD representation:

- preserves MSL geopotential height as the independent wind coordinate;
- retains earth-relative U/V, direction, speed, vertical velocity, RMS,
  divergence, slant range, and elevation-angle variables;
- derives 0–1 km and 0–3 km AGL mean-wind diagnostics on the backend;
- reports station elevation explicitly and never invents pressure or
  thermodynamic sample sets;
- carries the database-ingest `profile_id` and `revision` unchanged;
- retains valid coverage beyond the former 30-level frontend hodograph limit.

No database migration or separate ingestion pipeline is introduced by this
Stage 1 adapter. The existing NEXRAD NVW writer remains authoritative, and the
existing compatibility route remains the public delivery path until Stage 4.
