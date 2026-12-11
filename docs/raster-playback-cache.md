# Radar and satellite playback caches

MRMS and GOES advertise the same compressed-chunk IndexedDB policy: a shared
768 MiB disk cache with 24-hour entry expiration. Keys use the complete immutable
chunk URL, including source, frame timestamp and display revision. New arriving
frames use new URLs. The cache stores compressed bytes; decoded raster fields
are not retained in this disk tier.

The API source catalog exposes `zarr_chunk_cache_enabled`,
`zarr_chunk_cache_max_bytes` and `zarr_chunk_cache_ttl_ms`. The frontend passes
that policy to the Zarr decode worker. After a first successful download has
been persisted, a subsequent decode can read the compressed chunk from IndexedDB
without contacting the remote chunk server, including from a new worker.
Unavailable or evicted cache entries fall back to ordinary network retrieval.

GPU residency remains limited to an estimated 128 MiB and four frames per
raster source. A frame that leaves the GPU window still needs decoding and
texture upload, even on an IndexedDB hit. Thus removing the repeat network
transfer does not guarantee arbitrarily fast playback of full-resolution grids.
The byte limits describe tracked cache storage rather than total browser memory.

Restart/reload the API to advertise the MRMS policy, then reload the frontend
and load the radar loop once to populate the cache. In exported map diagnostics,
worker chunk requests report `indexedDbHit: true` when the disk cache supplied
the data. Metadata requests may still occur; a request metric representing a
local cached response does not itself establish a remote download.

`frontend/scripts/mrms-cache-smoke.browser.js` checks a real MRMS frame with a
new decode worker for each read and verifies identical decoded bytes and
IndexedDB chunk hits. Build with the adjacent Webpack configuration and serve
`fixture.json` (source, variable and cache policy) plus the published store at
`fixture.zarr`. The local Firefox result is recorded in
`docs/benchmarks/radar-contour-playback-20261203.json`; Safari was not directly
tested.

## End-of-loop playback

The timeline now uses `timelinePlayback.js`: one cancellable session owns its
timer, end pause and pending frame preparation. Forward/Backward toggles use the
session state while a cold frame is loading. Stopping or restarting invalidates
callbacks from the old session. A temporarily unready wrap retries frame 1
directly rather than repeatedly pausing on the last frame. A requested playback
frame also retains priority when the currently displayed frame repaints.

The actual playback helper was checked through repeated 117-frame forward and
reverse wraps, including clicking Forward while frame 1 was restoring and then
restarting the same mode. This test uses delayed frame preparation; it does not
allocate 117 full-resolution radar textures. See
`frontend/scripts/timeline-playback-smoke.browser.js` and
`docs/benchmarks/loop-wrap-contour-delivery-20261203.json`.
