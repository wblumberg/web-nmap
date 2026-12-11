# Sounding profiles, storage, delivery, and a shared explorer

Date: 2026-12-10

Status: Proposed; implementation and operational activation are separate work

Related: [map glyph implementation](2026-12-10-map-glyphs-and-skew-t.md),
[prototype guide](../frontend/prototypes/README.md), and
[repository architecture](../backend/ARCHITECTURE.md)

## Recommendation

Make vertical profiles a first-class scientific contract shared by radiosondes,
model station soundings, VADs, and sampled model columns. Use map glyphs as the
entry point to one expandable **Sounding Explorer**. Its contents depend on the
available measurements: a VAD opens winds and their evolution; a thermodynamic
profile adds a Skew-T, parcel traces, and indices; a compatible model column
can also show COZOC omega diagnostics.

Calculate all meteorological indices and diagnostic traces on the backend.
The browser selects, fetches, decodes, and draws results. Keep source provenance
visible when several datasets appear together.

Use three complementary persistence paths:

1. Retain the existing profile database for recent observations and discovery.
2. Add **Parquet with Zstandard** for immutable model station-profile batches
   and, when justified by volume, compacted observation history.
3. Retain **Zarr** for spatially continuous model/analysis columns, with a
   separate layout optimized for reading a small horizontal area across levels.

For browser delivery, start with compressed JSON as a reference and a new
versioned profile Protobuf message using the application's existing transport
tooling. Benchmark Arrow IPC as an alternative for large profile/time batches.
Parquet should initially remain behind the API and be available for downloads;
it need not become a browser decoding dependency.

The first useful integration is existing VADs plus one radiosonde feed and one
model's BUFR station soundings. Model BUFR is a primary input path, not an
afterthought to extracting every sounding from gridded data. Arbitrary map-click
columns follow once the underlying vertical archive is verified.

## Build order

Implement in five phases. Each phase should ship behind a feature flag where
practical, with clear acceptance checks before enabling by default.

### Phase 1: Time cursor, station history cache, and 9-hour trends

Scope:

- Add a shared explorer time cursor that controls all profile-dependent panels.
- Expand station history handling to cache one station's rolling history in memory.
- Add a 9-hour trend strip for core wind diagnostics derived from VAD profiles.
- Keep the existing summary and hodograph behavior unchanged when the trend strip
  is disabled.

Suggested diagnostics for first release:

- 0-1 km bulk shear magnitude.
- 0-3 km bulk shear magnitude.
- 0-6 km bulk shear magnitude.
- 0-1 km mean wind speed.
- 0-3 km mean wind speed.

Acceptance criteria:

- Clicking a trend point updates the active profile and hodograph consistently.
- The explorer defaults to a 9-hour window and supports 3/6/9/12-hour toggles.
- Missing levels do not create synthetic shear values; diagnostics are null when
  insufficient coverage exists.
- Provenance (station, valid time, revision/source) remains visible at all times.

### Phase 2: Time x height wind evolution panel

Scope:

- Add a time-height section linked to the shared time cursor.
- Render wind speed as color and wind direction/components as barbs or vectors.
- Provide MSL/AGL axis toggle with explicit labeling.
- Preserve true data gaps (no long-gap interpolation).

Acceptance criteria:

- Cursor movement in trends and time-height panels remains synchronized.
- The y-axis and units are always explicit and consistent with selected mode.
- Large gaps are rendered as missing, not bridged.
- Performance remains interactive for a 9-hour station history.

### Phase 3: Profile-change overlay view

Scope:

- Add a profile-change section that overlays current and prior profiles.
- Add optional component delta mode (delta-u and delta-v by height).
- Add concise textual change cues (for example: low-level veering/backing and
  strengthening/weakening layer shear).

Acceptance criteria:

- Users can compare current profile to at least one selectable prior profile.
- Delta mode clearly distinguishes directional vs speed/component changes.
- Change cues are computed from available data and suppressed when coverage is
  insufficient.

### Phase 4: Index table and provenance badges

Scope:

- Add a compact index table synchronized to the active cursor time.
- Start with wind-only indices for VAD (no implied thermodynamic values).
- Add explicit capability badges per source/profile (winds available, thermo
  unavailable, etc.).

Acceptance criteria:

- Every displayed index has units, value/null state, and computed-at time.
- Capability badges prevent misinterpretation of unavailable diagnostics.
- Source and revision identifiers are consistently displayed across all sections.

### Phase 5: Backend diagnostic standardization (optional for initial UI)

Scope:

- Move client-side derived diagnostics to backend named recipes.
- Version diagnostic recipes and include status codes per diagnostic.
- Keep provider diagnostics and locally derived diagnostics distinct.

Acceptance criteria:

- API responses include recipe identity, status, units, and provenance.
- The frontend renders values without re-deriving meteorological diagnostics.
- Regression fixtures demonstrate stable outputs across recipe changes.

### Cross-phase implementation notes

- Preserve existing `VAD_PROFILE` time-selection semantics unless explicitly
  superseded by a new source contract.
- Do not silently truncate vertical levels for explorer diagnostics; if limits are
  applied, make the cap explicit and user-visible.
- Keep existing map glyph products functional while the explorer evolves.
- Add tests with each phase, including missing-data cases and cursor-sync behavior.

## What exists, and what must change

These are source-code findings, not assertions about running services or
available operational archives.

