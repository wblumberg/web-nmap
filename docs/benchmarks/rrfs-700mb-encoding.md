# Full-resolution RRFS 700-mb encoding comparison

Measured 16 November 2026. Source: local RRFS cycle `2026111406`, native
1799 × 1059 grid. No spatial thinning or reduced-resolution overview was added.

## Result and selected policy

The complete F000–F084 timeline's five display fields shrink from **1435.35 MiB
to 352.94 MiB: 75.41% fewer compressed data bytes**. This was measured from the
actual isolated publication, not extrapolated from sampled forecast hours.
Coordinates, coverage arrays, metadata, HTTP overhead and other products are
excluded from these byte totals. The isolated store occupies about 356 MiB on
disk including supporting data and filesystem overhead.

| Field | Selected storage | Source MiB, all 85 hours | Selected MiB | Maximum final display error versus Float32 source |
|---|---|---:|---:|---:|
| Height | Float16 | 307.31 | 21.20 | 1.0 m |
| Temperature | Float16 | 169.16 | 73.49 | 0.006251°C |
| U wind | Int16, 0.1 m/s increments | 437.79 | 98.79 | 0.06210 m/s |
| V wind | Int16, 0.1 m/s increments | 450.23 | 97.90 | 0.06227 m/s |
| RH | Uint8, 1 percentage-point increments | 70.87 | 61.56 | 0 percentage points |

All selected fields use **Blosc/Zstd level 6 with byte shuffle**. Other fields
keep the existing Float32/Zstd3 policy unless explicitly configured.

Height and temperature match the existing Float16 display exactly. RH is
already integer-valued in this cycle and remains exact; no RH ≥70% threshold
classifications changed. Wind storage rounding is below 0.05 m/s; the subsequent
Float16 display rounding brings the maximum error to about 0.0623 m/s. The
largest wind difference from the existing display is 0.0625 m/s, about 0.12 kt.
Missing masks, physical units, coordinate values, grid shape, chunk layout and
the entire timeline were checked against the source.

These error measurements apply to this cycle. Publication checks reject
unrepresentable values and reserved missing-value collisions in future cycles.
Future RH with fractional values would round to the nearest percentage point.
Temperature remains Float16: integer temperature packing would save another
0.76 MiB across the sampled three hours but would introduce additional rounding.

## Candidate comparison and decoder timing

F001, F024 and F084 were encoded with Float32, Float16, and scaled integers,
byte/bit shuffle, and Zstd levels 3/6: 12 candidates × 15 field/hour pairs.
Packed candidates use 1 m height, 0.1°C temperature, 0.1 m/s winds, and 1% RH.
The selected mix uses Float16 height/temperature and packed wind/RH.

| Encoding | Compressed MiB, three sampled hours | Firefox decode + conversion, ms | Node/polyfill decode + conversion, ms |
|---|---:|---:|---:|
| Float32, byte, Zstd3 (current) | 50.77 | 254 | 362 |
| Float32, byte, Zstd6 | 46.74 | 228 | 331 |
| Float16, byte, Zstd3 | 20.16 | 151 | 135 |
| Float16, byte, Zstd6 | 18.93 | 135 | 112 |
| Float16, bit, Zstd6 | 22.93 | 123 | 110 |
| Packed integers, byte, Zstd6 | 12.55 | 120 | 117 |
| Packed integers, bit, Zstd6 | 13.12 | 109 | 115 |
| Selected mix, byte, Zstd6 | **12.77** | **117** | **110** |

Byte shuffle wins on size here. Bit shuffle is slightly faster to decode in
some cases, but increases downloaded bytes. The selected mix's sampled payload
is 74.85% smaller than the current encoding.

The JavaScript probe uses the application's installed Zarrita/Blosc decoder,
preloads compressed bytes before timing, warms once per array, and records the
median of three repetitions. Table timings sum the per-array medians for the
15 field/hour pairs; the mixed row selects the corresponding measured field
encodings. Firefox 153 used native Float16; Node 22 used the Float16 polyfill.
First-decode timings are also recorded, but codec initialization may already
be warm from preceding arrays. Browser timer resolution, sequential candidate
order and JIT warmup limit interpretation of small differences.

