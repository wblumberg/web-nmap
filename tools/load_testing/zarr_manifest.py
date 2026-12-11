"""Freeze complete Zarr v2 forecast-frame HTTP requests from public metadata."""
from itertools import product
import math
import re

from .workload import parse_workload, request_path


def chunk_paths(metadata, maximum=4096):
    shape, chunks = metadata.get('shape'), metadata.get('chunks')
    if (metadata.get('zarr_format') != 2 or not isinstance(shape, list)
            or not isinstance(chunks, list) or not shape or len(shape) != len(chunks)
            or any(type(x) is not int or x <= 0 for x in shape + chunks)):
        raise ValueError('Expected nonempty Zarr v2 shape and chunk dimensions')
    counts = [math.ceil(size / chunk) for size, chunk in zip(shape, chunks)]
    if math.prod(counts) > maximum:
        raise ValueError('Frame exceeds the chunk-request limit')
    separator = metadata.get('dimension_separator', '.')
    if separator not in ('.', '/'):
        raise ValueError('Unsupported Zarr dimension separator')
    return [separator.join(map(str, indices)) for indices in product(*(range(n) for n in counts))]


def forecast_manifest(source, cycle, fhrs, fields, fetch_json):
    """fetch_json is the sole I/O boundary; chunks are not downloaded here."""
    if not all(isinstance(x, str) and re.fullmatch(r'[A-Za-z0-9_-]+', x) for x in [source, cycle, *fields]):
        raise ValueError('Source, cycle, and fields must be simple path identifiers')
    if not fields or len(fields) > 20 or not fhrs or len(fhrs) > 24:
        raise ValueError('Select 1–20 fields and 1–24 forecast hours')
    if len(set(fields)) != len(fields) or len(set(fhrs)) != len(fhrs):
        raise ValueError('Fields and forecast hours must be distinct')
    stages = []
    for fhr in fhrs:
        if type(fhr) not in (int, float) or not math.isfinite(fhr) or fhr < 0:
            raise ValueError('Forecast hours must be finite and nonnegative')
        root = f'/api/v1/zarr/{source}/{cycle}/fhr/{fhr:g}/'
        metadata_requests = []
        data_requests = []
        for leaf, keys in [('.zgroup', ['zarr_format']), ('.zattrs', [])]:
            path = request_path(root + leaf)
            fetch_json(path)
            metadata_requests.append({'name': f'{source}/store-metadata', 'path': path,
                'kind': 'json', 'json_keys': keys, 'reuse': True})
        for field in fields:
            path = request_path(root + field + '/.zarray')
            metadata = fetch_json(path)
            metadata_requests.append({'name': f'{source}/{field}/metadata', 'path': path,
                'kind': 'json', 'json_keys': ['shape', 'chunks', 'dtype'], 'reuse': True})
            # Array attributes carry scale/offset, units, and missing-value
            # interpretation used by the browser. Include them in each frame.
            attrs = request_path(root + field + '/.zattrs')
            fetch_json(attrs)
            metadata_requests.append({'name': f'{source}/{field}/attributes', 'path': attrs,
                'kind': 'json', 'reuse': True})
            for coordinate in chunk_paths(metadata):
                data_requests.append({'name': f'{source}/{field}/chunks',
                    'path': request_path(root + field + '/' + coordinate), 'kind': 'binary',
                    'content_types': ['application/octet-stream'], 'reuse': True})
        stages.extend([{'name': f'fhr-{fhr:g}-metadata', 'requests': metadata_requests},
                       {'name': f'fhr-{fhr:g}-data', 'requests': data_requests}])
    data = {'version': 1, 'concurrency': 6, 'timeout_seconds': 30,
        'think_seconds': [10, 20], 'scenarios': [{'name': f'{source}-shared-loop', 'stages': stages}]}
    parse_workload(data)
    return data