| Existing implementation | Implication |
| --- | --- |
| [`profiles` migration](../backend/data_access/postgres/migrations/006_create_profiles.sql) stores point/time records with JSONB profile arrays, metadata, cycle, and forecast hour | Reuse for recent observed profiles; an array database is not required to start |
| [`ProfileDBSource`](../backend/api/sources/types/db_source.py), [profile query service](../backend/data_access/postgres/profiles_sql.py), and [profile route](../backend/api/routers/profiles_db.py) provide discovery and GeoJSON delivery | Preserve `/api/v1/db-profiles/{source_id}` for existing consumers while adding a shared contract |
| [`VAD_PROFILE`](../backend/api/sources/observations.py) uses the latest profile per station in a 20-minute backward window | Preserve its time-selection behavior; the explorer also needs an explicit history query |
| [VAD ingestion](../backend/ingest_pipelines/observations/vad/run.py) already preserves profile variables, units, missing values, station elevation, and product time | Adapt these records rather than creating a second VAD ingest pipeline |
| [VAD products](../frontend/src/domain/dataProducts/vad.js) render upstream hodographs through `RawProfileField` | Reuse the plotting primitive where appropriate, adding identity/picking and a richer detail view |
| [Glyph components](../frontend/external/autumnplot-gl-extensions/src/GlyphCollection.js) and the [synthetic page](../frontend/prototypes/glyphs/main.js) support anchored charts, picking, and frame disposal | Move product construction into normal frontend ownership; keep the prototype available for regression checks |
| [SfcOA definitions](../backend/weather_definitions/sfcoa_hrrr.py) publish temperature, mixing ratio, height, and wind slices at 925/850/700/500/250 hPa | Five published pressure levels do not constitute a detailed thermodynamic sounding |
| [SfcOA ingestion](../backend/ingest_pipelines/analyses/sfcoa_hrrr/run.py) writes each display field as one full-horizontal-grid chunk | Good for map delivery; expensive for extracting many vertical levels at a single click |
| [SfcOA source selection](../backend/api/sources/sfcoa_hrrr.py) recognizes immutable first-guess/final revisions and optional COZOC merges | A profile must pin those identities rather than silently mix revisions |

Two additional findings in the separate COZOC checkout matter to this design.
`tools/cozoc_products.py` publishes three-dimensional state/omega fields but
currently chunks each level across the full horizontal domain. Its retained
state list includes `T/Z/U/V/Q`; **`Q` is a heating tendency, not water-vapor
specific humidity**. `tools/merge_sfcoa_cozoc.py` publishes two-dimensional
display selections. Neither fact establishes that the published WebNMAP store
contains a complete moisture profile. Audit actual input/output inventories
before choosing the detailed sounding archive.

The existing VAD hodograph adapter also truncates to 30 input levels and filters
invalid wind samples before drawing. The new adapter must preserve valid
segments and requested vertical coverage; reuse of its plotting class does not
mean reuse of truncation or gap-bridging behavior.

## Sources and ingestion

### Observed radiosondes

