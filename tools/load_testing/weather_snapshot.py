"""Copy frozen forecast HTTP bytes into private time=1 Zarr v2 fixtures."""
import hashlib
from datetime import datetime
import json
from pathlib import Path
import re
import struct
from urllib.parse import urlsplit

from .workload import load_workload, validate_response


FORECAST_PATH = re.compile(r'^/api/v1/zarr/([A-Za-z0-9_-]+)/(\d{10})/fhr/([0-9]+(?:\.[0-9]+)?)/(.+)$')


def location(path):
    parsed = urlsplit(path)
    match = FORECAST_PATH.fullmatch(parsed.path)
    if not match or parsed.scheme or parsed.netloc or parsed.query or parsed.fragment:
        raise ValueError('Snapshots require fixed forecast Zarr URLs without query parameters')
    source, cycle, hour, leaf = match.groups()
    datetime.strptime(cycle, '%Y%m%d%H')
    if any(part in ('', '.', '..') for part in leaf.split('/')) or '\\' in leaf or '%' in leaf:
        raise ValueError('Invalid snapshot chunk path')
    return source, cycle, float(hour), leaf


def native_frame(captured):
    """Add a singleton time axis while preserving compressed field bytes.

    captured maps virtual 2-D keys to HTTP bodies. Chunk element order and
    compressed payloads remain unchanged when the new time dimension is one.
    """
    result = dict(captured)
    for key, body in captured.items():
        if not key.endswith('/.zarray'):
            continue
        field = key[:-len('/.zarray')]
        metadata = json.loads(body)
        if (metadata.get('zarr_format') != 2 or len(metadata.get('shape', [])) != 2
                or len(metadata.get('chunks', [])) != 2 or metadata.get('dimension_separator', '.') != '.'):
            raise ValueError('Snapshot expects virtual 2-D Zarr v2 arrays with dot-separated chunk keys')
        result[key] = json.dumps({**metadata, 'shape': [1, *metadata['shape']],
                                 'chunks': [1, *metadata['chunks']]}).encode()
        attrs_key = field + '/.zattrs'
        attrs = json.loads(captured[attrs_key])
        dims = attrs.get('_ARRAY_DIMENSIONS', ['y', 'x'])
        if not isinstance(dims, list) or len(dims) != 2 or 'time' in dims:
            raise ValueError('Snapshot array dimensions must describe two spatial axes')
        result[attrs_key] = json.dumps({**attrs, '_ARRAY_DIMENSIONS': ['time', *dims]}).encode()
        for chunk, payload in captured.items():
            if chunk.startswith(field + '/') and not chunk.rsplit('/', 1)[-1].startswith('.'):
                coordinate = chunk[len(field) + 1:]
                if not re.fullmatch(r'\d+\.\d+', coordinate):
                    raise ValueError('Snapshot only supports two spatial chunk coordinates')
                result.pop(chunk)
                result[field + '/0.' + coordinate] = payload
    return result


def capture_snapshot(workload_path, host, directory, session=None):
    import requests
    workload = load_workload(workload_path)
    # Validate the complete request set before making any network requests.
    requests_to_copy = [(spec, location(spec.path)) for spec in workload.unique_requests()]
    owned = session is None
    session = requests.Session() if owned else session
    captured, records = {}, []
    try:
        for spec, (source, cycle, hour, leaf) in requests_to_copy:
            response = session.get(host + spec.path, timeout=workload.timeout_seconds, allow_redirects=False)
            error = validate_response(spec, response.status_code, response.headers, response.content)
            if error:
                raise ValueError(f'Weather snapshot fetch failed: {error}')
            captured.setdefault((source, cycle, hour), {})[leaf] = response.content
            records.append({'path': spec.path, 'sha256': hashlib.sha256(response.content).hexdigest(),
                            'bytes': len(response.content), 'kind': spec.kind})
    finally:
        if owned:
            session.close()
    root = Path(directory)
    root.mkdir(parents=True)
    frames = []
    for (source, cycle, hour), files in captured.items():
        frame = root / source / cycle / f'f{hour:g}.zarr'
        frame.mkdir(parents=True)
        native = native_frame(files)
        native['time/.zarray'] = json.dumps({'zarr_format': 2, 'shape': [1], 'chunks': [1],
            'dtype': '<f8', 'compressor': None, 'fill_value': None, 'order': 'C', 'filters': None}).encode()
        native['time/.zattrs'] = json.dumps({'_ARRAY_DIMENSIONS': ['time'],
            'units': f'hours since {datetime.strptime(cycle, "%Y%m%d%H").isoformat()}Z'}).encode()
        native['time/0'] = struct.pack('<d', hour)
        for leaf, body in native.items():
            target = frame / leaf
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(body)
        frames.append({'source_id': source, 'cycle': cycle, 'fhr': hour, 'path': str(frame.resolve())})
    descriptor = {'version': 1, 'source_origin': host, 'workload_sha256': workload.fingerprint,
                  'frames': frames, 'objects': records}
    (root / 'snapshot.json').write_text(json.dumps(descriptor, indent=2) + '\n')
    return descriptor


def install_snapshot(app, directory):
    """Register private fixtures only in the disposable API subprocess."""
    from backend.api.routers import zarr_proxy
    from backend.api.sources.registry import SOURCES
    descriptor = json.loads((Path(directory) / 'snapshot.json').read_text())
    root = Path(directory).resolve()
    class SnapshotSource:
        zarr_transport = True
        def __init__(self):
            self.frames = {}
        async def resolve_forecast(self, cycle, fhr, variable=None):
            return self.frames.get((cycle, fhr))
    sources = {}
    for frame in descriptor['frames']:
        path = Path(frame['path']).resolve()
        path.relative_to(root)
        sources.setdefault(frame['source_id'], SnapshotSource()).frames[(frame['cycle'], frame['fhr'])] = path
    SOURCES.clear()
    SOURCES.update(sources)
    app.include_router(zarr_proxy.router, prefix='/api/v1/zarr')


def verify_snapshot(host, descriptor, expected_pid):
    """Verify all selected bytes/metadata through the actual forecast Zarr route."""
    import requests
    with requests.Session() as session:
        for item in descriptor['objects']:
            response = session.get(host + item['path'], timeout=30, allow_redirects=False)
            if response.status_code != 200 or response.headers.get('X-WebNMAP-Benchmark-PID') != str(expected_pid):
                raise ValueError('Snapshot verification did not reach the selected isolated API process')
            if hashlib.sha256(response.content).hexdigest() != item['sha256']:
                raise ValueError('Snapshot delivery differs from the captured response bytes')
