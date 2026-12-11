# NHC ATCF and NCEP Ensemble Tracker

Both feeds reuse `backend/ingest_pipelines/observations/cyclones/writer.py`, the
`atcf_tracks` TimescaleDB/PostGIS table, the geometry API, and the frontend
ATCF product framework. Existing product identifiers and `ATCF_TRACKS`
remain compatible. The second source is `ENSEMBLE_TRACKER`.

## Inputs and identities

- [NHC public A-decks](https://ftp.nhc.noaa.gov/atcf/aid_public/): season/storm
  `.dat.gz` snapshots, including official forecasts, deterministic and ensemble aids.
- [NCEP Ensemble Tracker](https://nomads.ncep.noaa.gov/pub/data/nccf/com/ens_tracker/prod/):
  `FAMILY.YYYYMMDD/HH/tctrack/*.trackatcfunix` for GEFS, Canadian (CMCE),
  FNMOC (FENS), GFS, AIGEFS, AIGFS and HGEFS. Discovery uses a 48-hour
  initialization lookback by default. A missing cycle directory is not a failed ingest.
- [NHC technique metadata](https://ftp.nhc.noaa.gov/atcf/docs/nhc_techlist.dat)
  supplies human-readable aid names. Cached names and raw technique codes
  remain usable if that metadata is unavailable.

The NWS [Ensemble Tracker product description](https://www.weather.gov/media/notification/pdf_2026/scn26-37_ENS_tracker_v1.3.8.pdf)
documents the AI/hybrid products. Inspected December 4/5, 2026 samples include
compact and extended variants for AIGEFS/AIGFS with the same positions. The
extended `a000p`/`agfsp` files take precedence over compact duplicates. HGEFS
currently supplies a mean track; the app does not invent hybrid member tracks.
Spread, probability and genesis formats are a subsequent milestone, not decoded
by this track ingester.

Every published position retains source, file URL, raw technique, family,
member/control/mean classification, cycle, lead, UTC valid time, wind in knots,
pressure in mb and available wind radii in nautical miles. Each distinct raw
radius record remains in JSONB, while one position is drawn per model/lead.
Unknown or zero wind/pressure values become missing; zero radius values remain
unchanged. Longitudes are normalized to [-180, 180).

NHC storm identities retain the season from the deck filename. Tracker identities
are scoped to family/initialization/basin/storm number. No cross-feed storm
association or southern-hemisphere season is guessed. Unknown techniques remain
available by their original code.

## Ingest commands

Run these from the repository root, with `TIMESCALE_CONN` set to the intended
database. Use the pipeline CLI so the normal runtime, locks and status apply.

```bash
./webnmap ingest run cyclones -- --dry-run --year 2026 --storm AL102026
./webnmap ingest run cyclones -- --year 2026 --storm AL102026
./webnmap ingest run ensemble-tracker -- --dry-run --families gefs,aigefs --cycle 2026120500
./webnmap ingest run ensemble-tracker -- --families gefs,aigefs --cycle 2026120500
# All supported tracker families, recent cycles:
./webnmap ingest run ensemble-tracker
```

`--dry-run` discovers remote files but does not download track bodies or write
database/state files. Local files are decoded and counted without publication:

```bash
./webnmap ingest run cyclones -- --input-file /tmp/aal102026.dat.gz --dry-run
./webnmap ingest run ensemble-tracker -- --input-file /tmp/ac00.t18z.cyclone.trackatcfunix --family gefs --cycle 2026120418 --dry-run
```

Additional controls include `--input-dir`, `--lookback-hours`, `--max-files`,
`--request-interval`, `--force`, `--state-root`, and `--persist-files`.
The compatibility `--min-age-hours` option skips files newer than its cutoff;
it is not a recent-data selection option.

State defaults to `${WEBNMAP_STATE_ROOT:-/data/store/state}/atcf-nhc` or
`.../ensemble-tracker`. Use a separate state root for every target database.
Conditional HTTP validators and content hashes are saved only after a successful
transaction. Unchanged files do not produce ingest-duration samples. File
downloads and parsing sit within the existing productive-work telemetry scope.
Malformed/truncated files fail with a URL and record number; existing data survive.
An empty tracker file leaves existing data intact and is checked again next run.

Updates replace only the same source/file snapshot in a transaction. Source-level
PostgreSQL advisory locks prevent overlapping writers from interleaving. New
imports also replace legacy rows without file provenance for represented aid/cycle
groups. Healthy data from another file or source remain intact.

## Webapp and API

In the dataset selector, open **Miscellaneous → Cyclone Tracks**, choose NHC
ATCF or NCEP Ensemble Tracker, then select a **Cyclone Tracks** product. The
cycle picker and basin, storm, family, model/member and member-type filters use
the available database inventory. Filters persist when editing/saving a layer.

- **Full Tracks** products show complete forecast paths. When dominant, their
  timeline loops initialization cycles up to the selected cycle.
- **Forecast Points** products show positions at each available lead within
  the selected initialization. When overlaid on other forecast data they use
  the selected cycle and that frame's valid time, never a rounded/clamped lead.
- The GEFS member product includes AC00 and AP01–AP30; supplied means are
  separate. Family/member selection also applies to the other ensembles.
- Sampling full tracks reports the nearest actual forecast vertex and its
  initialization, valid time, wind and pressure. Missing winds draw gray.
- Dateline crossings are split for map rendering. Added seam vertices do not
  become forecast points. Intensity arrays stay aligned with the rendered geometry.

The retained legacy **Best Track** product requires separately ingested BEST
records. NHC A-decks alone do not supply an observed best-track history;
B-deck ingestion/history reconstruction is not part of this restoration.

```text
GET /api/v1/catalog/{source}/track_options?cycle=YYYYMMDDHH
GET /api/v1/catalog/{source}/cycles?family=gefs&members_only=true
GET /api/v1/catalog/{source}/cycles/{cycle}/fhrs?model=AC00
GET /api/v1/geometries/{source}/features?cycle=YYYYMMDDHH&family=gefs
GET /api/v1/geometries/{source}/features?cycle=YYYYMMDDHH&fhr=24&model=AC00
```

Discovery and geometry requests honor `basin`, `storm_id`, `storm_uid`, `family`,
`model`, `model_prefix`, `role`, `members_only`, `forecast_only`, `exclude_best`.
An omitted cycle resolves to the latest cycle with matching tracks. A nonexistent
model never silently selects another model's cycle. Full-track bounding boxes
filter complete geometries rather than deleting vertices. Polygon simplification
is intentionally not applied to track geometry/intensity arrays.

## Validation and deployment

Small selected NOAA records and source URLs/hashes are under
`backend/ingest_pipelines/tests/fixtures/atcf/`; these are regression fixtures, not a
weather archive. Unit tests require no live database. PostGIS integration tests
require an explicit `WEBNMAP_ATCF_TEST_DSN`; each test creates and drops a uniquely
named schema. They never implicitly use `TIMESCALE_CONN` for writes. Integration
tests exercise the existing table schema on PostGIS; hypertable creation itself
is not exercised by a plain PostGIS test server.

```bash
/opt/miniforge3/envs/webnmap/bin/python -m pytest -q backend/ingest_pipelines/tests/test_atcf.py backend/ingest_pipelines/tests/test_cli.py backend/ingest_pipelines/tests/test_ingest_telemetry.py backend/ingest_pipelines/tests/test_ingest_status.py
# To also exercise transactions and actual API endpoints:
WEBNMAP_ATCF_TEST_DSN=postgresql+asyncpg://USER:PASSWORD@HOST/ISOLATED_DB /opt/miniforge3/envs/webnmap/bin/python -m pytest -q backend/ingest_pipelines/tests/test_atcf.py
cd frontend
npm test -- --run src/__tests__/atcf.test.js src/__tests__/geometryFrames.test.js src/__tests__/modelCycleLock.test.js src/__tests__/spcRefsProducts.test.js src/__tests__/catalogInventoryCache.test.js src/__tests__/sourceRetention.test.js
npm run build
# Optional browser harness, served with an isolated fixture API:
./node_modules/.bin/webpack --config scripts/atcf-smoke.webpack.cjs
```

The Firefox smoke harness uses the December 4/5 tracker fixtures and checks
selection/edit persistence, actual API full-track/forecast-point responses,
visible WebGL output and sampling. Its bundle is emitted under `/tmp`.

Before a live rollout, confirm the target database/state directories and check
that migration `007_create_atcf_tracks.sql` is installed. No new columns are
required. Reload the API/frontend, run a bounded ingest for one NHC storm and
one tracker cycle, verify both display modes, then enable the desired polling.
No timer or crontab is installed by these source changes. Stop the new job and
remove its source layer to roll back operational use; stored track data need not
be deleted.

## ECMWF dependency preparation

The `webnmap-model-ingest` environment in
[`model_ingest.yaml`](../environments/python/model_ingest.yaml) includes the ECMWF
open-data client, ecCodes BUFR library/Python bindings and track interchange
packages. These are prerequisites for a future ECMWF cyclone-track pipeline;
the current ATCF and Ensemble Tracker jobs do not yet ingest ECMWF BUFR tracks.
See [the environment guide](../environments/python/README.md#model-ingest-and-ecmwf-cyclone-tracks)
for creation, interpreter selection and legacy-override compatibility.
