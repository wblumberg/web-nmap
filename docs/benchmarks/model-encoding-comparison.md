# HRRR, GEFS, IFS, GFS and SfcOA encoding analysis

Measured 16 November 2026 using local immutable stores and full-resolution
chunks. No active source, production recipe or published store was changed.
The only application runtime change is a fast path for SfcOA pressure already
stored as Float16 hPa with physical Pa metadata; it preserves units, NaNs and
independently owned worker buffers.

## Scope

The benchmark covers 101 model/field combinations at three times each: 303
full-grid field samples, 3,995 encoding records, and 693 selected decoder probes.
The selections represent field families; they are not every field or every
cycle. Size totals below cover only the listed sampled fields/times, without
metadata, coordinates, coverage arrays or HTTP overhead.

| Source | Cycle / analyses | Grid | Fields tested | Times |
|---|---|---|---:|---|
| HRRR 48-hour | 2026111412 | 1799 × 1059 | 22 | F001, F024, F048 |
| HRRR 18-hour | 2026111412 | 1799 × 1059 | 7 | F001, F009, F018 |
| GEFS 0.5° ensemble | 2026111312, 31 members | 141 × 71 | 20 | F003, F072, F384 |
| ECMWF IFS ensemble | 2026111306, 51 members | 281 × 141 | 19 | F003, F072, F144 |
| GFS | 2026111312 | 281 × 141 | 8 | F001, F120, F384 |
| SfcOA-HRRR | Nov 15 22Z final; Nov 16 01Z final; Nov 16 03Z firstguess | 1799 × 1059 | 25 | Three immutable analyses |

HRRR/RRFS and SfcOA have matching cell counts and nominal 3-km Lambert geometry.
The stored SfcOA endpoints and spacing differ slightly, so this does not imply
that their coordinate arrays can be interchanged. No regridding was performed.
Older SfcOA revisions with 512 × 512 chunks were excluded; the comparison uses
the current full-grid chunk layout. The inventories and exact sample plan are
saved in `model-encoding-inventory.json` and `model-encoding-plan.json`.

## Size results

| Source | Current MiB | Same-display MiB (reduction) | Mixed proposal MiB (reduction) |
|---|---:|---:|---:|
| HRRR 48-hour | 104.12 | 55.55 (46.6%) | 47.40 (54.5%) |
| HRRR 18-hour | 25.63 | 15.65 (38.9%) | 14.39 (43.8%) |
| GEFS | 1.21 | 0.49 (59.5%) | 0.38 (68.4%) |
| ECMWF IFS | 4.21 | 1.64 (61.1%) | 1.30 (69.2%) |
| GFS | 1.98 | 0.84 (57.5%) | 0.74 (62.9%) |
| SfcOA | 299.47 | 143.80 (52.0%) | 123.03 (58.9%) |

“Same display” requires exactly the same sampled physical Float16 display
values as the current application. SfcOA RH and mixing ratios retain Float32
storage for the reasons below. It can change the original Float32 physical
values of other fields: it is a display-preservation criterion, not lossless
archival storage.

“Mixed proposal” additionally permits the explicit provisional error budgets
in the plan, and requires zero additional classification changes at the sampled
thresholds. One encoding is chosen per field across all three times. These are
analysis candidates, not approved scientific tolerances or production configs.
Do not extrapolate these percentages to all products, cycles or full timelines.

## Recommendations by model and field

### HRRR

Start with Float16 temperature/height and selected diagnostic fields, using byte
shuffle with Zstd level 6. The unchanged-display results already provide a
substantial payload reduction. Packed 0.1 m/s wind components are useful when
the additional rounding is acceptable. Bit shuffle won for some other packed
fields, so one global shuffle setting is not optimal.

The broader suite does not repeat RRFS's 75% result uniformly: precipitation,
reflectivity, existing source quantization, and other field distributions change
the ratio. Fine fixed-step packing also has range limits. Int16 with 0.01 mm
increments cannot represent a cumulative total above 327.67 mm; sampled HRRR
run totals reached 685.53 mm, and fine snow-depth packing also exceeded its
range. Such candidates were rejected rather than clipped.

The 18-hour and 48-hour rows have different field selections and valid times;
their percentages should not be interpreted as a controlled horizon comparison.

### GEFS and ECMWF IFS

Float16 is a good first step for means and many spreads, with byte/bit shuffle
selected by field. Bit shuffle did well on the original probability fields;
several other fields favored byte shuffle. Some statistical spreads compress
further as fixed-step integers, but their tolerances require explicit review:
for example, the tested temperature-spread candidate uses 0.1°C increments
(up to about 0.05°C storage rounding). It is not automatically appropriate for
all ensemble uses. Finer packing or Float16 remains an option.

A separate full-cycle check tested **event-count probability encoding** for four
fields per model: precipitation-type rain probability, wind-gust probability,
precipitable-water probability, and a CAPE probability. Store Uint8 event counts
with scale `100 / members` and a reserved missing code. This preserves the
probability lattice rather than rounding probabilities to whole percentages.

