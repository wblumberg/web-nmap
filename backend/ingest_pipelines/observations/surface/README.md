# Raw surface reports from LDM to WebNMAP

For active development alongside `/opt/webnmap`, see
[development/production separation](../../../../docs/development-production.md).
It covers isolated databases and spools, manually sourced dev settings, and a
development API on port 8001. Running this decoder from a different checkout
does not by itself select a different database or queue.

`backend.ingest_pipelines.observations.surface.run` decodes incoming **text bulletins** directly into the existing
TimescaleDB/PostGIS `points` hypertable. It has no GEMPAK executable, shared
library or installation dependency. Station metadata is supplied through MetPy
or a standalone CSV. Historical `.gem` ingestion has been retired.

Supported inputs:

| Reports | Decoder | WebNMAP source |
| --- | --- | --- |
| METAR and SPECI | MetPy, plus standard US temperature/pressure/precipitation remarks | `SAO` |
| BBXX FM-13 SHIP, including fixed buoys | pymetdecoder | `SHIP` |
| CMAN | Station CSV plus FM-13 surface sections | `SHIP` |
| ZZYY FM-18 drifting buoys | Python section 0 and surface sections 1/2 | `SHIP` |

This is **not complete DCMETR/DCMSFC parity**. Legacy SAO, Coast Guard tabular
reports, BUFR, and other binary formats are unsupported and fail visibly. FM-18
subsurface/profile sections and QC groups are preserved as raw groups, without
interpreting their quality flags or producing profile rows. FM-13 national
extensions are preserved, with `11fff`/`22fff` additionally exposed as extrapolated
wind speeds. Other library-decoded groups remain in `properties.decoded`.
METAR remarks beyond the explicitly mapped groups remain in `remarks`.
Test representative local feed products before enabling unattended ingestion.

## Dependencies and schema

From the repository root, in the backend Python environment:

```sh
conda env update -f environments/python/backend.yaml
```

For an existing WebNMAP database with migrations 001 and 004 applied, have the
administrator apply:

```sh
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f backend/data_access/postgres/migrations/013_surface_identity.sql
```

`DATABASE_URL` is a psql-compatible PostgreSQL URI. The worker uses the existing
`TIMESCALE_CONN` SQLAlchemy/asyncpg setting, for example
`postgresql+asyncpg://INGEST_USER:PASSWORD@localhost:5432/DBNAME`.
The ingest role needs SELECT, INSERT, UPDATE on `points` and sequence access.

`ProgrammingError` with SQLSTATE `42P10` means the writer cannot find the
unique index matching its `ON CONFLICT` identity. Migration 013 supplies
`points_python_surface_identity_idx`; the existing nonunique station/time index
does not substitute for it. Apply the migration to the same database selected
by the ingest command. Migrations are not applied automatically when starting
ingest. Surface database failures now log SQLSTATE and a static troubleshooting
hint while omitting SQL parameters and connection strings. Each input is a
single transaction, so a database failure rolls back that input's writes and
retains the source file/spool envelope.

METAR station locations come from MetPy's station lookup, with optional CSV
overrides. MetPy downloads its station metadata on first use and then caches it;
its tables may omit stations in the current feed. To generate an override CSV
from NOAA's aviation and NDBC marine station listings, see [the station asset builder](../../../../tools/assets/README.md#surface-station-override-csv).
Prime the cache as the worker account before offline operation, or provide a
CSV covering all incoming stations. **CMAN requires CSV entries** because those
reports omit their positions. Unknown stations fail the product and retain its
spool file. The CSV uses decimal degrees and elevation in meters; a blank
elevation is kept as unknown rather than assumed to be sea level:

```csv
station_id,latitude,longitude,elevation
KOUN,35.22,-97.45,357
```

Use `--stations /path/to/stations.csv` on `ingest` or `drain`. CSV identifiers
are uppercased. Coordinates encoded in mobile ship/buoy reports take precedence
over station metadata. METAR identifiers retain their full ICAO form (`KOUN`),
which may differ from earlier GEMPAK imports (`OUN`).

The decoder and API source have no US/CONUS country filter. The station asset
builder combines worldwide aviation, airport and active marine metadata;
missing metadata still requires a sourced entry, never a guessed position.
The API normally selects observations in the preceding 60 minutes, and browser
station thinning affects which plots are visible. Metadata entries alone do
not create observations: the corresponding reports must arrive and be ingested.

