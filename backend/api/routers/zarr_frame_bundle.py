"""One HTTP response containing a forecast frame's unchanged compressed chunks.

WNFB v1: magic (4 bytes), little-endian JSON-header length (uint32), UTF-8 JSON,
then concatenated chunk bytes. Offsets in the header are relative to the payload.
The first version supports materialized Zarr v2 arrays chunked as (1, ny, nx).
Unsupported layouts return 501 so clients can use ordinary chunk delivery.
"""
import json
import math
from pathlib import Path
import re
import struct
from time import perf_counter

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import Response
from starlette.concurrency import run_in_threadpool

from ..sources.registry import get_source
from ..sources.types.inventory_io import run_inventory_io
from .zarr_proxy import _load_time_coord, _synthesise_2d_zarray

router = APIRouter(tags=['Zarr Frame Bundles'])
MAGIC = b'WNFB'
MAX_VARIABLES = 16
MAX_HEADER_BYTES = 1024 * 1024
MAX_BUNDLE_BYTES = 128 * 1024 * 1024


def _inside(root, path):
    resolved = path.resolve()
    if not resolved.is_relative_to(root):
        raise HTTPException(400, 'Bundle array or chunk escapes its store')
    return resolved


def _build_bundle(source_id, cycle, fhr, arrays):
    started = perf_counter()
    plans, time_indices = [], {}
    total_bytes = 0
    for requested_name, disk_name, store_path in arrays:
        root = Path(store_path).resolve()
        if (root / 'zarr.json').exists():
            raise HTTPException(501, 'Frame bundles currently require Zarr v2')
        array_root = _inside(root, root / disk_name)
        try:
            meta = json.loads(_inside(root, array_root / '.zarray').read_text())
            attrs_path = _inside(root, array_root / '.zattrs')
            attrs = json.loads(attrs_path.read_text()) if attrs_path.exists() else {}
        except (OSError, ValueError) as exc:
            raise HTTPException(501, f'Unavailable bundle metadata for {requested_name}') from exc
        if not isinstance(meta, dict) or not isinstance(attrs, dict):
            raise HTTPException(501, 'Unsupported bundle metadata')
        shape, chunks = meta.get('shape', []), meta.get('chunks', [])
        dims = attrs.get('_ARRAY_DIMENSIONS', [])
        if (not isinstance(shape, list) or not isinstance(dims, list) or
                len(shape) != 3 or chunks != [1, *shape[1:]] or
                any(not isinstance(n, int) or n <= 0 for n in shape) or
                dims and (len(dims) != 3 or dims[0] not in ('time', 'valid_time'))):
            raise HTTPException(501, f'{requested_name} requires one full spatial chunk per forecast hour')
        if root not in time_indices:
            hours, _ = _load_time_coord(str(root))
            matches = [i for i, hour in enumerate(hours) if math.isclose(hour, fhr, rel_tol=0, abs_tol=1e-7)]
            if len(matches) != 1:
                raise HTTPException(404, 'Exact forecast hour is absent from the store time coordinate')
            time_indices[root] = (matches[0], len(hours))
        index, count = time_indices[root]
        if shape[0] != count:
            raise HTTPException(501, f'{requested_name} has a different time coordinate')
        separator = meta.get('dimension_separator', '.')
        if separator not in ('.', '/'):
            raise HTTPException(501, 'Unsupported chunk key encoding')
        chunk = _inside(root, array_root / separator.join(map(str, (index, 0, 0))))
        if not chunk.is_file():
            raise HTTPException(501, f'{requested_name} requires sparse-fill chunk delivery')
        length = chunk.stat().st_size
        if length <= 0:
            raise HTTPException(501, f'{requested_name} has an empty chunk')
        total_bytes += length
        if total_bytes + 8 > MAX_BUNDLE_BYTES:
            raise HTTPException(413, 'Frame bundle exceeds the size limit')
        virtual = _synthesise_2d_zarray(str(root), disk_name)
        if virtual is None or len(virtual['shape']) != 2 or virtual['chunks'] != virtual['shape']:
            raise HTTPException(501, 'Unsupported virtual array layout')
        attrs = {**attrs, '_ARRAY_DIMENSIONS': dims[1:] if dims else ['y', 'x']}
        plans.append((requested_name, chunk, length, virtual, attrs))
    plan_ms = (perf_counter() - started) * 1000
    fields, payloads, offset = [], [], 0
    read_started = perf_counter()
    for name, chunk, length, metadata, attrs in plans:
        payload = chunk.read_bytes()
        if len(payload) != length:
            raise HTTPException(409, 'Chunk changed while building the frame bundle')
        fields.append(dict(name=name, metadata=metadata, attrs=attrs, chunkKey='0.0', offset=offset, length=length))
        payloads.append(payload)
        offset += length
    read_ms = (perf_counter() - read_started) * 1000
    pack_started = perf_counter()
    try:
        header = json.dumps(dict(version=1, sourceId=source_id, cycle=cycle, fhr=fhr,
            payloadBytes=offset, fields=fields), separators=(',', ':'), allow_nan=False).encode('utf-8')
    except (TypeError, ValueError) as exc:
        raise HTTPException(501, 'Bundle metadata is not JSON-compatible') from exc
    if len(header) > MAX_HEADER_BYTES or 8 + len(header) + offset > MAX_BUNDLE_BYTES:
        raise HTTPException(413, 'Frame bundle exceeds the size limit')
    content = b''.join([MAGIC, struct.pack('<I', len(header)), header, *payloads])
    pack_ms = (perf_counter() - pack_started) * 1000
    return Response(content, media_type='application/vnd.webnmap.frame-bundle', headers={
        'Cache-Control': 'public, max-age=3600, no-transform',
        'Content-Encoding': 'identity',
        'X-Content-Type-Options': 'nosniff',
        'X-WebNMAP-Bundle-Version': '1',
        'X-WebNMAP-Bundle-Fields': str(len(fields)),
        'Server-Timing': f'bundle-plan;dur={plan_ms:.3f}, bundle-read;dur={read_ms:.3f}, bundle-pack;dur={pack_ms:.3f}',
    })


