# Temporal model and analysis post-processing

Date: 2026-12-08  
Status: Proposed; not implemented  
Origin: AI-assisted infrastructure proposal requested by the project owner

## Purpose

Add a dedicated post-processing stage under
`backend/ingest_pipelines/postprocessing/`, driven by completed local stores.
It will align inputs across cycles or analysis times, compute derived products,
and publish separate Zarr stores through the existing API.

The initial product families are lagged paintballs, forecast trends, SfcOA time
changes, and lagged spaghetti contours.

## Temporal semantics

Distinguish forecast changes across model runs from weather changes across
valid times:

| Product family | What stays fixed | What varies |
| --- | --- | --- |
| Lagged paintballs or spaghetti | Valid time or accumulation interval | Initialization cycle |
| Forecast trend | Valid time | Initialization cycle over a lookback window |
| SfcOA time change | Field and grid | Analysis valid time |

For example, 12Z F12, 06Z F18, and 00Z F24 describe the same valid time.
Comparing each run's F12 field would compare different weather times.

## Processing architecture

```mermaid
flowchart LR
    A[Published model and analysis stores] --> B[Input inventory and dependency planner]
    B --> C[Temporal alignment]
    C --> D[Post-processing operators]
    D --> E[Atomic derived Zarr publication]
    E --> F[API discovery and delivery]
    F --> G[Browser products]
```

Keep derived outputs separate from the original stores. The existing model
publisher treats published stores as immutable and supports incremental
forecast-hour publication. Separate outputs allow recipes to evolve without
modifying existing source data.

## Ownership and configuration

```text
backend/ingest_pipelines/postprocessing/
├── run.py                 CLI and orchestration
├── inventory.py           Discover published input frames
├── planner.py             Resolve dependencies and affected outputs
├── alignment.py           Time, cycle, member and grid alignment
├── operators/
│   ├── differences.py
│   ├── lagged_masks.py
│   └── forecast_trends.py
├── publication.py         Validation, manifests, atomic publication
└── tests/

settings/derived_products/
├── sfcoa_changes.yaml
├── convection_lagged.yaml
└── forecast_trends.yaml

backend/weather_definitions/
└── temporal_products.py   Output identities, units and capabilities
```

Configuration defines the scientific operation: input fields, cycle offsets,
valid-time matching, thresholds, accumulation intervals, missing-data policy,
and output precision. For example:

```yaml
id: hrrr_reflectivity40_lagged
operator: lagged_threshold
source: DYNAMICAL_HRRR
field: composite_reflectivity

alignment:
  mode: same_valid_time
  initialization_offsets_hours: [0, 1, 2, 3, 4, 5]
  interpolation: none

threshold:
  comparison: ">="
  value: 40
  units: dBZ

output:
  encoding: bitmask
  preserve_missing_members: true
```

Expose recipes as named jobs through the existing job registry, CLI, resource
limits, telemetry, and retention infrastructure.

## Lagged convection products

The current HRRR/RRFS recipes include reflectivity, maximum updraft helicity,
and hail-diameter fields, providing initial inputs.

| Product | Proposed calculation |
| --- | --- |
| Reflectivity paintball | Threshold each cycle's reflectivity at the same valid time |
| Rotation-track paintball | Threshold UH maxima over a common, explicitly defined valid-time interval |
| Hail-core paintball | Threshold a specified hail-diameter field, identifying units and height |
| Snow-echo paintball | Combine a reflectivity threshold with a snow precipitation-type condition |
| Lagged spaghetti | Extract identical contour levels from each cycle at the same valid time |

A one-hour UH maximum and a three-hour rotation swath are separate products.
Record their interval endpoints. Snow echoes require a compatible precipitation-
type field; snowfall accumulation alone does not identify snow echoes at a
particular time.

Publish paintballs with:

- An exceedance bitmask, with one bit per contributing cycle.
- A validity bitmask distinguishing missing input from valid non-exceedance.
- A manifest mapping bits to actual initialization times and forecast leads.
- Optional contributor-count and agreement-fraction fields.

Label the fraction as **lagged-cycle agreement**, rather than a calibrated
forecast probability. Retain cycle and ensemble-member identity separately for
ensemble systems. Pooling members across cycles requires an explicit operation
and weighting policy.

## Forty-eight-hour forecast trends

For each valid time and grid point:

1. Select initialization cycles within the preceding 48 hours.
2. Retrieve their forecasts for that exact valid time.
3. Initially use one ensemble-mean value per cycle for ensemble systems.
4. Fit a linear regression against initialization time.
5. Publish the slope and statistical diagnostics.

