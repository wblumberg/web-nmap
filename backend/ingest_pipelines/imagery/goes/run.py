"""Convert filed LDM GOES ABI CONUS NetCDF products into WebNMAP Zarr stores."""

from backend.ingest_pipelines.common import telemetry
import argparse
import fcntl
import logging
import os
import shutil
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import zarr
from netCDF4 import Dataset
from numcodecs import Blosc

from backend.ingest_pipelines.common.progress import Stage, timed, add_progress_arguments, configure_logging

LOG = logging.getLogger("goes_zarr_ingest")
CHANNELS = {2, 8, 13}
SATELLITES = {"GOES-18", "GOES-19"}
READ_BLOCK_ROWS = 512


def _coordinates(variable, stride):
    values = np.asarray(variable[::stride], dtype=np.float64)
    units = str(variable.units).lower()
    if units in ("microradian", "microradians"):
        values *= 1e-6
    elif units not in ("rad", "radian", "radians"):
        raise ValueError(f"unsupported {variable.name} units {units!r}")
    if values.size < 2 or not np.isfinite(values).all():
        raise ValueError(f"invalid {variable.name} coordinates")
    delta = np.diff(values)
    if not np.allclose(delta, delta[0], rtol=1e-5, atol=1e-10):
        raise ValueError(f"{variable.name} coordinates are not evenly spaced")
    return values


def _source_signature(path):
    stat = path.stat()
    return {"name": path.name, "size": stat.st_size, "mtime_ns": stat.st_mtime_ns}


def _metadata(dataset):
    satellite = str(dataset.satellite_id)
    channel = int(dataset.channel_id)
    if satellite not in SATELLITES or channel not in CHANNELS:
        raise ValueError(f"unsupported satellite/channel: {satellite} C{channel:02d}")
    if str(dataset.source_scene).upper() != "CONUS":
        raise ValueError(f"unsupported scene: {dataset.source_scene}")
    date_text = str(dataset.start_date_time)
    valid_time = datetime.strptime(date_text, "%Y%j%H%M%S").replace(tzinfo=timezone.utc)
    if valid_time.strftime("%Y%j%H%M%S") != date_text:
        raise ValueError(f"invalid start_date_time: {date_text!r}")
    proj = dataset.variables["fixedgrid_projection"]
    if (str(proj.grid_mapping_name) != "geostationary"
            or str(proj.sweep_angle_axis) != "x"
            or float(proj.latitude_of_projection_origin) != 0
            or not np.isclose(float(proj.perspective_point_height), 35786023, rtol=0, atol=1)
            or not np.isclose(float(proj.semi_major_axis), 6378137, rtol=0, atol=1)
            or not np.isclose(float(proj.semi_minor_axis), 6356752.31414, rtol=0, atol=1)):
        raise ValueError("projection does not match the WebNMAP geostationary renderer")
    longitude = float(proj.longitude_of_projection_origin)
    if not np.isfinite(longitude) or not -180 <= longitude <= 180:
        raise ValueError("invalid projection longitude")
    stride = 2 if channel == 2 else 1
    x = _coordinates(dataset.variables["x"], stride)
    y = _coordinates(dataset.variables["y"], stride)
    if x[0] >= x[-1] or y[0] <= y[-1]:
        raise ValueError("expected x increasing and y decreasing")
    variable = dataset.variables["Sectorized_CMI"]
    if variable.dimensions != ("y", "x") or variable.shape != (len(dataset.dimensions["y"]), len(dataset.dimensions["x"])):
        raise ValueError("Sectorized_CMI must have dimensions (y, x)")
    if np.dtype(variable.dtype) != np.dtype("int16"):
        raise ValueError("Sectorized_CMI must be packed int16")
    scale, offset = float(variable.scale_factor), float(variable.add_offset)
    if not np.isfinite(scale) or scale <= 0 or not np.isfinite(offset):
        raise ValueError("invalid CMI scale or offset")
    fill = int(variable.getncattr("_FillValue"))
    valid_min = int(variable.getncattr("valid_min"))
    valid_max = int(variable.getncattr("valid_max"))
    if valid_min > valid_max or valid_min <= fill <= valid_max:
        raise ValueError("CMI fill value overlaps the valid range")
    return satellite, channel, valid_time, stride, x, y, longitude, variable, scale, offset, fill, valid_min, valid_max