Hourly WMO archives can also contain legacy Canadian SA bulletins. The METAR
decoder rejects them by default. For an intentionally METAR-only load, add
`--skip-unsupported` to `ingest` or `drain`: recognized Canadian SA bulletins
are excluded with warnings listing their headers and report counts. Missing
station positions, malformed METARs and other unknown formats still fail.
This option does not implement legacy SA decoding. Retain the raw archive if
you want to decode those reports later; successful spool draining removes the
input envelope even when the operator has chosen this exclusion option.

In marine mode, `--skip-unsupported` also excludes recognized land SYNOP
`AAXX` bulletins, logging each header. These can arrive in the global marine
archive but require a separate land-station decoder. Strict mode rejects them.
Keep the raw FILE archive for later processing. Unknown formats, malformed
supported marine reports and missing station positions still fail even with
the flag, unless a supported report is explicitly quarantined.

SHEF weather and hydrology messages are decoded in marine mode and stored under
the `SHEF` source, including their original parameter codes and raw messages.
`--skip-unsupported` does not exclude them from the CLI ingest. Install the
dependencies into the same Python environment used by `./webnmap`:

```sh
conda env update -f environments/python/backend.yaml
```

The SHEF location reference defaults to `reference_data/shef-stations.csv`;
use `--shef-stations` to select another CSV. HADS alone misses terrestrial
stations in the IWX bulletins. Include the supplemental DCP networks when
rebuilding the reference:

```sh
python tools/assets/build_shef_stations.py --iem-state MI --iem-state IN --iem-state OH
```

Missing dependencies fail the input even when quarantine is enabled;
quarantine is for individual bad reports, not an unavailable decoder.

SHEF batches use transaction-local custom query plans. Prepared generic plans
can retain older compressed chunks as update targets even when the observation
belongs to a recent uncompressed chunk. This can raise SQLSTATE `0A000`
(`cannot update column "properties" of a compressed chunk`) and roll back the
entire input. The writer prunes by the actual observation time when planning
its sparse sensor updates; database compression policies stay in effect.