An inclusive 48-hour window contains nine six-hourly runs or five twelve-hourly
runs. Regress against elapsed initialization hours, then express the result in
**gpm per nominal model cycle** for Z500. Preserve actual temporal spacing when
cycles are missing. Positive slopes mean newer runs forecast higher heights.

Suggested outputs:

```text
trend_slope
trend_standard_error
trend_t_statistic
trend_p_value
trend_ci99_lower
trend_ci99_upper
sample_count
initialization_span_hours
significant_direction99
```

`significant_direction99` contains `-1`, `0`, or `+1`, with a separate missing
value. Signed direction and confidence threshold are distinct; there is no
negative confidence level.

The conventional test evaluates whether the regression slope differs from zero
using a t-distribution. See [SciPy's regression documentation](https://docs.scipy.org/doc/scipy/reference/generated/scipy.stats.linregress.html).

Successive model forecasts can have correlated errors, while classical
regression inference assumes independent errors. Initially label the result
**nominal, pointwise 99% significance**, retain diagnostics, and validate its
interpretation against an archive before presenting calibrated confidence.
Pointwise testing also does not establish map-wide significance across thousands
of grid points. See [NIST's regression assumptions](https://www.itl.nist.gov/div898/software/dataplot/refman1/auxillar/regrdiag.htm).

Older cycles may not forecast far enough to cover the newest run's entire
horizon. Publish only the supported valid-time intersection, without
extrapolation.

## SfcOA time changes

Use the same planner with a difference operator:

```text
change(T, interval) = field(T) - field(T - interval)
```

Initial products:

- Two-hour MSLP change.
- Three-hour MLCAPE change.
- Twelve-hour 500-mb height change.

Require exact endpoint times and compatible grids. Missing endpoints produce
missing output rather than a nearest-time substitution.

SfcOA already publishes revision-specific stores. Record the selected revision
at both endpoints. When an analysis is revised, publish a new derived revision
and update the inventory's preferred result.

## Shared scientific and publication contracts

- **Precision:** decode physical values before calculation and use float64
  regression arithmetic. Existing display packing or Float16 precision may be
  insufficient for some differences or significance calculations. Preserve
  selected scientific inputs at sufficient precision where necessary. Archived
  contour inputs provide an existing implementation precedent.
- **Grid compatibility:** compare grid signatures and coordinates. Regridding
  requires explicit configuration, including method and order relative to
  thresholding.
- **Feed identity:** resolve logical HRRR/RRFS sources without counting multiple
  physical feeds from the same initialization as separate cycles.
- **Missing data:** record expected and actual contributors. Require complete
  temporal coverage for swaths unless a recipe explicitly permits partial data.
- **Provenance:** record recipe version, input store identities, source
  revisions, initialization and valid times, forecast leads, and encoding.
- **Publication:** validate staging stores, consolidate metadata, and atomically
  publish immutable revisions.

Proposed output location:

```text
${WEBNMAP_DATA_ROOT}/grid/derived/<product>/<anchor>/<revision>.zarr
```

Use Zarr v2 and frame-oriented chunks compatible with current browser delivery.
Statistical fields need explicit precision policies and should not automatically
inherit lossy display encoding.

For spaghetti, reuse existing contour extraction and delivery infrastructure,
extending its identity with source cycle, source member, and derived-product
revision.

## Scheduling, retention, and delivery

Run post-processing as independently retryable jobs. Successful source
publication leaves a durable work notification; periodic reconciliation recovers missed notifications. Dependency signatures make replay idempotent and identify outputs affected by late data or revisions.

A failed derived job leaves the original ingest successful and remains visible
as its own failed job. Source retention must preserve the required lookback plus processing delay and protect inputs while a job reads them.

Register separate derived API sources. Browser products can then discover
available times, contributing cycles, completeness, and statistical method.
The browser selects fields and styles; cross-cycle computations are already
complete.

## Implementation sequence

1. **Shared planner and SfcOA differences:** establish alignment, revision
   handling, publication, and discovery with the simplest products.
2. **HRRR/RRFS lagged masks:** add paintballs, interval swaths, contributor
   metadata, and missing-member handling.
3. **Z500/MSLP forecast trends:** add regression diagnostics and archival
   statistical validation.
4. **Lagged spaghetti and ensemble extensions:** expand contour identities and
   explicit member/cycle weighting.

## Validation

Tests should cover wrong-cycle alignment, missing intervals, revisions,
incompatible grids, unit conversion, quantization effects, known synthetic
trends, and interrupted publication. Validate actual availability of required
fields and horizons before enabling each recipe.

This proposal defines a reusable temporal-processing system. Implementation,
scientific defaults, scheduling, retention changes, and operational deployment
remain future work.
