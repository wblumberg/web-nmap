# GOES CONUS NetCDF to Zarr

This converter scans filed LDM ABI L2 CMIPC NetCDF products for GOES-18 and
GOES-19 channels 02, 08 and 13. It does not configure LDM or ingest MRMS.
Keep the original NetCDF archive while validating the output.

Channel 02 is sampled at every other source pixel in both dimensions; channels
08 and 13 retain native resolution. Rows are reversed into the south-to-north
order expected by the renderer. The original packed int16 values, fill value,
scale and offset are retained; out-of-range values are made missing. Grid
bounds describe pixel centers in scan-angle radians. Each new Zarr v2 store
contains one full-image CMI chunk, compressed with Blosc/zstd (level 5,
bitshuffle) and served unchanged by the Zarr proxy. Fetching the full image
therefore requires one chunk request, in addition to metadata requests. The browser
decompresses and converts packed imagery to physical float32 values, with
missing pixels as NaN. This uses more browser/GPU memory than packed integers.
One full-image chunk also means a partial read must fetch and decompress the
entire image; actual latency depends on network and browser performance.

## Running

Use the backend Python environment (NumPy, netCDF4, Zarr and numcodecs are
required). The worker account needs read/search access to the LDM files and
write/search access to the output root; the API account needs read/search
access to the resulting stores. Arrange directory permissions or a shared group
and umask accordingly, without exposing private home directories.

From the repository root, for one completed file:

```sh
/path/to/python backend/ingest_pipelines/imagery/goes/run.py \
  /path/to/OR_ABI-L2-CMIPC-M6C08_G19_example.nc \
  --output-root /data/store
```

The output root must match the backend's `WEBNMAP_DATA_ROOT`. Stores are placed
under `raster/satellite/GOES-19/CONUS/C08/` (or the matching satellite and
channel), with the timestamped filename expected by the catalog. A directory
input is searched recursively for `OR_ABI-L2-CMIPC-*.nc`.
The converter logs when it starts each file and before and after each output
row block, including elapsed time. Channel 02 is read in contiguous source
blocks before subsampling to avoid slow strided NetCDF reads. The converter
assembles the full packed image in memory and compresses it once. A typical
C02 image uses about 29 MiB for the output and up to 20 MiB for a source block,
plus masks, compression buffers and the NetCDF chunk cache.

The default `--min-age-seconds 120` skips recently modified files. This is
only a heuristic, not proof LDM has finished writing: prefer filing to a
temporary name followed by atomic rename when practical. Failures are logged
and cause a nonzero exit; the next run retries. A file changing during
conversion is rejected. Test the actual LDM filing and permissions before
scheduling.

Run cron as the output owner using absolute paths and capture stderr as well as
stdout. For example, a small wrapper can select today's **and yesterday's**
UTC archive directories, invoke the command sequentially for each existing
directory, and report failures. Schedule it once per minute only if it can
finish within that interval; concurrent invocations for the same output root
fail rather than overlap. Limit scans to recent directories instead of
recursively rescanning the entire archive. This also prevents deleted old
stores from being recreated by a retention job. Run a specific file or date
directory explicitly for backfills.

Each store is staged alongside its destination and renamed into place only
after conversion succeeds. A normal failed conversion removes its staging
directory; a crash can leave a hidden `.goes-staging-*` directory. Investigate
before removing stale staging directories. Publication is atomic but not
fsync-backed, so retain source files for recovery after a power failure.

An existing destination is skipped only if the input filename, size and
mtime match. This is not a content hash or an integrity check of all chunks.
Existing multi-chunk stores are not automatically rewritten and will keep
their original layout. To convert them, first validate output in a separate
root, then coordinate replacement with API users, retention and cache expiry.
Different inputs for the same satellite/channel/time are rejected, not
silently overwritten. Investigate a mismatch, corrupt store or reprocessed
product and coordinate removal/replacement with cache expiry and API users
before replaying it. Use one output root and this CLI's lock for all writers;
calling `convert_file` independently bypasses that lock.