These are **codec/conversion measurements, not total loop-build timings**.
They exclude network transfer, contour extraction, labels, sampler/layer
construction, rendering and GPU setup. A cold/warm end-to-end application A/B
comparison remains necessary after activating a separate immutable URL path.

Integer conversion originally spent about 4.29 seconds across the 15 chunks
under the polyfill. Writing through cached integer-to-half lookup tables reduced
that conversion total to about 34 ms, with no intermediate full Float32 grid.
The tables cover signed/unsigned 8/16-bit inputs, are keyed by scale/offset/fill,
and are bounded to 16 entries (at most about 2 MiB per worker). Exhaustive
integer-range tests compare the bit patterns with the Float16 reference.

## Implementation and publication status

- `storage_encoding.version=1` declares per-output dtype, physical units and
  optional scale/offset, plus the compressor settings. It participates in the
  recipe fingerprint and is recorded in the Zarr attributes and manifest.
- Range checks run lazily on full-grid chunks before casting. NaNs map to
  reserved integer fill codes. Unknown outputs, mismatched units, overflow and
  missing-value collisions fail publication. Atomic staging and immutable
  cycle checks remain in effect.
- Both default forecast decoding and the preserve-native path unpack CF scale,
  offset and fill values before plotting. The main-thread fallback also works.
- The experimental recipe is
  `config/pipelines/forecasts/dynamical/products/experiments/rrfs84_700mb_display_v1.json`.
  It contains only the five benchmarked fields; production recipes were not
  changed. Other pressure levels and products have not been evaluated.
- All 85 hours were published to
  `/tmp/webnmap-rrfs-encoding-700mb/published/dynamical_rrfs84/2026111406.zarr`.
  This is an isolated temporary validation artifact. The active API and live
  forecast stores were not switched or overwritten.

Do not switch a data root and serve this changed cycle at the same existing
URLs. A rollout must use a new URL namespace/cache identity for this cycle, or
apply the policy to a newly published cycle whose URLs have never served the
old encoding. Deploy the decoder update before serving packed fields. To extend
this policy to the production recipe, merge `storage_encoding` from the
experimental recipe while retaining the production recipe's complete variable
list. Do not replace the full production recipe with this five-field experiment.

## Reproduce

From the repository root, use the installed processor Python and frontend Node
environment. Choose a new, nonexistent candidate output directory on each run.

```bash
python -m tools.zarr.benchmark_rrfs_encoding \
  --store /data/store/grid/dynamical/dynamical_rrfs84/2026111406.zarr \
  --output /tmp/rrfs-encoding-new

node frontend/scripts/benchmark-rrfs-encoding.mjs \
  /tmp/rrfs-encoding-new /tmp/rrfs-node.json

RRFS_BENCHMARK_OUTPUT=/tmp/rrfs-encoding-new \
  node frontend/node_modules/webpack/bin/webpack.js \
  --config frontend/scripts/rrfs-encoding-probe.webpack.cjs

python -m tools.zarr.serve_encoding_benchmark \
  --directory /tmp/rrfs-encoding-new --report /tmp/rrfs-browser.json
# Open http://127.0.0.1:8765/ in the browser to run and collect the result.
```

Publish and validate the complete local timeline without contacting the provider:

```bash
python -m tools.zarr.reencode_forecast \
  --store /data/store/grid/dynamical/dynamical_rrfs84/2026111406.zarr \
  --config config/pipelines/forecasts/dynamical/products/experiments/rrfs84_700mb_display_v1.json \
  --output-root /tmp/rrfs-encoding-new/published --workers 2

python -m tools.zarr.validate_display_encoding \
  --source /data/store/grid/dynamical/dynamical_rrfs84/2026111406.zarr \
  --candidate /tmp/rrfs-encoding-new/published/dynamical_rrfs84/2026111406.zarr \
  --report /tmp/rrfs-publication.json
```

Detailed measurements are in `rrfs-700mb-firefox.json`, `rrfs-700mb-node.json`,
and `rrfs-700mb-publication.json` beside this report. The `before-packed-optimization`
files retain the initial conversion measurements.


Validation completed: 34 backend tests covering publication, routing and source
catalogs; 25 targeted frontend tests covering integer rounding, worker and
main-thread decoding, pressure normalization, and existing Float16/MRMS paths.
The production frontend build passed with asset-size warnings. The isolated
85-hour data validation checked every chunk; no end-to-end map playback test
was performed.