Support routine 00/12 UTC reports, special launches, off-hour launches, late
arrivals, and corrections. NWS describes both routine twice-daily observations
and additional special releases; ingest the actual report times rather than
filtering the feed to two hours. [NWS upper-air program](https://www.weather.gov/upperair/)

Prefer a timely observational BUFR stream available through an approved
LDM/HTTP provider. Verify the feed's latency, identifiers, table definitions,
coverage, and redistribution terms before implementation. NCEP's observation
dump products are another candidate; they are observational reports organized
by assimilation network, distinct from forecast-model BUFR sounding products.
[NCEP ObsProc inventory](https://www.nco.ncep.noaa.gov/pmb/products/obsproc/)

Use IGRA for historical backfill, comparison, and regression cases. NCEI
documents both its merged sounding archive and raw BUFR archives; its NWSTG
archive is updated daily, so that archive alone should not be assumed to meet
interactive operational latency. Preserve high-resolution originals where
available instead of treating mandatory-level reports as equivalent.
[NCEI IGRA and raw BUFR documentation](https://www.ncei.noaa.gov/products/weather-balloon/integrated-global-radiosonde-archive)

Store nominal observation time, launch time, receipt/publication time, and
per-level elapsed time when supplied. Preserve significant-level markers,
independent thermodynamic/wind quality flags, station identifiers, instrument
metadata, and balloon positions/drift when available. Define ascent/descent and
duplicate-level treatment explicitly; an observed ascent is not an instantaneous
vertical column at the launch station.

A backend decoder adapter should handle each supported BUFR template and table
version. Evaluate ecCodes and NCEPLIBS-bufr against actual fixtures, including
local tables, replicated sections, missing codes, and compressed subsets.
Retain source checksums and decoder/table versions. Combining report parts and
applying a correction must produce a new revision, not a second apparent launch.

### Forecast-model BUFR station soundings

Download the provider's station sounding products for each supported model and
cycle. Decode their forecast sequences once on the backend, publish profiles
incrementally, and let glyphs and the explorer consume the same records.

Representative products documented in the NCEP inventories are:

| Model | Documented station-sounding distribution | Initial use |
| --- | --- | --- |
| HRRR | `hrrr.tCCz.bufrsnd.tar.gz`, individual files under `bufr.tCCz`, and enhanced BUFR output | First model integration; compare with VADs and radiosondes |
| RAP | `rap.tccz.bufrsnd.tar.gz` and enhanced BUFR output | Additional hourly forecast comparison |
| NAM and supported nests | `bufrsnd.tar.gz` and nest-specific sounding archives | Regional forecast comparisons; preserve parent/nest identity |
| GFS | `gfs.tCCz.bufrsnd.tar.gz` and individual station BUFR files | Global forecast comparison |

These inventory entries establish candidate product families, not a verified
current station list or identical forecast schedules. Confirm actual cycle
availability, lead times, members, fields, and vertical resolution per adapter.
Sources: [HRRR](https://www.nco.ncep.noaa.gov/pmb/products/hrrr/),
[RAP](https://www.nco.ncep.noaa.gov/pmb/products/rap/),
[NAM](https://www.nco.ncep.noaa.gov/pmb/products/nam/),
[GFS](https://www.nco.ncep.noaa.gov/pmb/products/gfs/).

Implement a common model-BUFR ingest framework with model-specific manifests,
not one assumed universal file schema. A model's gridded availability does not
automatically imply a corresponding station-sounding feed. BUFKIT text files
can be a separate adapter if useful; do not conflate that format with BUFR.

Prefer individual files for a small selected station network when the provider
supports them; compare with one cycle archive for broad coverage. Cache the
download and decode all contained lead times once. Do not repeatedly fetch the
cycle archive for each station or forecast frame. Handle partial arrivals,
retries, corrected files, and station additions using immutable publication
identities and an availability manifest.

Keep model/provider station codes, station coordinates, actual sampled model
coordinates, and model orography separately. Maintain an explicit station
crosswalk; matching strings or nearby coordinates do not establish that a
radiosonde, a radar, and a model BUFR site sample the same location or elevation.
Label native versus interpolated vertical levels and instantaneous versus
interval quantities. Do not infer a member or a model run from valid time alone.

### Existing VADs

Keep the current VAD feed and `VAD_PROFILE` identity. Add a canonical adapter,
backend wind diagnostics, and station/time-series access. VADs remain wind
observations; an adjacent model sounding supplies context rather than turning
the VAD into an observed thermodynamic sounding.

## A shared profile contract

Introduce a versioned `vertical-profile-v1` logical schema independent of DB,
Parquet, Zarr, Protobuf, or Arrow. All fields below are proposed additions or
normalized representations, not an assertion that current responses contain them.

| Group | Required semantics |
| --- | --- |
| Identity | Stable logical `profile_id`; immutable `revision`; source ID; observed/model/analysis kind; provider station or grid identity |
| Time | Valid time; observation/launch time where relevant; model cycle and forecast lead; member; publication time |
| Location | Anchor, requested location, sampled location, station elevation, model surface elevation, horizontal sampling method/distance |
| Vertical coordinates | Explicit pressure in Pa and/or height in m; pressure/height/native-level designation; AGL/MSL or geopotential-height meaning; per-level positions/times if known |
| Measurements | Temperature K, specific humidity or mixing ratio with explicit identity, optional dewpoint K, earth-relative u/v in m/s, pressure, heights, surface pressure, and available omega in Pa/s |
| Quality | Per-variable validity/QC, original level order/type, duplicate resolution, terrain masks, gaps, coverage, and source correction status |
| Lineage | Input revisions/checksums; decoder, interpolation, rotation, and diagnostics recipe versions; scientific assumptions |
| Capabilities | Thermodynamics, winds, pressure, heights, station series, gridded sampling, and named diagnostic families actually available |

Thermodynamics, winds, and omega can have different vertical coordinates and
sampling locations. Represent these as named aligned sample sets with their own
coordinate/validity arrays; do not force a VAD onto invented pressure levels or
resample COZOC levels merely to match a radiosonde. An explicitly derived common
grid is a separate backend product with a recorded interpolation recipe.

Within a sample set, maintain alignment and independent missing values. Use
nullable fields/validity masks; do not send sentinel values as valid numbers or
allow JSON NaN. Preserve original ordering and QC in the archive, then generate
a documented sorted rendering view. Missing surface pressure or station height
must disable dependent diagnostics rather than trigger an unannounced substitute.

Suggested payload structure:

```text
ProfileCollection
  schema_version, selection, resolved_input_revisions, completeness
  profiles[]
    identity, times, locations, capabilities, provenance
    sample_sets[]                 # thermodynamic, wind, omega, etc.
      coordinate definitions, levels, variables, validity/QC, segment breaks
    diagnostic_sets[]              # named recipe, results, status, provenance
    render_products[]              # parcel paths, buoyancy intervals, etc.
```

Keep backend canonical units in storage and responses. Frontend adapters can
convert Pa to hPa, K to °C, and m/s to knots for labels and renderer inputs.
They must not calculate meteorological indices, moisture conversions, parcel
physics, storm-motion estimates, or omega inversions.

## Backend scientific processing

Put reusable profile calculations under `backend/ingest_pipelines/common/`,
with source-specific normalization in the owning observation/model/analysis
pipeline. The API retrieves published results or submits bounded work to a
worker; it does not execute a large scientific solve on its request event loop.

Use named, versioned calculation recipes with a pinned scientific library and
independent regression cases. Initial diagnostic families should include:

| Family | Examples | Conditions that must be explicit |
| --- | --- | --- |
| Parcel/thermodynamic | SB/ML/MU CAPE and CIN, LCL/LFC/EL, lifted indices, precipitable water, lapse rates | Parcel selection/layer depth/search range; ascent and virtual-temperature conventions; surface treatment; coverage |
| Wind | Bulk shear, mean wind, storm motion, storm-relative winds and helicity | AGL reference, layer bounds, storm-motion method/vector, missing-layer policy |
| Render products | Parcel traces, buoyancy intervals/intersections, thermodynamic reference curves | Same recipe and input revision as displayed indices; no browser re-derivation |
| Omega context | Available model omega and COZOC generalized/QG components | Pressure coordinate, sign, support masks, solver and forcing provenance |

Each result needs a value or null, units, recipe identity, relevant parcel/layer
definitions, and a status such as `ok`, `insufficient_coverage`,
`missing_moisture`, or `unsupported`. A failed calculation is not zero CAPE,
zero shear, or zero vertical motion. Initially use a bounded set of presets;
interactive parcel/storm-motion changes request another backend recipe result.

Precompute common recipes for observed and model-BUFR profiles during ingestion
or post-publication processing. Compute uncommon recipes lazily with a bounded
queue and cache keyed by the complete input/recipe identity. Keep scientific
precision independently of map display packing: calculate in float64 where
appropriate and validate any float32 archive round-trip. Do not use float16 or
uint8 display fields as the inputs for parcel or small-magnitude omega diagnostics.

Retain upstream SPC/BUFR indices as **provider diagnostics** alongside locally
calculated diagnostics. They may use different vertical information or parcel
assumptions; do not silently replace one with the other or promise equality.

## Point-and-click SfcOA-HRRR and omega

Offer two distinct sampling behaviors, selected by source capability:

1. **Nearest available station sounding.** Clicking can select a model BUFR
   site, show its actual location and distance, and open that station's forecast
   sequence. This is immediately useful without a full three-dimensional store.
2. **A column at the selected grid location.** Resolve a native model/analysis
   grid cell on the backend and extract a complete vertical column. Start with
   nearest-column sampling; introduce bilinear sampling only after validating
   terrain, humidity, wind rotation, and derived-diagnostic behavior.

A station sounding selected near a click must not be labeled as an exact
profile at the clicked location. Likewise, model-BUFR network data cannot
reconstruct arbitrary columns between stations. For interpolated columns,
recalculate indices from the resulting primitive column on the backend;
interpolating four surrounding CAPE values is not a parcel calculation.

For SfcOA-HRRR, first audit original SPC NetCDF inputs, retained HRRR inputs,
model BUFR coverage, and the COZOC three-dimensional export. Determine whether
temperature, moisture, pressure, height, winds, and terrain information exist
at adequate resolution, especially in the boundary layer. Preserve needed
fields during ingest before temporary inputs are removed. Existing five-level
SPC publication and two-dimensional omega displays are insufficient evidence.

The initial comprehensive view should explicitly combine:

- A thermodynamic/wind profile from a verified SPC column, HRRR column, or HRRR
  BUFR station, identified by its actual source and sampling location.
- Collocated SPC diagnostic values with their first-guess/final revision.
- Compatible COZOC omega profiles sampled from the underlying three-dimensional
  output, with their grid, cycle, lead, resolution, and masks retained.

Label this as a comparison/context view when the inputs are not one coherent
analysis column. A later SPC surface-adjusted HRRR sounding is a separate
scientific recipe, requiring an explicit adjustment/blending method and
validation. Do not splice SPC surface values into a model profile implicitly.

Resolve inputs through a bundle manifest. Equal valid time is necessary but not
sufficient: check model run/member, analysis revision, grid, sampling location,
and product lineage. If COZOC is unavailable or incompatible, show the valid
sounding and an unavailable-context status; do not delay or fabricate it.

Display omega on its own aligned pressure axis with a zero line and labeled
units. Negative omega is ascent for the inspected COZOC products. Keep model
vertical motion, generalized omega, and QG omega as separate families. Do not
sum overlapping families or add a total to its components. Carry terrain,
atmospheric-support, Q-vector-support, and forcing-validity flags as applicable.
Heating/friction diagnostics retain their documented reconstruction assumptions.

The COZOC inversion depends on horizontal fields and boundary conditions; a
single clicked column cannot reproduce the full inversion. Sample previously
computed diagnostics. Conversion from pressure velocity to geometric vertical
velocity, if offered, is a named backend calculation with density assumptions.

## Storage and compression choices

Storage layout and browser transport solve different problems. A compact disk
format does not by itself minimize time to draw one selected sounding.

| Option | Recommended role | Main tradeoff |
| --- | --- | --- |
| Current PostgreSQL/Timescale JSONB | Recent observed profiles, incremental corrections, station/time discovery | Minimal initial migration; repeated metadata and JSON parsing need measurement |
| Parquet + Zstandard | Immutable model station-profile batches, historical compaction, analytics/export | Good candidate for typed ragged records; a selected profile can still require reading a row group |
| Zarr | Complete spatial model/analysis state and omega needed for arbitrary columns | Chunking must suit column reads as well as map reads; these layouts differ |
| Compressed JSON/GeoJSON | Compatibility and a reference/debug response | Easy to inspect; textual arrays and parsing can be costly at scale |
| Profile Protobuf + HTTP compression | Initial browser binary contract | Reuses existing tooling; requires a new profile schema and explicit validity/segments |
| Arrow IPC | Benchmark candidate for large typed batches and history | Adds a browser dependency and compatibility/worker validation work |
| Direct browser Parquet | Optional later large archive exploration/download tooling | Requires a reader, footer/range access strategy, and codec support |

Parquet organizes data into row groups and column chunks, with file metadata at
the end. A reader first obtains metadata to locate the relevant chunks. This
supports selective reads, but does not make any arbitrary profile a single
small range request. [Parquet file-format specification](https://parquet.apache.org/docs/file-format/)
Its page compression includes Zstandard as a supported codec; measure codec
level and row-group choices on these profile datasets.
[Parquet compression specification](https://parquet.apache.org/docs/file-format/data-pages/compression/)

Arrow IPC is intended for typed record-batch interchange and supports stream
and file representations. Its specification allows uncompressed, LZ4, and
Zstandard buffers, but implementation support varies. For an initial browser
trial, use uncompressed IPC buffers with HTTP Brotli/gzip and verify the exact
JavaScript reader/worker/browser combination. Do not assume universally supported
Zstandard buffers or end-to-end zero-copy decoding, and avoid stacking HTTP
compression on already-compressed IPC buffers.
[Arrow columnar/IPC specification](https://arrow.apache.org/docs/format/Columnar.html),
[Arrow JavaScript documentation](https://arrow.apache.org/js/current/).

### Parquet publication layout

Use one immutable profile row with typed header columns and nested sample sets
containing lists of nullable sample structs. This retains ragged lengths and
independent missing values without repeating identity at every level. Keep
diagnostic recipe results and large render products in separately addressable
tables/artifacts keyed by profile revision. Benchmark a flattened level table
for historical analytic workloads; it need not be the interactive layout.

Partition observed archives by source/date, and model archives by model/cycle
with bounded station shards. Sort model shards by station/member/lead time;
keep each complete profile in one row group. Avoid both one file per profile
per lead time and one enormous all-model/all-cycle file. Benchmark grouping a
station's forecast sequence together against smaller time-oriented shards.

Publish a small JSON manifest containing spatial/time coverage, profile
identities, shard/row-group locations, field capabilities, revisions, and
completion state. Query this index before opening data files. Recent observed
rows can stay authoritative in PostgreSQL; model batches can be authoritative
in Parquet with a compact discovery index. Do not duplicate every model level
into PostgreSQL just to list available station soundings.

Write shards atomically and publish a new manifest only after validation.
Corrections create new immutable shards/manifests; compaction creates another
generation. Retain inputs needed by active manifests and cache references until
their configured lifetime expires. Hot/cold retention must be sized from real
volume and replay requirements before installing any retention policy.

### Zarr layout for clicked columns

Preserve the existing display stores and direct-chunk serving contract. Add a
separate scientific column layout or sidecar rather than rechunking operational
map stores in place. Candidate chunks use one time/member, many or all vertical
levels, and a small horizontal tile. Benchmark 16/32/64-cell horizontal tiles
and alternative vertical blocks; the right choice depends on field count,
storage medium, locality, concurrency, and file/object overhead.

For native levels, retain per-column pressure and surface state; a model-level
index alone is not a pressure coordinate. Keep thermodynamics and omega in
their valid source grids when their resolutions differ. The backend fetches
only the tiles needed for sampling, computes requested diagnostics, and returns
the resulting profile. A browser click must not fetch every horizontal grid at
every level or trigger an unbounded upstream GRIB download.

## Delivery, caching, and discovery

Add a source-neutral profile service with providers for current DB rows, model
Parquet batches, and sampled Zarr columns. It owns selection, identity resolution,
and serialization once. Retain the old DB route as a compatibility adapter,
not a second implementation of those rules.

Proposed routes, subject to normal API review:

| Route | Purpose |
| --- | --- |
| `GET /api/v1/profiles/{source_id}` | Bounded map/profile selection by time, bbox, cycle/member, and `view=glyph|detail`; JSON or Protobuf |
| `GET /api/v1/profiles/{source_id}/records/{profile_id}` | One detailed profile with explicit revision and diagnostic recipe |
| `GET /api/v1/profiles/{source_id}/stations/{station_id}/series` | Bounded observed history or a pinned model-cycle forecast sequence |
| `GET /api/v1/profiles/{source_id}/column` | Column sampling by location and pinned time/cycle/member/revision; only for sources advertising that capability |

These routes are proposals, not implemented URLs. Register static route
segments carefully and validate all selectors. Require unambiguous inputs;
return resolved selections in every response. Observation selection, forecast
sequence selection, and fixed-valid-time cross-cycle comparisons are different
modes. Preserve backward-only observation matching and report each trace's age
and offset; no implicit future observations or latest-cycle substitutions.

Distinguish a most-recent-per-station map frame from unfiltered station history.
Add deterministic correction tie-breaking and bounded pagination/completeness
metadata. The current query service does not expose its DB row ID/cycle/forecast
hour as profile identity; add these deliberately rather than relying on a
GeoJSON array index or station/time alone. Extend corrected-record uniqueness
and database indexes through reviewed migrations under `data_access/postgres`.

Catalog metadata should advertise profile capabilities and availability beside
existing source IDs, not expose `parquet` as a meteorological source type.
Preserve `profile_obs` compatibility; add a capability/adapter for model profile
access without forcing it through point-observation time semantics. A gridded
model and its station soundings can share model identity while advertising
independent publication availability. New source IDs, when needed, require
registry definitions and matching frontend `available_for` entries.

Use two delivery views:

- **Glyph view:** bounded batches, shared metadata, selected variables, and
  backend-produced simplification that preserves inversions, moisture layers,
  important wind curvature, segment breaks, and QC. Record preview tolerances.
- **Detail view:** retained scientific resolution, requested diagnostics, full
  provenance, and optional comparison/omega context. Cache independently of
  glyphs; clicking should not reload the entire network.

The profile Protobuf schema should use packed numeric arrays, explicit validity
masks, and a small identity/metadata envelope. Reuse Protobuf tooling, not the
two-dimensional grid message layout. Support bounded frame/time batches and
decode in a worker into transferable arrays; do not allocate a JavaScript
object for every level solely for plotting. Keep JSON as a canonical diagnostic
representation with the same semantics.

Reuse and instrument the existing HTTP compression stack. Benchmark compression
quality and off-loop pre-encoding for these routes; avoid synchronous expensive
compression in an interactive request. Do not change SSE compression exclusions.

Cache immutable responses by source, profile revision, cycle/lead/member,
sampling method/cell or interpolation weights, context revisions, variable set,
view/simplification version, diagnostic recipe, and wire version. A coordinate
or station name alone is insufficient. With nearest-column sampling, resolve
to an integer grid cell for scientific cache identity while retaining the
requested coordinate in response metadata. Share/coalesce duplicate work.

Use ETags and immutable versioned URLs for data, short-lived/revalidated latest
manifests, and `Vary` headers for negotiated representation/compression. Keep
public weather responses separate from user/account/private data under existing
cache rules. Revision changes invalidate latest pointers, not immutable records.

Bound requests by profiles, levels, variables, time span, decoded bytes, and
compute cost. Return clear unavailable/expired/invalid statuses. A cache miss
requiring an admitted diagnostic job can return `202` with a job/status handle;
missing data should not start an unrestricted archive acquisition. Put work
through existing resource controls, cancellation, and telemetry. SSE reports
availability changes, not profile payloads.

## Frontend integration and the explorer

Keep meteorological product definitions in `frontend/src/domain/dataProducts/`,
API fetching in services, binary decoding in workers, and the explorer in
views/controllers. The plotting extension receives canonical prepared records
and has no database, storage-path, source-selection, or diagnostic responsibilities.

```mermaid
flowchart LR
    O[Observed radiosonde BUFR] --> N[Backend normalization and diagnostics]
    B[Model station BUFR] --> N
    V[Existing VAD ingest] --> N
    N --> H[Recent observed profiles DB]
    N --> P[Immutable profile batches / Parquet]
    G[Verified 3D model and COZOC stores] --> C[Bounded column sampling and diagnostics]
    H --> S[Shared profile service and catalog]
    P --> S
    C --> S
    S --> W[Compressed profile responses / worker decoding]
    W --> M[Map glyphs and hodographs]
    W --> E[Shared Sounding Explorer]
    M -->|select exact profile identity| E
```

The explorer starts as a dockable/expandable panel, with a larger window option.
Any sounding glyph, VAD hodograph, station selector, or map sampling action opens
the same component. A selection includes source, time/cycle/member, profile
revision, and sampling identity, so the larger chart represents the clicked
glyph rather than a newly selected latest report.

Proposed panels:

- Skew-T and wind barbs with backend parcel traces and selectable parcel preset.
- Hodograph with height coloring, layer marks, and backend storm-motion options.
- Backend indices with parcel/layer definitions, units, coverage, and provenance.
- Optional omega strip with individually selectable model/COZOC components.
- Observation history or model forecast sequence, plus explicitly pinned
  comparisons across models, cycles, or observed reports.

Use the existing main map timeline by default. Allow a pinned comparison or
independent detail timeline, visibly labeled. On a new selection, abort or
ignore obsolete requests and reject late responses from older identities.
Keep bounded caches and existing staged-frame/disposal behavior. Main-application
products remain opt-in initially, and saved procedures retain source/recipe
selections without embedding storage paths.

Implement a **VAD exploration mode within this explorer**, rather than a
separate data viewer. It adds radar selection, recent hodograph overlays,
time-height wind/barb displays, actual scan times, height coverage, QC, and
backend wind-diagnostic histories. Optional collocated model/radiosonde traces
retain their own times, locations, and source labels. Comparison is useful
without asserting equality among radar volume winds, balloon drift tracks,
and model station columns.

## Implementation stages and gates

| Stage | Deliverable | Gate before expanding scope |
| --- | --- | --- |
| 1. Contract and VAD integration | Canonical adapter, shared selection identity, expanded hodograph, bounded history, backend wind recipes; keep existing delivery working | Validate gaps, AGL/MSL semantics, picking identity, time windows, and correction behavior |
| 2. Observed thermodynamic source | One BUFR radiosonde adapter, normal and off-hour reports, Skew-T detail, backend indices/traces | Compare scientific results against fixed reference cases; preserve QC and amendments |
| 3. Model station BUFR | HRRR first, then RAP/NAM/GFS adapters; cycle/member/lead discovery; compressed delivery; Parquet batch experiment | Verify provider fixtures, station mappings, partial publication, and performance before adopting a storage layout |
| 4. Column and omega integration | Audited complete state/moisture archive, separate column-friendly layout, explicit SPC/HRRR/COZOC bundle manifests | Demonstrate consistent primitive columns, independent source identity, terrain masks, and bounded click I/O |
| 5. Unified exploration | VAD time-height/history mode, forecast/cross-model comparisons, optional diagnostics presets | Validate interaction, cancellation, retention, and performance with several visible datasets |

Stages 2 and 3 can be implemented independently after the contract is stable.
Do not make arbitrary-column storage a prerequisite for useful station soundings.
Parquet adoption and Arrow delivery are measured decisions, not mandatory
dependencies for every stage.

## Validation and performance study

Use small synthetic fixtures and retained real examples. Required scientific
checks include Pa/hPa and K/°C conversion, humidity identity and phase conventions,
earth-relative winds, geopotential versus geometric height, AGL/MSL conversion,
missing values, independent gaps, duplicates, high terrain, partial ascents,
variable vertical resolution, and station/grid elevation differences. Check
parcel definitions, backend result/trace agreement, omega sign/support masks,
and documented component superposition only within compatible families.

Exercise BUFR table/descriptor variants, amendments, raw-source checksums, model
station forecast sequences, off-hour observations, repeated cycles with equal
valid times, member separation, and corrections arriving out of order. Compare
selected diagnostics with an independent calculation or reference fixture;
comparing an implementation to itself through two serializers is insufficient.

Test service contracts across DB/Parquet/Zarr providers, old GeoJSON compatibility,
JSON/Protobuf equivalence, manifests, pagination, bounded work, cache invalidation,
and no accidental fallback to future observations or another forecast cycle.
Verify the exact returned profile/revision from glyph picking through expansion.

Benchmark JSON+Brotli/gzip, Protobuf+Brotli/gzip, and Arrow IPC+HTTP compression
on identical semantics and precision. Compare with direct Parquet only as a
separate archive-exploration experiment. Include cold/warm cache, one detail
profile, a network of glyphs, a station history/forecast sequence, and repeated
playback on desktop and mobile/Safari-class browsers.

Report compressed bytes, requests/ranges, upstream bytes read, storage size,
backend parse/sample/diagnostic/compression times, browser decode/prepare time,
first useful glyph/detail latency, frame time, draw calls, retained CPU/GPU
memory, and cache/coalescing behavior. Measure scientific work separately from
render work and network idle time. Do not select a format by compression ratio
alone or claim ratios before measuring representative data.

For scale intuition only, 100 profiles × 100 levels × six float32 variables
are 240,000 raw numeric bytes, before coordinates beyond those six variables,
metadata, validity masks, or compression. A single detail request may already
be small. At 1,000 profiles × 1,000 levels, the same six variables occupy 24 MB.
Preview/detail separation, bounded selection, and caching can matter as much
as switching the encoding.

Before merging implementation stages, run their focused pytest/Vitest checks,
endpoint/worker/browser contract checks, and the frontend production build.
Before activating ingestion or storage changes, review named jobs, resource
profiles, private environment overrides, and an isolated end-to-end preview.

## Ownership, rollout, and decisions to resolve

Use canonical owners and existing abstractions:

- Observation adapters: `backend/ingest_pipelines/observations/`; model BUFR
  adapters: `backend/ingest_pipelines/forecasts/`; preserve existing VAD ownership.
- Shared scientific calculations: `backend/ingest_pipelines/common/`; profile
  publication/extraction belongs to the relevant pipeline or shared pipeline
  storage helper, not a parallel API ingest tree.
- DB schema/query work: `backend/data_access/postgres/`; source providers and
  manifests: `backend/api/sources/` and supporting services; HTTP: API routers.
- Product/source identities and units: maintained weather definitions and
  registries; named jobs, scientific recipes, storage settings, and limits in
  commented YAML using `backend.configuration_io`.
- Publication manifests, inventories, profile response metadata, and generated
  consumer artifacts remain JSON where appropriate.
- Browser products, services/workers, controllers/views, and plotting extension
  retain their existing separate responsibilities.

Resolve during implementation discovery: first live radiosonde provider; model
station network and lead coverage; exact complete-moisture archive for clicked
HRRR/SPC context; diagnostic presets and reference tolerances; Parquet shard
boundaries; Zarr column chunks; hot/archive retention; and whether measured
Arrow benefits justify another browser decoder. The defaults in this proposal
allow useful integration before all of these are finalized.

Activate products behind capability checks and an opt-in control. Validate a
bounded isolated replay before proposing operational ingest/backfill. Review
and explicitly confirm target database/state/data roots before any migration,
scheduled job, service restart, or retention change.

Rollback disables the new products/providers/jobs while preserving existing
VAD routes and map stores. Keep schema additions backward compatible and use
separate immutable profile/column publications so rollback does not require
rewriting display archives or deleting observed records. This proposal itself
creates no sources, services, migrations, schedules, or weather data.


I’ll inspect the existing backend/profile, ingestion, frontend glyph, and any radiosonde/BUFR decoding code, then turn the proposal into a staged plan tied to concrete repository paths.

# Proposed implementation plan

## Assessment

The proposal is sound and appropriately separates:

- scientific normalization and calculations,
- persistence,
- API delivery,
- browser decoding,
- visualization.

Its most important safeguards are:

- no browser-side meteorology,
- explicit profile revision and provenance,
- no invented alignment between thermodynamic, wind, and omega sample sets,
- separate glyph and detail payloads,
- model-BUFR soundings before arbitrary gridded columns,
- immutable publications and correction semantics.

The plan should initially avoid premature commitments to Parquet, Arrow, arbitrary-column Zarr, and complete omega integration. PostgreSQL plus compressed JSON can validate the scientific and identity contract first.

## Key repository-specific adjustment

There is already code for decoding observed sounding data. That decoder should become the starting point for the observed radiosonde adapter, not be replaced or reimplemented.

The first engineering step should be an inventory of that implementation, documenting:

- supported formats, BUFR templates, and table versions,
- entry points and current callers,
- retained variables, units, QC, timestamps, and station identity,
- handling of missing/duplicate levels and corrections,
- whether output is suitable for raw archive retention,
- test fixtures and available reference cases,
- decoder runtime and library dependencies.

If the decoder is reliable but coupled to another subsystem, extract or wrap it rather than moving all decoding logic immediately.

## Stage 0: Contract and decoder inventory

**Deliverables**

1. Define the logical `vertical-profile-v1` schema as backend-owned Python types.
2. Create a source-neutral profile publication/selection interface.
3. Inventory and characterize the existing observed sounding decoder.
4. Create retained fixtures covering:
   - ordinary sounding,
   - off-hour/special launch,
   - missing thermodynamic or wind values,
   - duplicate/out-of-order levels,
   - partial ascent,
   - correction/amendment,
   - high-terrain station.
5. Document canonical units and conversions.

**Suggested locations**

- `backend/ingest_pipelines/common/`: shared profile schema and calculations.
- Existing observation pipeline: ownership of source-specific normalization.
- `backend/api/sources/`: profile discovery and provider adapters.
- `backend/data_access/postgres/`: recent-profile persistence and queries.

**Gate**

The existing decoder must produce a canonical profile without silently discarding scientifically significant QC, timestamps, level types, or gaps.

## Stage 1: Canonical profiles and VAD integration

Start with VAD because its ingest path and product integration already exist.

**Backend**

- Adapt existing VAD records to `vertical-profile-v1`.
- Preserve `VAD_PROFILE` and the existing map route behavior.
- Add an immutable profile revision and stable logical identity.
- Add explicit station history selection with bounded pagination.
- Preserve backward-only observation matching.
- Add backend wind calculations for:
  - bulk shear,
  - layer means,
  - height-binned winds,
  - optionally preset storm motion and SRH.
- Represent missing segments and independent validity rather than reconnecting gaps.
- Preserve valid coverage beyond the current hodograph’s 30-level truncation.

**Frontend**

- Keep existing VAD display working.
- Add an adapter that retains exact profile/revision identity.
- Expand the hodograph using the existing plotting primitive.
- Ensure glyph picking passes the exact selected revision into the detail view.
- Introduce the shared Sounding Explorer shell now, initially with:
  - hodograph,
  - wind barbs/time-height view,
  - scan-time and QC metadata,
  - recent VAD sequence.

**Gate**

Validate AGL/MSL semantics, station elevation, gap behavior, picking identity, correction ordering, cancellation, and time-window selection.

## Stage 2: Existing observed sounding decoder integration

Reuse the existing decoder as a production adapter.

**Backend**

- Wrap decoder output in a source-specific normalizer.
- Preserve original source files, checksums, decoder/table version, and report identity.
- Add explicit observation, nominal, launch, receipt/publication, and per-level times.
- Treat corrections as revisions of the same logical launch.
- Store recent records in the existing profiles database.
- Reuse the current DB discovery route through a compatibility adapter.
- Add backend thermodynamic calculations and render products:
  - SB/ML/MU parcel paths,
  - CAPE, CIN, LCL, LFC, EL,
  - lapse rates,
  - precipitable water.
- Keep provider-derived indices separate from locally calculated values.
- Never substitute a default when required surface pressure, height, or moisture is missing.

**Frontend**

- Add Skew-T and index panels to the existing explorer.
- Fetch parcel traces and buoyancy regions from the backend.
- Allow only bounded backend-defined parcel presets.
- Display QC and incomplete-diagnostic statuses prominently.

**Gate**

Pass fixed scientific regression cases, correction tests, JSON/Protobuf-equivalence tests, and compatibility tests for the existing GeoJSON route.

## Stage 3: HRRR model-BUFR station soundings

Add HRRR first with a common model-BUFR framework but model-specific manifests.

**Ingestion**

- Implement download and immutable publication identities.
- Decode each cycle/station feed once for all forecast leads.
- Support partial arrivals, retries, corrected publications, and station additions.
- Maintain:
  - provider station identity,
  - published coordinates,
  - sampled model coordinates,
  - model elevation,
  - cycle/member/lead,
  - native/interpolated level semantics.
- Create an explicit station crosswalk; do not infer equivalence from station names or proximity.
- Keep BUFR and BUFKIT adapters separate.

**Storage and API**

- Initially retain an index in PostgreSQL and evaluate Parquet for immutable cycle batches.
- Publish a bounded cycle/station manifest only after all decoded outputs validate.
- Add station forecast-sequence selection.
- Use compressed JSON as the initial detail wire format.
- Add a versioned profile Protobuf schema for glyph and detail delivery after JSON semantics stabilize.

**Frontend**

- Add HRRR station glyphs and forecast-sequence navigation.
- Compare HRRR BUFR and VAD/radiosonde only with distinct source/time/location labels.

**Gate**

Measure real cycle sizes and access patterns before selecting Parquet shard boundaries or adopting Arrow.

## Stage 4: Shared profile service and storage providers

Unify current DB, model batches, and future sampled-column providers behind one service that owns:

- selection semantics,
- resolved identity and revision,
- capabilities,
- completeness,
- serialization,
- caching keys.

The old `/api/v1/db-profiles/{source_id}` route remains as an adapter.

Introduce the proposed source-neutral endpoints only after their selection models and status behavior are reviewed.

### Parquet experiment

Use one profile per nested typed row and benchmark:

- station forecast sequence grouping,
- time-oriented grouping,
- row-group sizing,
- Zstandard levels,
- glyph selection and archive export.

Parquet remains behind the API until measured evidence supports wider use.

### Encoding experiment

Benchmark identical semantics and precision for:

- JSON plus Brotli/gzip,
- Protobuf plus Brotli/gzip,
- Arrow IPC plus HTTP compression.

Adopt Arrow only if it materially improves large history/sequence workloads.

## Stage 5: Arbitrary columns and omega

Do this only after the underlying archives are audited.

**Required archive audit**

Verify the actual presence and resolution of:

- temperature,
- true water-vapor variable,
- pressure,
- height,
- winds and rotation metadata,
- terrain/surface state,
- model omega and COZOC outputs.

In particular, the proposal correctly warns that COZOC `Q` is a heating tendency, not specific humidity.

**Implementation**

- Preserve existing map-serving stores.
- Add a separate column-friendly Zarr layout.
- Start with nearest-cell extraction; defer bilinear interpolation.
- Compute diagnostics on resulting primitive columns.
- Resolve SPC, HRRR, and COZOC through an explicit bundle manifest.
- Display model, generalized, and QG omega as distinct families on separate aligned pressure axes.
- If any component is missing or incompatible, return an `unavailable` status rather than substituting or fabricating it.

**Gate**

Demonstrate complete primitive columns, acceptable click-time I/O, terrain masks, diagnostic stability, and correct independent source identity.

## Cross-cutting work

### Testing

Add:

- decoder fixture tests,
- unit conversion and missing-value tests,
- scientific reference cases,
- correction and revision tests,
- identity round trips from glyph to explorer,
- JSON/Protobuf semantic equivalence,
- DB/provider compatibility,
- stale-response cancellation tests,
- production frontend build verification.

### Caching

Immutable response keys must include:

- source and profile revision,
- cycle/lead/member,
- sampling cell or weights,
- diagnostic recipe,
- view/simplification version,
- variable set,
- context revisions,
- wire version.

### Operational rollout

- Keep products disabled or opt-in until validated.
- Use isolated replays before scheduled ingestion.
- Review database, state, and data roots explicitly before migrations or jobs.
- Roll back by disabling providers/products/jobs without altering existing VAD routes or display stores.
- Size retention only after observing actual product volume.

## Recommended immediate work order

1. Inventory and test the existing observed sounding decoder.
2. Define `vertical-profile-v1` and stable profile/revision identity.
3. Adapt VAD into the canonical contract without changing existing delivery.
4. Add the shared explorer and expand VAD history/hodograph behavior.
5. Connect the existing observed sounding decoder and add Skew-T diagnostics.
6. Add HRRR BUFR station ingestion.
7. Benchmark Protobuf and Parquet.
8. Audit complete 3-D state before implementing arbitrary columns or COZOC context.

This ordering yields a useful scientific explorer with existing VAD and observed soundings before depending on new archive formats or the unresolved complete-moisture column store.