- GEFS: 105 frames per field, constant effective denominator 31; about 69.85%
  fewer compressed bytes for these four fields over the complete cycle.
- IFS: 49 frames per field, constant effective denominator 51; about 68.49%
  fewer compressed bytes for these four fields over the complete cycle.
- Every displayed Float16 value was unchanged across all these frames. Maximum
  physical reconstruction differences were below 0.000004 percentage points,
  reflecting the Float32 source's rounding of the count fractions.

The totals above choose a compressor consistently per field for the full-cycle
probability calculation. Full-cycle details are in
`model-encoding-ensemble-counts.json`.

**This depends on the actual effective denominator.** The check reads the
corresponding finite-member count at every finite probability cell, tests the
count lattice, and verifies display equivalence. Missing initialization chunks
are treated as missing values. Future cycles with spatially/time-varying valid
member counts, unsupported probability statistics, or a changed ensemble size
must fail this optimization and fall back, or store numerator and denominator
separately. `selected_member_count` alone is not sufficient proof. Neighborhood
probabilities and other smoothed probabilities cannot be assumed to use this
simple lattice.

GEFS and IFS are already much smaller than HRRR/SfcOA at the published grid
resolutions. Their percentage savings are useful, but the absolute bytes and
browser decode time are correspondingly small. Other loop-building costs may
be more noticeable after encoding changes.

### SfcOA-HRRR

The grid size is similar to RRFS, but field units and distributions need separate
policies. SfcOA currently uses Float32 with **bit shuffle**, unlike the dynamical
forecast publisher's byte-shuffle default. Both were compared against their
actual stored baselines.

- **Height and Kelvin temperature:** Float16 with byte shuffle is promising.
  Sampled 700-mb height storage shrank about 92%; 700-mb temperature about 90%.
  Kelvin Float16 has up to 0.125 K error here, unlike the much smaller error
  seen for RRFS temperatures stored in Celsius. It matches today's displayed
  values. A unit conversion after Float16 rounding cannot recover precision.
- **Wind:** Int16 at 0.1 m/s with field-specific shuffle gives substantial savings.
  Sampled added display differences stay within 0.0625 m/s, about 0.12 kt.
- **Pressure:** Raw Float16 Pa overflows. Store Float16 hPa with scale factor 100
  and physical `units=Pa`, then retain hPa as the renderer's backing field and
  apply the physical multiplier lazily. This matches the existing pressure
  display. The pressure candidates require scaled-Float16 publication support;
  the current dynamical publisher's storage-policy validator does not yet allow
  float packing metadata. SfcOA uses its own publisher as well.
- **Mixing ratios:** Keep physical Float32 storage for now. At least one sampled
  `mixr_700mb` analysis has 203 nonzero values that already become zero in the
  current Float16 display. Switching storage to Float16 would make that loss
  permanent upstream. Scaling to g/kg before Float16, with lazy conversion back
  to physical units, is worth investigating separately. Simply unpacking to
  Float16 kg/kg would retain the current underflow problem.
- **RH needs a unit check:** `relh_2m` metadata says `%`, but values across the
  three samples span approximately 0.04–1.05, strongly suggesting fraction-like
  storage. The plotting definition expects 0–100%. Whole-percent Uint8 packing
  produces an impressive but misleading size reduction while discarding much
  of the variation. It is excluded from the recommendations; the analysis
  holds RH at Float32 and makes no data/unit correction. Verify the original
  provider field definition before normalizing or changing this field.
- **CAPE, helicity and composite indices:** Float16 often wins without changing
  the current display. Avoid a single integer step/range for all diagnostics:
  one SCP candidate exceeded its proposed integer range.

## Decode cost

| Source | Firefox current → same display → mixed, ms | Node/polyfill current → same display → mixed, ms |
|---|---:|---:|
| HRRR 48-hour | 949.0 → 531.0 → 545.0 | 1459.6 → 500.0 → 508.3 |
| HRRR 18-hour | 303.0 → 182.0 → 198.0 | 473.8 → 173.8 → 178.8 |
| GEFS | 6.9 → 4.9 → 4.8 | 8.2 → 3.4 → 3.4 |
| ECMWF IFS | 21.5 → 12.6 → 13.6 | 26.8 → 8.6 → 9.2 |
| GFS | 10.1 → 6.8 → 6.8 | 12.1 → 4.4 → 4.5 |
| SfcOA | 1335.0 → 763.0 → 853.0 | 4999.4 → 741.6 → 762.4 |

These are sums of median per-field decoder/conversion times for the same
samples as the size table. They are **not end-to-end loop-build times**. Compressed
bytes are loaded into memory first; network, metadata opening, layer creation,
contours, labels and GPU setup are excluded. Each array receives a warmup and
three measured batches. Grids below 100,000 cells use 20 decodes/conversions per
batch to reduce browser timer quantization; larger grids use one. The reported
per-array time is the median per-operation batch time. Small timing differences
should not be treated as robust throughput differences.

