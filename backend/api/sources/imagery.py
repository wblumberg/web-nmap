"""Declare and configure backend data sources for imagery."""

from pathlib import Path
import os
import re

from .types.raster_source import RasterSource


# Local DATA_ROOT (matches registry pattern)
DATA_ROOT = Path(os.environ.get("WEBNMAP_DATA_ROOT", "/data/store/"))

################################################################################
# MRMS SOURCES
################################################################################


from ..mrms_catalog import PRODUCTS as MRMS_PRODUCTS, DISPLAY_REVISION

_MRMS_PRODUCTS = {name: (name, spec['label']) for name, spec in MRMS_PRODUCTS.items()}


class MRMSRasterSource(RasterSource):
    """Preserve MRMS valid-time seconds instead of collapsing frames to minutes."""
    def _make_key(self, valid_time):
        return valid_time.strftime('%Y%m%d_%H%M%S') + '_' + DISPLAY_REVISION


_MRMS_REGIONS = ["CONUS"]

def _mrms_source(region: str, product_dir: str, zarr_var: str, label: str) -> RasterSource:
    """Construct an MRMS raster source declaration."""
    source = MRMSRasterSource(
        source_id_    = f"MRMS_{region}_{zarr_var}",
        label_        = f"MRMS {region} — {label}",
        data_dir      = DATA_ROOT / f"raster/mrms/{region}/{product_dir}",
        filename_glob = f"data_*_{DISPLAY_REVISION}.zarr",
        time_regex    = (
            rf"data_"
            r"(?P<year>\d{4})(?P<month>\d{2})(?P<day>\d{2})\."
            rf"(?P<hour>\d{{2}})(?P<minute>\d{{2}})(?P<second>\d{{2}})_{DISPLAY_REVISION}\.zarr"
        ),
        source_type    = "RADAR_MOSAIC",
        data_category  = "gridded_imagery",
        source_group   = "MRMS",
        default_selected = 10,
        timeline_hours = 12,
        regions        = [region],
        zarr_transport=True,
    )
    # Opt-in while this large, frequently updating grid is benchmarked. Other
    # imagery and forecast sources remain on their established decode path.
    source.incremental_inventory = True
    source.variable_map = {zarr_var: zarr_var}
    source.zarr_decode_worker = True
    # Keep float16 display buffers as-is; precision fallbacks remain float32.
    source.zarr_preserve_native_dtype = True
    # Raster frames become GPU-resident after upload; retaining the decoded
    # field cache would keep (or later return) released CPU buffers.
    source.zarr_cache_decoded = False
    # Keep compressed radar chunks on disk, as for GOES. GPU eviction must
    # not turn every playback pass into another remote chunk transfer.
    source.zarr_chunk_cache_enabled = True
    source.zarr_chunk_cache_max_bytes = 768 * 1024 * 1024
    source.zarr_chunk_cache_ttl_ms = 24 * 60 * 60 * 1000
    # Bound radar texture residency just like satellite imagery. A ten-frame
    # CONUS loop otherwise keeps every full-resolution texture on the GPU.
    source.gpu_frame_budget_bytes = 1000 * 1024 * 1024
    source.gpu_frame_max_frames = 32
    source.gpu_upload_ahead_frames = 6
    return source

MRMS_SOURCES: dict[str, RasterSource] = {
    f"MRMS_{region}_{zarr_var}": _mrms_source(region, prod_dir, zarr_var, lbl)
    for region in _MRMS_REGIONS
    for prod_dir, (zarr_var, lbl) in _MRMS_PRODUCTS.items()
}

################################################################################
# GOES SOURCES
################################################################################

_GOES_CHANNELS = {
    "C02": "Visible (0.64 µm)",
    "C08": "Upper-Level WV (6.2 µm)",
    "C13": "Clean IR (10.3 µm)",
}

#_GOES_REGIONS = ["CONUS", "FullDisk", "Meso1", "Meso2"]
_GOES_REGIONS = ["CONUS"]

def _goes_source(sat_num: int, region: str, channel: str) -> RasterSource:
    """Construct a GOES imagery source declaration."""
    satellite = f"GOES-{sat_num}"
    label_sat = "GOES-East" if sat_num == 19 else "GOES-West"
    source = RasterSource(
        label_        = f"{label_sat} {region} — {channel} ({_GOES_CHANNELS.get(channel, channel)})",
        data_dir      = DATA_ROOT / f"raster/satellite/{satellite}/{region}/{channel}",
        filename_glob = f"{region}_{satellite}_{channel}_*.zarr",
        time_regex    = (
            rf"{region}_{satellite}_{channel}_"
            r"(?P<year>\d{4})(?P<month>\d{2})(?P<day>\d{2})T"
            r"(?P<hour>\d{2})(?P<minute>\d{2})(?P<second>\d{2})\.zarr"
        ),
        source_type    = "SATELLITE",
        data_category  = "gridded_imagery",
        default_selected = 10,
        timeline_hours = 3,
        regions        = [region],
        source_id_   = f"GOES-{'E' if sat_num == 19 else 'W'}_{region}_{channel}",
        source_group = "GOES-E" if sat_num == 19 else "GOES-W",   # ← UI top level
        zarr_transport=True,

    )
    source.incremental_inventory = True
    # Large GOES frames are decompressed and converted away from the UI thread.
    source.zarr_decode_worker = True
    # Benchmark large GOES chunks serially. Concurrent browser downloads have
    # shown substantial response-body contention for this product family.
    # Keep this source-scoped so MRMS, forecast grids, and other transports
    # retain their existing concurrency defaults.
    source.zarr_stream_concurrency = 2
    # Keep unpacked imagery in its native dtype; CF-packed imagery is decoded
    # to physical float32 values in the browser worker.
    source.zarr_preserve_native_dtype = True
    # Raster products release their CPU arrays after texture upload; cached
    # decoded fields would otherwise point at released buffers.
    source.zarr_cache_decoded = False
    # Compressed chunks are far smaller than decoded rasters and provide the
    # reload tier needed by a bounded decoded/GPU frame window.
    source.zarr_chunk_cache_enabled = True
    source.zarr_chunk_cache_max_bytes = 768 * 1024 * 1024
    source.zarr_chunk_cache_ttl_ms = 24 * 60 * 60 * 1000
    # Allow more GOES frames to remain resident to reduce playback reloads.
    source.gpu_frame_budget_bytes = 1536 * 1024 * 1024
    source.gpu_frame_max_frames = 64
    source.gpu_upload_ahead_frames = 6
    return source

# Build a dict  source_id → RasterSource  for all GOES-E combinations
GOES_SOURCES: dict[str, RasterSource] = {
    f"GOES-E_{region}_{ch}": _goes_source(19, region, ch)
    for region in _GOES_REGIONS
    for ch in _GOES_CHANNELS
}
GOES_SOURCES.update({
    f"GOES-W_{region}_{ch}": _goes_source(18, region, ch)
    for region in _GOES_REGIONS
    for ch in _GOES_CHANNELS
})
