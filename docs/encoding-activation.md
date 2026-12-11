# Model storage defaults to field-specific integer packing

Normal model downloads now use `packed-v1` at native resolution. Temperature
and dewpoint are Int16 at 0.1-degree increments; horizontal U/V wind components
are Int16 at 0.1 m/s increments; relative humidity is Uint8 at 1-percentage-point
increments. Heights and other fields retain their previous display policy.
SfcOA remains on its existing Float16 policy. No activation flag, alternate root,
new decoder, or separate test server is needed for new model publications.

From the repository root:

```bash
./webnmap ingest run hrrr -- --cycle latest
./webnmap ingest run rrfs -- --cycle latest
./webnmap ingest run gefs050 -- --cycle latest
./webnmap ingest run ifs_ens -- --cycle latest
./webnmap ingest run gfs -- --cycle latest
./webnmap ingest run sfcoa-hrrr -- --fetch --lookback-hours 12
```

Use the updated processor checkout, then choose a newly published model cycle
in the normal app. Output remains under the configured roots. Existing frontend
and backend readers already support the scale/offset representation. This code
change does not itself download or rewrite any forecast cycle.

## Automatic storage rules

- For RRFS (including subhourly), HRRR, GEFS, ECMWF IFS, and GFS, selected physical
  temperatures/dewpoints and horizontal wind components use Int16 with
  `scale_factor=0.1`, `add_offset=0`, and missing code −32768. Relative humidity
  uses Uint8 with `scale_factor=1`, `add_offset=0`, and missing code 255.
- Physical units remain unchanged in `.zattrs`: Celsius or Kelvin for temperature,
  m/s for wind, and percent for RH. The browser decodes physical values before its
  final Float16 plotting conversion. There is no custom quantization filter.
- Integer quantization error is at most half the selected increment before the
  plotting conversion: 0.05 degrees, 0.05 m/s, or 0.5 percentage points. This is
  intentionally lossy and can change previously displayed values. Float16 display
  conversion may add its own rounding. This is rounding, not spatial smoothing.
- Probabilities, ensemble spreads, vertical velocity, winds already in knots,
  and unrelated diagnostic fields retain their existing Float16/precision-hold
  policy. Heights retain Float16. Coordinates and member counts are unchanged.
- Pa fields are stored as Float16 hPa with `scale_factor=100`, `add_offset=0`,
  and physical `units=Pa`. Browser layers still receive physical Pa through
  their lazy multiplier. Scientific and backend readers restore Pa correctly.
- A reserved finite fill value is used for scaled pressure so CF readers promote
  before multiplication. The browser remaps the half-bit fill code to NaN.
- Coordinates and ensemble member-count arrays retain their existing types.
- Known precision holds retain Float32: tiny mixing ratios/mass concentrations,
  the ambiguous SfcOA RH field, and the high-range pyroCb threshold. SfcOA's
  current catalog has 135 default Float16 fields and nine held fields.
- Default compression is Blosc/Zstd6 with byte shuffle; probability and lapse-rate
  fields retain bit shuffle. Chunks remain full-grid with one time step.
- Units, range and reserved fill collisions are checked on every encoded block.
  Unrepresentable values fail atomic publication instead of silently clipping or
  falling back to another dtype. Existing display-equivalence guards remain on
  fields using the old Float16 policy, not on the newly rounded integer fields.

Custom configurations with explicit `storage_encoding` remain authoritative.
`--encoding float16` on model commands restores the previous policy for new
cycles; `--encoding packed-v1` explicitly selects the new default.
`--encoding legacy` on a model/SfcOA command requests the previous Float32
behavior. The earlier `--encoding display-v1` benchmark profile remains available
as a limited-field opt-in with its separate output roots; it is no longer needed
for ordinary downloads.

## Existing data and cache safety

Previously published model cycles are retained byte-for-byte. If the same
recipe/cycle already exists in Float16 or legacy encoding, a normal refresh keeps it;
`packed-v1` applies to new cycle URLs. It does not rewrite old chunks behind cached
URLs. Changes to non-encoding parts of an immutable recipe still cause an error.

Running `--cycle latest` will not convert the latest cycle if it already exists.
Wait for a new cycle, or use a separate output root for an isolated re-publication
of the same cycle. A separate root is not automatically added to the running API;
it is for an explicitly configured comparison. Do not delete working cycle stores
or rename a cycle to make it appear new.

SfcOA schema 6 includes the encoding policy in its revision hash. Polling
refetches schema-5 analyses still within the lookback window and creates new
immutable frame keys, leaving old revisions intact. Choose the newly indexed
revision in the app. Historical analyses outside the lookback window require
re-ingesting their original NetCDF files.

For verification, new model `webnmap.json` files report
`config.display_encoding=packed-v1` and a resolved `storage_encoding` policy.
SfcOA root attributes report `schema_version=6` and `display_encoding=float16`.
Model `.zarray` metadata shows `<i2` for packed temperature/U/V, `|u1` for RH,
and `<f2` for height. Packed `.zattrs` contain the physical units and scale/offset.
SfcOA remains Float16. Scaled pressure retains Pa units and its scale factor.

Validation includes actual compressed chunks from the model publisher decoded
through the real frontend Zarr worker, CF scientific-reader round trips, proxy
metadata/chunk checks, all model CLI defaults, probability/spread holds, fill and
overflow rejection, and preservation of old immutable cycles. Smaller payloads
do not by themselves establish an end-to-end loop speedup.

For storage/delivery timing comparisons, disable the separate RRFS contour
smoothing experiment (`webnmap.rrfs500ContourFwhmKm = '0'` in localStorage,
then reload) and keep the same look-ahead window. Otherwise filtering cost is
mixed into the encoding comparison. The storage profile itself does no spatial
smoothing and does not simplify or decimate the grid.
