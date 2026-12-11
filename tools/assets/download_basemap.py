#!/usr/bin/env python3
"""Download official global rasters and build WebNMAP's local XYZ PNG basemaps.

See docs/basemap-assets.md. --plan needs only Python's standard library.
"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import hashlib
from http.client import HTTPException
import json
import math
from pathlib import Path
import re
import shutil
import sys
import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
import zipfile

ROOT = Path(__file__).resolve().parents[2]
LIMIT = 85.0511287798066
HALF_WORLD = 20037508.342789244
SIZE = 256
STYLE_VERSIONS = {'terrain': 1, 'population': 2}
SOURCES = {
    'terrain': {
        'url': 'https://www.ngdc.noaa.gov/mgg/global/relief/ETOPO2022/data/30s/'
               '30s_surface_elev_gtif/ETOPO_2022_v1_30s_N90W180_surface.tif',
        'page': 'https://www.ncei.noaa.gov/products/etopo-global-relief-model',
        'attribution': 'NOAA NCEI, ETOPO 2022 (doi:10.25921/fd45-gt74)',
    },
    'population': {
        'url': 'https://jeodpp.jrc.ec.europa.eu/ftp/jrc-opendata/GHSL/'
               'GHS_WUP_POP_GLOBE_R2025A/'
               'GHS_WUP_POP_E2025_GLOBE_R2025A_54009_1000/V1-0/'
               'GHS_WUP_POP_E2025_GLOBE_R2025A_54009_1000_V1_0.zip',
        'page': 'https://human-settlement.emergency.copernicus.eu/ghs_wup_pop_r2025a.php',
        'attribution': 'European Commission JRC, GHS-WUP-POP R2025A, '
                       '2025 projection (doi:10.2905/adba95af-db56-4569-acd3-9513201eba30)',
    },
}


def write_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + '.tmp')
    temporary.write_text(json.dumps(data, indent=2) + '\n')
    temporary.replace(path)


def public_directory(path):
    """Create public asset directories independent of a restrictive shell umask."""
    missing = []
    current = path
    while not current.exists():
        missing.append(current)
        current = current.parent
    path.mkdir(parents=True, exist_ok=True)
    for directory in reversed(missing):
        directory.chmod(0o755)


def sha256(path):
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(8 * 1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def download(url, destination, attempts=5):
    """Resume partial immutable downloads; publish only a complete HTTP response.

    A digest receipt also detects damaged cached downloads on subsequent runs.
    These providers do not publish checksums here; this is a local integrity check.
    """
    receipt = destination.with_name(destination.name + '.download.json')
    if destination.exists() and receipt.exists():
        previous = json.loads(receipt.read_text())
        if previous['url'] == url and previous['sha256'] == sha256(destination):
            print(f'Using verified cache: {destination}', flush=True)
            return
        raise ValueError(f'Cache integrity mismatch: {destination}; move it aside and retry')
    if destination.exists():
        raise ValueError(f'Unverified cache file: {destination}; move it aside and retry')
    destination.parent.mkdir(parents=True, exist_ok=True)
    partial = destination.with_name(destination.name + '.part')
    partial_info = partial.with_name(partial.name + '.json')
    for attempt in range(attempts):
        try:
            info = json.loads(partial_info.read_text()) if partial_info.exists() else {}
            if info.get('url') != url:
                partial.unlink(missing_ok=True)
            offset = partial.stat().st_size if partial.exists() else 0
            headers = {'User-Agent': 'WebNMAP-basemap-assets/1.0', 'Accept-Encoding': 'identity'}
            if offset:
                headers['Range'] = f'bytes={offset}-'
                if info.get('validator'):
                    headers['If-Range'] = info['validator']
            with urlopen(Request(url, headers=headers), timeout=60) as response:
                if response.status == 206:
                    match = re.fullmatch(r'bytes (\d+)-(\d+)/(\d+)',
                                         response.headers.get('Content-Range', ''))
                    if not match or int(match[1]) != offset:
                        raise ValueError('Server returned an unexpected byte range')
                    expected = int(match[3])
                elif response.status == 200:
                    offset = 0  # A server may ignore Range, or If-Range may detect a change.
                    length = response.headers.get('Content-Length')
                    expected = int(length) if length else None
                else:
                    raise ValueError(f'Unexpected HTTP status: {response.status}')
                write_json(partial_info, {'url': url, 'validator': response.headers.get('ETag')
                                          or response.headers.get('Last-Modified')})
                print(f'Downloading {destination.name} from byte {offset:,}', flush=True)
                received = offset
                last_report = time.monotonic()
                with partial.open('ab' if offset else 'wb') as stream:
                    for chunk in iter(lambda: response.read(1024 * 1024), b''):
                        stream.write(chunk)
                        received += len(chunk)
                        if time.monotonic() - last_report >= 15:
                            total = f' / {expected:,}' if expected else ''
                            print(f'{destination.name}: {received:,}{total} bytes', flush=True)
                            last_report = time.monotonic()
            if not partial.stat().st_size or (expected is not None and partial.stat().st_size != expected):
                raise OSError('Incomplete download')
            checksum = sha256(partial)
            partial.replace(destination)
            write_json(receipt, {'url': url, 'sha256': checksum, 'bytes': destination.stat().st_size})
            partial_info.unlink(missing_ok=True)
            return
        except HTTPError as error:
            # A crash can leave a fully received .part file. Restart on 416.
            if error.code == 416:
                partial.unlink(missing_ok=True)
            elif error.code not in (408, 429, 500, 502, 503, 504):
                raise
            if attempt == attempts - 1:
                raise
            print(f'Download retry: {error}', file=sys.stderr, flush=True)
        except (OSError, URLError, HTTPException) as error:
            if attempt == attempts - 1:
                raise
            print(f'Download retry: {error}', file=sys.stderr, flush=True)
        time.sleep(min(2 ** attempt, 30))


def source_raster(layer, cache):
    url = SOURCES[layer]['url']
    archive = cache / url.rsplit('/', 1)[1]
    download(url, archive)
    if archive.suffix != '.zip':
        return archive
    # Extract only one raster, never paths from an untrusted archive.
    with zipfile.ZipFile(archive) as bundle:
        members = [m for m in bundle.infolist() if m.filename.lower().endswith('.tif')]
        if len(members) != 1:
            raise ValueError(f'Expected one GeoTIFF in {archive}, found {len(members)}')
        member = members[0]
        target = cache / Path(member.filename).name
        receipt = target.with_name(target.name + '.extract.json')
        if target.exists() and receipt.exists():
            info = json.loads(receipt.read_text())
            if info.get('crc') == member.CRC and info.get('sha256') == sha256(target):
                return target
        print(f'Extracting {target.name}', flush=True)
        temporary = target.with_name(target.name + '.part')
        with bundle.open(member) as source, temporary.open('wb') as output:
            shutil.copyfileobj(source, output, length=1024 * 1024)
        temporary.replace(target)
        write_json(receipt, {'crc': member.CRC, 'sha256': sha256(target)})
        return target


def tile_range(bounds, zoom):
    west, south, east, north = bounds
    count = 2 ** zoom

    def row(latitude):
        return (1 - math.asinh(math.tan(math.radians(latitude))) / math.pi) / 2 * count

    # Bounds represent an area; a boundary on a tile edge doesn't add another tile.
    x0 = max(0, math.floor((west + 180) / 360 * count))
    x1 = min(count - 1, math.ceil((east + 180) / 360 * count) - 1)
    y0 = max(0, math.floor(row(north) + 1e-10))
    y1 = min(count - 1, math.ceil(row(south) - 1e-10) - 1)
    return range(x0, x1 + 1), range(y0, y1 + 1)


def colorize(values, layer, zoom, y):
    import numpy as np

    valid = np.isfinite(values)
    data = np.where(valid, values, 0)
    if layer == 'population':
        # Official 1 km Mollweide cells have area 1 km²: inhabitants/cell = people/km².
        # Average density BEFORE applying the nonlinear display ramp.
        stops = np.log1p([0, 1, 10, 100, 1000, 10000, 50000])
        # A restrained, nearly neutral ramp leaves weather overlays prominent.
        colors = np.array([[44, 48, 52], [57, 61, 65], [72, 77, 81], [88, 94, 99],
                           [106, 112, 117], [125, 131, 136], [143, 149, 154]])
        scaled = np.log1p(np.maximum(data, 0))
        rgb = np.stack([np.interp(scaled, stops, colors[:, c]) for c in range(3)], axis=-1)
        alpha = np.where(valid & (data > 0), 255, 0)
    else:
        stops = [0, 200, 600, 1200, 2000, 3000, 4500, 6500]
        colors = np.array([[127, 159, 112], [159, 180, 125], [191, 194, 142],
                           [209, 191, 144], [188, 158, 125], [164, 146, 134],
                           [207, 204, 195], [249, 249, 245]])
        rgb = np.stack([np.interp(data, stops, colors[:, c]) for c in range(3)], axis=-1)
        pixels = SIZE * 2 ** zoom
        rows = y * SIZE + np.arange(data.shape[0]) - 1
        latitude = np.arctan(np.sinh(math.pi * (1 - 2 * (rows + 0.5) / pixels)))
        ground_spacing = (2 * HALF_WORLD / pixels) * np.cos(latitude)[:, None]
        dy, dx = np.gradient(data)
        dx = dx * 4 / ground_spacing
        dy = dy * 4 / ground_spacing
        # Northwest light, 45 degree altitude; normalized surface normal.
        light = (-0.5 * -dx + -0.5 * -dy + math.sqrt(0.5)) / np.sqrt(dx * dx + dy * dy + 1)
        rgb *= np.clip(0.65 + 0.5 * light, 0.35, 1.15)[..., None]
        rgb[data < 0] = [191, 214, 227]
        alpha = np.where(valid, 255, 0)
    return np.dstack((np.clip(rgb, 0, 255).astype('uint8'), alpha.astype('uint8')))


def build_tiles(layer, source, output, bounds, max_zoom, overwrite):
    import numpy as np
    import rasterio
    from PIL import Image
    from rasterio.enums import Resampling
    from rasterio.transform import from_bounds
    from rasterio.vrt import WarpedVRT
    from rasterio.windows import Window

    directory = output / layer
    public_directory(directory)
    configuration = {'style_version': STYLE_VERSIONS[layer], 'source_sha256': sha256(source),
                     'layer': layer, 'tile_size': SIZE, 'scheme': 'xyz'}
    manifest = directory / 'manifest.json'
    previous = json.loads(manifest.read_text()) if manifest.exists() else None
    if previous and previous['configuration'] != configuration:
        raise ValueError(f'{layer}: source/style changed; use a new --output directory')
    if previous is None and any(directory.glob('[0-9]*/*/*.png')):
        raise ValueError(f'{layer}: existing tiles have no manifest; use a new --output directory')
    # Record an incomplete run before writing any tile, allowing a safe restart.
    record = {'configuration': configuration, 'source': SOURCES[layer], 'max_zoom': max_zoom,
              'bounds': bounds, 'complete': False,
              'updated_utc': datetime.now(timezone.utc).isoformat()}
    write_json(manifest, record)
    manifest.chmod(0o644)
    written = skipped = 0
    started = last_report = time.monotonic()
    with rasterio.Env(GDAL_CACHEMAX=128 * 1024 * 1024), rasterio.open(source) as dataset:
        if dataset.crs is None or dataset.count != 1:
            raise ValueError('Source must be a georeferenced single-band raster')
        if layer == 'population':
            # Geographic count rasters cannot be interpreted as density this way.
            if (not dataset.crs.is_projected or
                    abs(abs(dataset.transform.a * dataset.transform.e) - 1_000_000) > 1):
                raise ValueError('Population source must use equal-area 1 km cells (GHSL Mollweide)')
            if 'moll' not in dataset.crs.to_string().lower() and 'moll' not in dataset.crs.to_wkt().lower():
                raise ValueError('Population source must use the GHSL Mollweide equal-area projection')
        for zoom in range(max_zoom + 1):
            dimension = SIZE * 2 ** zoom
            transform = from_bounds(-HALF_WORLD, -HALF_WORLD, HALF_WORLD, HALF_WORLD,
                                    dimension, dimension)
            xs, ys = tile_range(bounds, zoom)
            print(f'{layer}: zoom {zoom}, {len(xs) * len(ys):,} tiles', flush=True)
            # Reproject numerical data, not colors. A row of tiles uses at most
            # 34 MiB at zoom 7 and avoids recomputing overlapping VRT blocks.
            with WarpedVRT(dataset, crs='EPSG:3857', transform=transform,
                           width=dimension, height=dimension, dtype='float32',
                           nodata=float('nan'), resampling=Resampling.average,
                           warp_mem_limit=128) as warped:
                # Row order also reuses source blocks for strip-organized TIFFs.
                for y in ys:
                    values_row = None
                    for x in xs:
                        target = directory / str(zoom) / str(x) / f'{y}.png'
                        if target.exists() and not overwrite:
                            try:
                                with Image.open(target) as existing:
                                    if existing.size != (SIZE, SIZE) or existing.mode != 'RGBA':
                                        raise ValueError('Invalid tile dimensions or mode')
                                    existing.load()
                                skipped += 1
                                continue
                            except (OSError, ValueError):
                                pass  # Rebuild incomplete or damaged tiles.
                        if values_row is None:
                            # Read the selected row once, retaining a one-pixel
                            # halo around every tile for continuous hillshade.
                            left, top = max(0, xs.start * SIZE - 1), max(0, y * SIZE - 1)
                            right = min(dimension, xs.stop * SIZE + 1)
                            bottom = min(dimension, (y + 1) * SIZE + 1)
                            raw_row = warped.read(1, window=Window(left, top, right - left, bottom - top))
                            values_row = np.pad(raw_row, ((int(y == 0), int(y == 2 ** zoom - 1)),
                                                          (int(xs.start == 0), int(xs.stop == 2 ** zoom))),
                                                mode='edge')
                            del raw_row
                        offset = (x - xs.start) * SIZE
                        values = values_row[:, offset:offset + SIZE + 2]
                        rgba = colorize(values, layer, zoom, y)[1:-1, 1:-1]
                        public_directory(target.parent)
                        temporary = target.with_suffix('.png.part')
                        Image.fromarray(rgba).save(temporary, format='PNG', compress_level=3)
                        temporary.chmod(0o644)
                        temporary.replace(target)
                        written += 1
                        if time.monotonic() - last_report >= 15:
                            print(f'{layer}: {written:,} written, {skipped:,} reused; '
                                  f'{time.monotonic() - started:.0f}s elapsed', flush=True)
                            last_report = time.monotonic()
    record.update(complete=True, tiles_written=written, tiles_reused=skipped)
    write_json(manifest, record)
    manifest.chmod(0o644)
    print(f'{layer}: done, {written:,} written, {skipped:,} reused', flush=True)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--layer', choices=['both', *SOURCES], default='both')
    parser.add_argument('--max-zoom', type=int, choices=range(8), default=7)
    parser.add_argument('--bounds', type=float, nargs=4, metavar=('WEST', 'SOUTH', 'EAST', 'NORTH'),
                        default=[-180, -LIMIT, 180, LIMIT])
    parser.add_argument('--cache-dir', type=Path, default=ROOT / '.cache' / 'basemaps')
    parser.add_argument('--output', type=Path, default=ROOT / 'frontend/public/static/basemap')
    parser.add_argument('--terrain-source', type=Path, help='Use an existing ETOPO GeoTIFF (offline)')
    parser.add_argument('--population-source', type=Path, help='Use an existing GHSL 1 km Mollweide GeoTIFF')
    parser.add_argument('--download-only', action='store_true')
    parser.add_argument('--overwrite', action='store_true', help='Rebuild selected existing tiles')
    parser.add_argument('--plan', action='store_true', help='Show sources/counts without downloads or dependencies')
    args = parser.parse_args(argv)
    west, south, east, north = args.bounds
    if not all(math.isfinite(v) for v in args.bounds) or not (-180 <= west < east <= 180 and -90 <= south < north <= 90):
        parser.error('Bounds must be WEST < EAST, SOUTH < NORTH, within longitude/latitude limits')
    args.bounds = [west, max(-LIMIT, south), east, min(LIMIT, north)]
    if args.bounds[1] >= args.bounds[3]:
        parser.error('Bounds must intersect the Web Mercator latitude range')
    layers = list(SOURCES) if args.layer == 'both' else [args.layer]
    count = sum(len(xs) * len(ys) for z in range(args.max_zoom + 1)
                for xs, ys in [tile_range(args.bounds, z)])
    print(f'{count:,} tiles per layer; {len(layers) * count:,} total; zoom 0–{args.max_zoom}')
    print(f'Output: {args.output}\nCache: {args.cache_dir}')
    for layer in layers:
        print(f'{layer}: {getattr(args, layer + "_source") or SOURCES[layer]["url"]}')
    if args.plan:
        return 0
    try:
        if not args.download_only:
            import numpy  # noqa: F401
            import rasterio  # noqa: F401
            from PIL import Image  # noqa: F401
        args.cache_dir.mkdir(parents=True, exist_ok=True)
        # Prevent overlapping runs from racing on partial downloads and manifests.
        import fcntl
        public_directory(args.output)
        with (args.output / '.build.lock').open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            with (args.cache_dir / '.download.lock').open('a') as cache_lock:
                fcntl.flock(cache_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                for layer in layers:
                    source = getattr(args, layer + '_source') or source_raster(layer, args.cache_dir)
                    if not args.download_only:
                        build_tiles(layer, source, args.output, args.bounds, args.max_zoom, args.overwrite)
    except ImportError as error:
        parser.exit(1, f'Missing dependency: {error}. Run conda env update -f environments/python/assets.yaml\n')
    except (OSError, ValueError, KeyError, zipfile.BadZipFile) as error:
        parser.exit(1, f'Basemap build failed: {error}\n')
    except KeyboardInterrupt:
        parser.exit(130, 'Interrupted; rerun the same command to resume.\n')
    return 0


if __name__ == '__main__':
    sys.exit(main())