The FM-13 adapter handles `BBXX SPREP CALLSIGN ...` and `BBXX STORM CALLSIGN ...`
prefixes while preserving the original report and recording `report_modifier`.
These markers identify special and storm reports in the
[Canadian marine observation manual](https://publications.gc.ca/collections/collection_2017/eccc/En56-260-2016-eng.pdf).
For pymetdecoder
versions missing the `pymetdecoder` import in their observations module (seen
in 0.2.1), the adapter supplies that module reference at runtime. This matches
the import present in [upstream source](https://github.com/antarctica/pymetdecoder/blob/master/pymetdecoder/synop/observations.py)
and lets partial cloud groups such as `86///` retain their cloud amounts and
emit their normal warning. No installed package files are edited, and the
cloud group is not discarded or replaced. The adapter also supplies the
missing `warnings` module reference in that release's code-table module, so
invalid optional code values produce their intended warning rather than a
`NameError`. Such invalid values remain unknown and the original groups remain
in the retained raw report.

Missing weather-indicator groups are kept as unknown while reported group-7
weather is decoded; the compatibility guard prevents pymetdecoder from
subscripting `None`. METARs with a complete six-digit DDHHMM group but missing
the trailing `Z` are interpreted as UTC, with a decoder note and original text
retained. Recognized administrative `CHECK TEXT` bulletins can be excluded with
`--skip-unsupported`; malformed supported reports still fail by default.

## Optional quarantine of invalid supported reports

Strict mode rejects an input if any supported report cannot decode or has an
invalid/missing position. To ingest its valid reports while retaining the bad
ones, explicitly supply `--quarantine-dir /path/to/review-directory`:

```sh
./webnmap ingest run surface -- ingest --type marine \
  --stations reference_data/surface-stations.csv --skip-unsupported \
  --quarantine-dir /data/surface/quarantine /data/surface/marine/202611*_buoy.wmo
```

Before any database write for that input, the worker atomically publishes a
private `*.ready.json` file containing the exact original ASCII product,
SHA-256, receipt time, source path and each rejected report with its error.
For a report containing corrupt non-ASCII bytes, explicit quarantine mode
rejects that report while preserving the archive byte-for-byte as a JSON
`raw_product` string tagged with `raw_product_encoding: latin-1`. Re-encoding
that string with Latin-1 recovers the original bytes. Strict mode still rejects
the non-ASCII input. Valid neighbouring reports can proceed after quarantine
has been saved durably.
No quarantine artifact is created for an input with no rejected reports.
If saving fails, database writes for that input are not attempted and ingestion
stops. The valid reports then commit in the usual single-input transaction.
Dry runs only report how many reports would be quarantined; they create no
quarantine files and do not write to the database. A successful spool drain can
remove its envelope after the original input is secured in quarantine.
Retries may create duplicate review artifacts; no automated deletion is enabled.
Unknown bulletin formats still fail unless a specific `--skip-unsupported`
rule applies; quarantine does not turn arbitrary input into valid observations.

Supplying `--stations` selects a lookup table; it does not guarantee that every
transmitted identifier has a known location. For example, the AWC reference
for KXIF contains placeholder coordinates and the downloaded airport catalog
has no matching entry. The generated CSV excludes that position. Use a
verified override when available, or explicitly enable quarantine so this one
unlocated report does not reject an entire hourly file. `--skip-unsupported`
alone does not quarantine missing station references. Canadian SA collections
containing station `NIL`/`RMK NIL` records are still recognized as legacy SA;
NIL-only collections produce no observations.

The global archive rules in
[`surface-global.pqact.conf`](../../../../deploy/ldm_rules/surface-global.pqact.conf)
cover all geographic area letters for the existing V/W/X ship/buoy families.
Replace older overlapping FILE rules when installing them. A rule limited to
geographic letters D/C/E cannot archive every global marine region. Expanding
the rule affects future arrivals; it cannot reconstruct products never archived.

For this host's existing combined marine FILE selector, the deployment helper
validates the precise replacement while preserving date captures and filenames:

```sh
/usr/bin/python3 tools/deploy/apply_global_marine_rule.py
sudo /usr/bin/python3 tools/deploy/apply_global_marine_rule.py --apply
```

The first command only validates a temporary configuration against `/dev/null`.
The explicit `--apply` command saves a timestamped backup, installs atomically
and sends SIGHUP only to `pqact` processes owned by the configuration owner.
It restores the original configuration if installation or signaling fails.
Interactive sudo authentication must be performed in the operator's terminal.

## Cron polling of existing hourly archives

For the LDM FILE layout already used on this host, `archives` polls both
`/data/surface/metar/YYYYMMDDHH_metar.wmo` and
`/data/surface/marine/YYYYMMDDHH_buoy.wmo`:

```sh
./webnmap ingest run surface -- archives \
  --input-root /data/surface \
  --state-dir /home/gblumberg/.local/state/webnmap/surface-archives \
  --stations reference_data/surface-stations.csv \
  --skip-unsupported \
  --quarantine-dir /home/gblumberg/.local/state/webnmap/surface-quarantine
```

This command ingests METARs into `SAO`, marine/buoy reports into `SHIP`, and
supported SHEF reports from the marine feed into `SHEF`. The two explicit
recovery flags log recognized unsupported bulletins and save malformed supported
reports with their raw inputs for review. Omit them for strict rejection.

By default it checks the current UTC hour and six preceding hours, including
the previous day at midnight. Receipt dates come from each archive's filename;
future and older archives are ignored. An atomic checkpoint remembers each
successfully processed file's size, modification time and inode. Unchanged
files are skipped, appended/replaced files are reprocessed, and failed files
are retried. Database identities make replay idempotent. Files that grow during
processing are retried on the next poll. Raw input archives are retained.
An advisory lock prevents overlapping archive polls.

Append `--dry-run` to decode the entire selected window without database writes,
checkpoint changes or quarantine writes. Increase `--lookback-hours` for an
outage recovery, for example `--lookback-hours 48`.

See [`deploy/cron/webnmap.crontab`](../../../../deploy/cron/webnmap.crontab) for
a complete crontab using the user's existing `WN` and `LOG` variables. Create
the log directory before scheduling; the archive command creates its state
directory when first run.

## Validate a bulletin

Run from the repository root. Supply the **original UTC receipt date** for an
archive because many WMO reports only encode day/hour, without month or year:

```sh
python -m backend.ingest_pipelines.observations.surface.run ingest --type metar \
  --received 2026-11-11T12:00:00Z --dry-run /path/to/metar.bulletin

python -m backend.ingest_pipelines.observations.surface.run ingest --type marine \
  --received 2026-11-11T12:00:00Z --dry-run /path/to/marine.bulletin
```

Omit `--dry-run` to commit. Use `-` as the filename to read stdin. Multiple file
arguments are supported; the supplied receipt time applies to all of them.
Without `--received`, direct ingestion uses the current UTC time. Raw WMO
SOH/ETX framing, concatenated bulletins, multiline reports and `=` separators
are accepted. METAR reports can also be separated by their station/time starts.
NIL reports produce no observations. Limits are 16 MiB per input product.

Dry runs print decoded rows as JSON, including actual observation timestamps,
station coordinates and preserved source reports. They never connect to the DB.
Day-only timestamps resolve to the nearest month relative to the bulletin and
receipt date, including December/January and leap-year boundaries. FM-18's
one-digit year is resolved relative to receipt year. Dates more than 32 days
from receipt are rejected. Receipt time is not used as observation time.

## Direct LDM PIPE

For ingestion directly from the `ldm` account, use the prepared
[direct PIPE wrapper and setup guide](../../../../docs/surface-ldm-direct.md).
It invokes `ingest --type metar -` (or `marine`) with a private environment file,
explicit code/runtime selection and an initial decode-only mode. No spool or
drain timer is required for that path. Keep an independent raw FILE archive for
replay after decoder/database failures.

## Optional durable spool

Use a durable spool when you want failed inputs retained until the database
commit succeeds, or want decoding/database processing separated from the LDM
handoff. Direct ingestion above is also supported.
Create a private writable directory, such as `/var/spool/webnmap/surface`, for
the LDM account. Deploy readable code at `/opt/webnmap` and use an executable
wrapper `/home/ldm/bin/webnmap-surface-spool`:

```sh
#!/bin/sh
set -eu
cd /opt/webnmap
exec /usr/bin/python3 -m backend.ingest_pipelines.observations.surface.run spool \
  --spool /var/spool/webnmap/surface --type "$1"
```

The `spool` command needs **only the Python standard library**, so the system
Python is sufficient. It saves the original payload plus receipt timestamp,
format selector, byte count and SHA-256 checksum. It fsyncs a temporary file,
atomically renames it to `.ready`, then fsyncs the directory. Staging and ready
files must be on the same filesystem. No decoding occurs in the LDM process.

Add these rules using **real tabs** between pqact fields. These patterns are
based on GEMPAK's existing text-decoder feed selection; adapt to your feed IDs:

```text
WMO	^S[AP]
	PIPE	-close /home/ldm/bin/webnmap-surface-spool metar
WMO	(^S[IMN]V[^GINS])|(^S[IMN]W[^KZ])|(^S(HV|HXX|S[^X]))|(^SX(VD|V.50|US(2[0-3]|08|40|82|86)))|(^Y[HO]XX84)
	PIPE	-close /home/ldm/bin/webnmap-surface-spool marine
```

Use `PIPE -close`, with **no `-metadata` or `-strip`**. The adapter expects a
single raw product through EOF. Retain an independent LDM FILE archive during
validation and for recovery. A successful pipe write does not acknowledge a
committed spool or database transaction; queue expiry, disk full or a process
crash can lose a handoff before publication. Monitor spool failures, backlog age,
space and `.part` files. Validate rules with `ldmadmin pqactcheck` before reload.
The broad marine rule can include unsupported Coast Guard reports; those remain
in the spool and require a narrower rule or an additional decoder.

## Drain the spool

Set `TIMESCALE_CONN` in a private environment file readable by the worker
account. A worker wrapper can load that file and run:

```sh
#!/bin/sh
set -eu
cd /opt/webnmap
set -a
. /home/ldm/etc/webnmap-surface.env
set +a
exec /opt/miniforge3/envs/webnmap/bin/python -m backend.ingest_pipelines.observations.surface.run drain \
  --spool /var/spool/webnmap/surface --stations /home/ldm/etc/surface-stations.csv
```

Schedule it, for example once per minute, using your existing cron or systemd
conventions. Both types can share one spool. A nonblocking directory lock
prevents overlapping drains. Products are processed in receipt order and each
product is committed in a single transaction. A `.ready` file is removed only
after commit. Invalid products remain and the drain continues; database failures
stop the drain with inputs retained. Either failure makes the command exit
nonzero. `drain --dry-run --spool ...` validates without deleting files.

Retransmissions use `(source_id, station_id, valid_time)` as identity, so moving
stations remain distinct by station ID rather than location. Corrected reports
replace earlier values and positions. WMO `CCA`/`CCB` etc. and report-level `COR`
carry correction priority; at equal priority, later receipt wins. An original
cannot overwrite a correction. This is replacement of a whole observation,
without merging missing values from previous versions. Raw reports and receipt
metadata remain in JSONB. A crash after commit but before removal can be replayed.

The partial unique index covers only this new decoder's rows. Existing `.gem`
imports are untouched and **are not deduplicated against the new decoder**.
Plan a cutover from scheduled SAO/SHIP `.gem` ingestion for overlapping feeds.
No migration, LDM configuration change, service installation or production
insertion is performed automatically by this code.

## Data contract and tests

The existing frontend works with the normalized fields: `tmpc`, `dwpc`, `sstc`
in Celsius; `pmsl`/`pres` in hPa; `alti` in inHg; `sknt`/`gust` in knots;
`sped` in m/s; `drct` in degrees; `vsby` in statute miles; `whgt` in meters;
`wper` in seconds; and `skyc` as plot symbols (`0/8` through `8/8`, `obsc`).
`wnum` uses WMO present-weather values expected by `point.js`, not GEMPAK's
packed multi-weather number. Missing numerical values become JSON null.

```sh
python -m pytest -q backend/api/tests/test_surface_ingest.py
```

`SURFACE_TEST_DSN` enables a database test for concurrency, correction precedence,
and transaction rollback. Use only a disposable TimescaleDB/PostGIS database
with migrations 001, 004 and 013 already applied. It inserts temporary station
rows and removes them afterward. The default tests use synthetic reports and do
not access a database; the supplied station overrides avoid metadata downloads.

Decoder references: [MetPy METAR parsing](https://unidata.github.io/MetPy/latest/api/generated/metpy.io.parse_metar_to_dataframe.html),
[pymetdecoder](https://github.com/antarctica/pymetdecoder). The local GEMPAK
`bridge/ma` format definitions were used to cross-check CMAN, FM-18 surface
and national wind groups; they are not imported or executed by this program.

## Optional nominal observation bins

The raw timestamp behavior remains the default. For METAR and marine surface
reports, `ingest`, `drain`, and `archives` accept `--bin-minutes 60`, `20`, `10`,
or `5` (24, 72, 144, or 288 equally spaced slots/day). These are explicit nearest
UTC bins with halfway ties rounded forward, including across midnight. This is
GEMPAK-inspired behavior, not a claim of exact DCMETR off-time-slot parity.
SHEF measurements are not rounded because they carry parameter/duration semantics.

Example preview, with no database writes:

```sh
./webnmap ingest run surface -- ingest --type metar \
  --received 2026-12-02T12:00:00Z --stations reference_data/surface-stations.csv \
  --bin-minutes 60 --dry-run /path/to/metar.wmo
```

The SQL identity remains source/station/nominal time using migration 013. The
latest **actual observation time** supplies decoded values and position for a
bin; older reports replayed later cannot replace it. For the same actual time,
correction revision and receipt time break ties. `properties.observation_time`
preserves the selected actual time, `nominal_time` identifies the bin, and
`bin_reports` keeps distinct raw reports and their original times, receipt times
and correction revisions, including reports displaced by later observations.
Raw input archives remain the recovery source. Exact replays do not append
duplicate history entries. A pre-existing exact-time row is also retained in
history when it collides with a nominal bin.

Optional acceptance filtering happens before rounding: `--max-age-hours 6`
accepts reports in `[reference - 6 hours, reference + 15 minutes]`. Use
`--future-minutes` to change the future tolerance and `--reference-time` for a
fixed ISO-UTC reference. Otherwise the original receipt time is used. With no
max-age setting, no new acceptance-window filter is applied. For hourly archive
polling the receipt anchor is the archive hour, so use an explicit reference
appropriate to a historical replay when enabling acceptance filtering.

No live job is switched to binning automatically. Choose one bin width per
source and do not concurrently mix binned and unbinned writers. Existing
irregular-time rows are not deleted or silently rebinned; they remain until
normal retention. Changing binning options invalidates archive-poll checkpoints
within the configured lookback, but does not migrate older stored rows. Back up
and plan any historical conversion before changing a running source's policy.