@timed(LOG, 'Convert GOES image')
@telemetry.work
def convert_file(path: Path, output_root: Path) -> tuple[Path, bool]:
    """Create one immutable store, returning its path and whether it was written."""
    telemetry.enable('input_bytes', 'output_bytes')
    telemetry.input_file(path)
    signature = _source_signature(path)
    with Dataset(path, "r") as dataset:
        (sat, channel, valid_time, stride, x, y, longitude, variable,
         scale, offset, fill, valid_min, valid_max) = _metadata(dataset)
        name = f"CONUS_{sat}_C{channel:02d}_{valid_time:%Y%m%dT%H%M%S}.zarr"
        parent = output_root / "raster" / "satellite" / sat / "CONUS" / f"C{channel:02d}"
        destination = parent / name
        parent.mkdir(parents=True, exist_ok=True)
        if destination.exists():
            existing = zarr.open_group(str(destination), mode="r")
            if existing.attrs.get("input_signature") != signature:
                raise FileExistsError(f"existing store does not match input: {destination}")
            return destination, False
        stage = Path(tempfile.mkdtemp(prefix=".goes-staging-", dir=parent))
        try:
            store = zarr.open_group(str(stage), mode="w", zarr_version=2)
            store.attrs.update({
                "grid_type": "geostationary", "ni": len(x), "nj": len(y),
                "ll_x": float(x[0]), "ur_x": float(x[-1]),
                "ll_y": float(y[-1]), "ur_y": float(y[0]), "sat_lon": longitude,
                "valid_time": valid_time.strftime("%Y-%m-%dT%H:%M:%SZ"),
                "satellite": sat, "channel": channel, "region": "CONUS",
                "input_signature": signature,
            })
            array = store.create_dataset(
                "CMI", shape=(len(y), len(x)),
                chunks=(len(y), len(x)),
                dtype="i2", fill_value=fill,
                compressor=Blosc(cname="zstd", clevel=5, shuffle=Blosc.BITSHUFFLE),
                write_empty_chunks=True,
            )
            array.attrs.update({
                "_ARRAY_DIMENSIONS": ["y", "x"], "scale_factor": scale,
                "add_offset": offset, "_FillValue": fill,
                "units": str(variable.units),
                "standard_name": str(variable.standard_name),
            })
            variable.set_auto_maskandscale(False)
            image = np.empty((len(y), len(x)), dtype=np.int16)
            for start in range(0, len(y), READ_BLOCK_ROWS):
                end = min(start + READ_BLOCK_ROWS, len(y))
                first = (len(y) - end) * stride
                last = (len(y) - start - 1) * stride
                block_started = time.monotonic()
                LOG.info("Reading %s: output rows %d-%d of %d",
                         path, start + 1, end, len(y))
                raw = np.asarray(variable[first:last + 1, :], dtype=np.int16)[::stride, ::stride][::-1]
                invalid = (raw == fill) | (raw < valid_min) | (raw > valid_max)
                raw = raw.copy()
                raw[invalid] = fill
                image[start:end, :] = raw
                LOG.info("Prepared %s: output rows %d-%d of %d (%.1fs)",
                         path, start + 1, end, len(y), time.monotonic() - block_started)
            LOG.info("Compressing and writing single image chunk: %s", path)
            chunk_started = time.monotonic()
            array[:] = image
            LOG.info("Wrote single image chunk: %s (%.1fs)", path, time.monotonic() - chunk_started)
            if _source_signature(path) != signature:
                raise RuntimeError(f"input changed during conversion: {path}")
            if destination.exists():
                raise FileExistsError(f"store appeared during conversion: {destination}")
            zarr.consolidate_metadata(str(stage))
            os.rename(stage, destination)
            telemetry.published(destination)
        finally:
            if stage.exists():
                shutil.rmtree(stage)
    return destination, True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path, help="NetCDF file or directory recursively containing NetCDFs")
    parser.add_argument("--output-root", type=Path, required=True,
                        help="same data root used by WEBNMAP_DATA_ROOT")
    parser.add_argument("--min-age-seconds", type=float, default=120,
                        help="skip files modified more recently than this (default: 120)")
    parser.add_argument('--max-age-hours', type=float, help='Skip older scan times, including inputs retained after output cleanup')
    add_progress_arguments(parser)
    args = parser.parse_args()
    configure_logging(args)
    if args.min_age_seconds < 0:
        parser.error("--min-age-seconds must be nonnegative")
    if args.max_age_hours is not None and (not np.isfinite(args.max_age_hours) or args.max_age_hours <= 0):
        parser.error('max-age-hours must be positive and finite')
    if args.input.is_file():
        paths = [args.input]
    elif args.input.is_dir():
        paths = sorted(args.input.rglob("OR_ABI-L2-CMIPC-*.nc"))
    else:
        parser.error(f"input not found: {args.input}")
    args.output_root.mkdir(parents=True, exist_ok=True)
    failures = 0
    published = already_present = skipped = 0
    batch_started = time.monotonic()
    LOG.info('GOES inputs=%d output=%s', len(paths), args.output_root)
    with (args.output_root / ".goes-ingest.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            LOG.error("another GOES conversion is running")
            return 1
        for path in paths:
            try:
                if time.time() - path.stat().st_mtime < args.min_age_seconds:
                    skipped += 1
                    LOG.info("Skipping recently modified file: %s", path)
                    continue
                if args.max_age_hours is not None:
                    with Dataset(path, 'r') as dataset:
                        valid = datetime.strptime(str(dataset.start_date_time), '%Y%j%H%M%S').replace(tzinfo=timezone.utc)
                    if time.time() - valid.timestamp() > args.max_age_hours * 3600:
                        skipped += 1
                        continue
                started = time.monotonic()
                LOG.info("Processing %s", path)
                result, written = convert_file(path, args.output_root)
                published += int(written)
                already_present += int(not written)
                LOG.info("%s: %s (%.1fs)", "Published" if written else "Already converted",
                         result, time.monotonic() - started)
            except (OSError, ValueError, KeyError, AttributeError, RuntimeError) as exc:
                LOG.exception("Failed to convert %s: %s", path, exc)
                failures += 1
    LOG.info('GOES summary inputs=%d published=%d already_present=%d skipped=%d failed=%d elapsed=%.1fs',
             len(paths), published, already_present, skipped, failures, time.monotonic() - batch_started)
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