@router.get('/{source_id}/{cycle}/frame/{fhr}')
async def zarr_frame_bundle(source_id: str, cycle: str, fhr: float,
                            variables: str = Query(..., min_length=1, max_length=2048)):
    if not re.fullmatch(r'\d{10}', cycle) or not math.isfinite(fhr) or fhr < 0:
        raise HTTPException(400, 'Invalid cycle or forecast hour')
    names = variables.split(',')
    if (not 1 <= len(names) <= MAX_VARIABLES or len(set(names)) != len(names) or
            any(not re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}', name) or '..' in name for name in names)):
        raise HTTPException(400, 'Expected 1–16 unique flat variable names')
    try:
        source = get_source(source_id)
    except KeyError:
        raise HTTPException(404, 'Unknown forecast source')
    if not getattr(source, 'zarr_transport', False):
        raise HTTPException(403, 'Source does not support Zarr transport')
    if not hasattr(source, 'resolve_forecast'):
        raise HTTPException(501, 'Source does not expose exact field/lead resolution')
    if hasattr(source, 'refresh_inventory'):
        await run_inventory_io(source, source.refresh_inventory)
    mapping = getattr(source, 'variable_map', {})
    reverse = {value: key for key, value in mapping.items()}
    arrays = []
    for name in names:
        canonical = name if name in mapping else reverse.get(name)
        if canonical is None:
            raise HTTPException(404, f'Unknown forecast field {name}')
        disk_name = mapping[canonical]
        if not re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}', disk_name) or '..' in disk_name:
            raise HTTPException(501, 'Bundle delivery requires flat array names')
        path = await source.resolve_forecast(cycle, fhr, canonical)
        if path is None:
            raise HTTPException(404, f'{name} is unavailable for this exact cycle/hour')
        arrays.append((name, disk_name, path))
    # File reads and assembly are bounded and run outside the ASGI event loop.
    return await run_in_threadpool(_build_bundle, source_id, cycle, fhr, arrays)
