# Text upper-air observation adapter

`temp.py` decodes land WMO TEMP (TTAA/TTBB/TTCC/TTDD) and PILOT
(PPAA/PPBB/PPCC/PPDD) reports using `fm35-decoder` 2.0.2. That Python
package implements the GEMPAK dcuair code forms; no GEMPAK runtime is needed.
This is a batch adapter, not an installed LDM service, persistent accumulator,
database writer, BUFR decoder, or profile API.

For an isolated replay, concatenate the complete bulletin batch for each
sounding, then provide its receipt-time reference with a UTC offset:

```sh
python -m backend.ingest_pipelines.observations.sounding.run \
  --reference-time 2026-12-10T12:05:00Z < bulletins.txt > profiles.json
```

The Python entry point `decode_temp_bulletins(text, reference_time)` returns
the same JSON-compatible list. It accepts WMO headings and multiple reports.
Malformed report headers raise an error rather than being silently skipped;
the underlying decoder may recover from or omit malformed level groups.
Only land reports are supported; ship and dropsonde reports are rejected.
The caller must retain and replay all parts when late parts or corrections
arrive; a single LDM delivery is not necessarily a complete sounding. No data
is persisted by this helper.

Reports are grouped by station and their **actual encoded hour**, with the
nearest month inferred from the supplied reference time. The encoded day/hour
is a nominal report time, not necessarily the actual balloon launch time.
Do not supply an arbitrary current time for old archived bulletins. One part
is selected per report type: correction/amendment sequences of the same kind
take precedence over the original regardless of input order. Conflicting
origins, ambiguous revisions, and differing unmarked retransmissions fail
explicitly. A corrected NIL replaces the earlier part. The SHA-256 revision
identifies the selected decoded reports and headers, not the original wire
bytes; raw report text and bulletin headings are retained in `reports`.

The library merges levels at 0.1 hPa, keeps reported below-surface levels, and
computes missing heights using its hypsometric reconstruction. Derived field
names are retained. Wind-only height levels that cannot be placed on pressure
remain in `height_winds`; source levels, missing-layer boundaries, remarks,
instrument codes, and special levels remain in the original `reports`. No
temperature, dewpoint, or wind interpolation is requested. Profile pressures
are Pa, temperatures/dewpoints K, heights geopotential meters, and winds m/s
and meteorological degrees; original reports and missing-layer pressures use
the decoder's documented hPa, Celsius, and m/s. Nullable values remain null.
Derived heights are estimates, not measured heights; the decoder can use dry
temperature where moisture is absent. Do not treat them as station elevation.

SHARPlib 1.4.3 is declared in the backend environment for future versioned
scientific diagnostics (`nwsspc.sharp.calc`); the decoder does not yet
calculate parcel or wind indices. Validate against representative provider
bulletins and independent sounding references before operational deployment.
Activating ingestion also requires separately designed durable part storage,
correction/replay behavior, LDM wiring, and reviewed publication targets.

## Verified Stage 0 implementation

The text TEMP/PILOT decoder is now wrapped by a source-independent
`vertical-profile-v1` adapter. The canonical module is
`backend/ingest_pipelines/common/profiles.py` and provides
identity, time, location, capability, sample-set, provenance, and collection
types. `decode_vertical_profile_bulletins(...)` preserves the existing decoder
and CLI while adding canonical pressure, temperature, dewpoint, height, and
wind sample sets.

The canonical text adapter currently retains:

- station ID and encoded observation time;
- pressure in Pa and geopotential height in m;
- temperature and dewpoint in K;
- wind direction in degrees and wind speed in m/s;
- independent pressure and height wind sample sets;
- decoder revision, replay input SHA-256, selected reports, missing layers,
  level types, and derived-height markers.

It does not infer latitude/longitude, station elevation, launch time, receipt
time, balloon position/drift, instrument metadata, or per-level elapsed time.
It does not derive u/v or calculate parcel or wind diagnostics. A separate
GEMPAK upper-air reader exists under `api/readers/gempak_reader.py`, but it is
not yet integrated as a canonical ingest adapter.

# Stage 0 Inventory Findings

The following issues were identified in the Stage 0 inventory of the sounding
implementation:

- [ ] **Missing Reports**: Some expected reports are not being received.
- [ ] **Extra Reports**: Reports are being received that were not expected.
- [ ] **Duplicate Reports**: The same report is being received multiple times.
- [ ] **Outdated Reports**: Reports with old reference times are being received.
- [ ] **Future Reports**: Reports with reference times in the future are being received.
- [ ] **Malformed Reports**: Some reports do not conform to the expected format.

# Canonical Adapter Boundary

The canonical adapter boundary for the sounding implementation is defined by
the following criteria:

- The adapter only accepts land WMO TEMP and PILOT reports.
- The adapter rejects ship and dropsonde reports.
- The adapter requires a valid UTC offset with the receipt-time reference.
- The adapter only processes complete bulletin batches for each sounding.
- The adapter does not persist any data; it is a pure decoding and replay
  mechanism.
- The adapter operates on a per-station and per-encoded hour basis.
- The adapter selects one part per report type, with corrections/amendments
  taking precedence.
- The adapter merges levels at 0.1 hPa and computes missing heights.
- The adapter retains derived field names and does not interpolate values.
- The adapter outputs profile pressures in Pa, temperatures/dewpoints in K,
  heights in geopotential meters, and winds in m/s and meteorological degrees.
- The adapter declares SHARPlib 1.4.3 for future scientific diagnostics, but
  does not calculate parcel or wind indices yet.