Native Firefox Float16 and the Node Float16 polyfill were both tested. Decodes
ran sequentially in each probe; the final Node and browser probes ran separately.
All JavaScript display-error measurements are checked against independent NumPy
calculations, including SfcOA pressure in physical Pa.

The first pressure experiment was a useful rejection: passing Float16 hPa through
the generic scaled-array unpacker spent about one second per full-grid pressure
field in the initial browser measurement, erasing the transfer advantage. The
new direct hPa-backing path avoids re-quantizing those values and copies only
when ownership is required for worker transfer. Finite missing-value sentinels
still use the full unpacking path. Initial pressure timings are preserved in
the `model-encoding-*-pressure-before.json` files.

## Implementation and next rollout steps

This analysis added reusable Python comparison, selection and event-count
validation tools, generalized the installed-library JavaScript probe to multiple
models and normalized pressure, and added the pressure fast path with tests.
Production datasets, model recipes and SfcOA ingest settings remain unchanged.

A staged implementation should:

1. Start with the unchanged-display policies; apply additional integer rounding
   only to fields with accepted tolerances. Validate the complete selected
   timelines and product contours/sampling before rollout.
2. Add per-field compressor overrides: the existing model storage policy has
   per-field dtype/packing but one compressor configuration for all configured
   fields. Keep meaningful physical-unit and overflow/missing-value guards.
3. Add Float16 hPa storage to SfcOA with explicit scale metadata, and keep the
   optimized lazy pressure backing through worker and fallback decoding. Confirm
   both paths during application A/B tests.
4. Resolve SfcOA RH units and design scaled backing for tiny physical quantities.
5. Add full-cycle denominator guards before enabling event-count probabilities.
   Include encoding parameters in the recipe identity. For SfcOA, update the
   versioned recipe/hash (currently schema version 5) so changed encodings get
   new immutable frame keys. Forecast changes also need new immutable URLs or
   newly published cycles; do not replace bytes behind old cached URLs.
6. Measure cold/warm application load time and playback residency after these
   changes. Compression does not resolve eager preparation of every forecast
   frame or eliminate contour/GPU costs.

## Reproduce and artifacts

Run the processor Python and frontend Node from the repository root. Pick a new
candidate directory, since existing output is protected. `--resume` can resume
unchanged completed samples after an interrupted encode run.

```bash
python -m tools.zarr.benchmark_model_encoding \
  --plan docs/benchmarks/model-encoding-plan.json \
  --output /tmp/model-encoding-new
python -m tools.zarr.benchmark_ensemble_counts \
  --directory /tmp/model-encoding-new --report /tmp/event-count-validation.json
python -m tools.zarr.summarize_model_encoding \
  --directory /tmp/model-encoding-new --report /tmp/model-summary.json
node frontend/scripts/benchmark-rrfs-encoding.mjs \
  /tmp/model-encoding-new /tmp/model-node.json
RRFS_BENCHMARK_OUTPUT=/tmp/model-encoding-new \
  node frontend/node_modules/webpack/bin/webpack.js \
  --config frontend/scripts/rrfs-encoding-probe.webpack.cjs
python -m tools.zarr.serve_encoding_benchmark \
  --directory /tmp/model-encoding-new --report /tmp/model-firefox.json --port 8766
# Open http://127.0.0.1:8766/ and wait for "Benchmark complete".
python -m tools.zarr.summarize_model_encoding \
  --directory /tmp/model-encoding-new --report /tmp/model-summary.json \
  --node-report /tmp/model-node.json --browser-report /tmp/model-firefox.json
```

The saved summary includes per-field proposals, units, rounding errors, threshold
constraints, holds and publisher-extension requirements. The compressed full
measurement manifest includes all tested candidates and rejections. The isolated
chunk fixtures remain under `/tmp/webnmap-model-encoding-comparison`; they are
temporary benchmark artifacts, not published model stores.

Validation: 14 Python tests cover the comparison tools and publication guards;
28 targeted frontend tests cover the probe, exact half-bit rounding, pressure
normalization, worker ownership, fill values, and existing forecast/MRMS paths.
The production frontend build was also checked. No end-to-end map playback A/B
comparison was performed in this analysis.


## Activation follow-up

The conservative Float16 profiles are now wired to the opt-in
`--encoding display-v1` workflow. See [encoding activation](../encoding-activation.md).
Per-field compressor support, scaled pressure publication with finite CF fill,
Python reader unpacking, and profile-specific SfcOA hashes have been added.
Production defaults remain legacy; no data download or service switch was done
as part of this activation implementation. Integer/event-count profiles remain
experimental.


## Default Float16 storage — 16 November 2026

The earlier opt-in activation workflow is superseded for ordinary downloads.
Float16 is now the default for display fields in the normal model and SfcOA
roots, including fields beyond the benchmarked subset. Pa fields receive hPa
backing automatically; identified precision/unit exceptions remain Float32.
Existing model-cycle bytes are kept unchanged. SfcOA schema 6 creates fresh
revision keys. See the updated [storage instructions](../encoding-activation.md).
