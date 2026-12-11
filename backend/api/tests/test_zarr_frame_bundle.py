"""Compressed frame delivery: exact leads, bytes, metadata and route precedence."""
import base64
import json
from pathlib import Path
import struct
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from backend.api.routers import zarr_frame_bundle as bundles, zarr_proxy
from backend.api.sources import registry
from backend.api.sources.dynamical_forecasts import make_dynamical_sources
from backend.api.tests.test_forecast_model_sources import store

FIXTURES = Path(__file__).resolve().parents[3] / 'frontend/src/__tests__/fixtures'
PACKED = json.loads((FIXTURES / 'model-packed-v1.json').read_text())
CYCLE = '2026111300'
SOURCE = 'DYNAMICAL_RRFS'
FIELDS = [field['name'] for field in PACKED['fields']]


def make_store(root, source='DYNAMICAL_RRFS84', fields=None, hours=None):
    selected = [f for f in PACKED['fields'] if fields is None or f['name'] in fields]
    hours = [0, 1, 84] if hours is None else hours
    path = store(root, source, CYCLE, hours, {f['name']: 0 for f in selected})
    for f in selected:
        array = path / f['name']
        meta = {**f['metadata'], 'shape': [len(hours), 2, 2], 'chunks': [1, 2, 2]}
        attrs = {**f['attrs'], '_ARRAY_DIMENSIONS': ['time', 'lat', 'lon']}
        (array / '.zarray').write_text(json.dumps(meta))
        (array / '.zattrs').write_text(json.dumps(attrs))
        for index in range(len(hours)):
            (array / f'{index}.0.0').write_bytes(base64.b64decode(f['chunkBase64']))
    # Array metadata changed above; inventory and time coordinates stay intact.
    (path / '.zmetadata').unlink(missing_ok=True)
    return path


@pytest.fixture
def delivery(tmp_path):
    path = make_store(tmp_path)
    app = FastAPI()
    app.include_router(bundles.router, prefix='/api/v1/zarr')
    app.include_router(zarr_proxy.router, prefix='/api/v1/zarr')
    with patch.dict(registry.SOURCES, make_dynamical_sources(tmp_path), clear=True), TestClient(app) as client:
        yield path, client


def get(client, hour=1, names=None, source=SOURCE, cycle=CYCLE):
    return client.get(f'/api/v1/zarr/{source}/{cycle}/frame/{hour}',
                      params={'variables': ','.join(FIELDS if names is None else names)})


def unpack(response):
    assert response.status_code == 200, response.text
    assert response.content[:4] == b'WNFB'
    length, = struct.unpack('<I', response.content[4:8])
    return json.loads(response.content[8:8+length]), response.content[8+length:]


@pytest.mark.parametrize('hour,index', [(0, 0), (1, 1), (84, 2)])
def test_unchanged_packed_bytes_metadata_and_forecast_identity(delivery, hour, index):
    path, client = delivery
    response = get(client, hour)
    header, payload = unpack(response)
    assert header['sourceId'] == SOURCE and header['cycle'] == CYCLE and header['fhr'] == hour
    assert header['version'] == 1 and header['payloadBytes'] == len(payload)
    assert response.headers['content-encoding'] == 'identity'
    assert 'bundle-read;dur=' in response.headers['server-timing']
    assert response.headers['x-webnmap-bundle-fields'] == '5'
    assert len(response.content) == len(payload) + 8 + len(json.dumps(header, separators=(',', ':')).encode())
    offset = 0
    for field in header['fields']:
        name = field['name']
        assert field['offset'] == offset and field['chunkKey'] == '0.0'
        actual = payload[offset:offset+field['length']]
        assert actual == (path / name / f'{index}.0.0').read_bytes()
        legacy = f'/api/v1/zarr/{SOURCE}/{CYCLE}/fhr/{hour}/{name}/'
        assert actual == client.get(legacy + '0.0').content
        assert field['metadata'] == client.get(legacy + '.zarray').json()
        assert field['attrs'] == client.get(legacy + '.zattrs').json()
        offset += field['length']
    assert offset == len(payload)


def test_browser_fixture_is_the_real_backend_envelope(delivery):
    _, client = delivery
    fixture = json.loads((FIXTURES / 'rrfs-frame-bundle-v1.json').read_text())
    assert get(client).content == base64.b64decode(fixture['bundleBase64'])


def test_real_application_route_priority_compression_and_timing(delivery):
    # TestClient without lifespan avoids starting database polling/watchers.
    from backend.api.main import app
    client = TestClient(app)
    header, _ = unpack(response := get(client))
    assert response.headers['timing-allow-origin'] == '*'
    assert header['sourceId'] == SOURCE
    assert response.headers['content-encoding'] == 'identity'
    assert response.headers['x-webnmap-request-id']
    timing = response.headers['server-timing']
    assert all(name + ';dur=' in timing for name in ['bundle-plan', 'bundle-read', 'bundle-pack', 'app'])


@pytest.mark.parametrize('origin', ['http://localhost:5173', 'http://127.0.0.1:5173'])
def test_direct_browser_delivery_allows_local_frontend_and_exposes_diagnostics(delivery, origin):
    from backend.api.main import app
    client = TestClient(app, headers={'Origin': origin})
    response = get(client)
    unpack(response)
    assert response.headers['access-control-allow-origin'] == origin
    exposed = {h.strip().lower() for h in response.headers['access-control-expose-headers'].split(',')}
    assert {'server-timing', 'x-webnmap-request-id', 'content-encoding',
            'x-webnmap-bundle-version', 'x-webnmap-bundle-fields'} <= exposed
    assert response.headers['x-webnmap-request-id']
    assert 'bundle-read;dur=' in response.headers['server-timing']
    assert response.headers['content-encoding'] == 'identity'
    url = f'/api/v1/zarr/{SOURCE}/{CYCLE}/frame/1'
    preflight = client.options(url, headers={'Access-Control-Request-Method': 'GET'})
    assert preflight.status_code == 200
    assert preflight.headers['access-control-allow-origin'] == origin


@pytest.mark.parametrize('hour,cycle,names,status', [
    (.5, CYCLE, None, 404), (1, '2026111301', None, 404),
    (1, CYCLE, ['absent'], 404), (-1, CYCLE, None, 400),
    (1, 'invalid', None, 400), (1, CYCLE, ['../time'], 400),
    (1, CYCLE, [FIELDS[0], FIELDS[0]], 400),
    (1, CYCLE, ['x' + str(i) for i in range(17)], 400),
])
def test_invalid_or_inexact_requests_never_substitute_data(delivery, hour, cycle, names, status):
    _, client = delivery
    assert get(client, hour, names, cycle=cycle).status_code == status


def test_alias_keeps_requested_source_identity(delivery):
    _, client = delivery
    header, _ = unpack(get(client, source='DYNAMICAL_RRFS84'))
    assert header['sourceId'] == 'DYNAMICAL_RRFS84'


@pytest.mark.parametrize('layout', ['time-chunk', 'spatial-tile', 'missing', 'v3'])
def test_unsupported_layouts_allow_explicit_individual_chunk_fallback(delivery, layout):
    path, client = delivery
    meta_path = path / FIELDS[0] / '.zarray'
    meta = json.loads(meta_path.read_text())
    if layout == 'time-chunk':
        meta['chunks'][0] = 3
    elif layout == 'spatial-tile':
        meta['chunks'][1] = 1
    elif layout == 'missing':
        (path / FIELDS[0] / '1.0.0').unlink()
    else:
        (path / 'zarr.json').write_text('{}')
    meta_path.write_text(json.dumps(meta))
    assert get(client).status_code == 501


@pytest.mark.parametrize('target', ['.zarray', '.zattrs', '1.0.0'])
def test_symlinks_cannot_escape_a_store(delivery, tmp_path, target):
    path, client = delivery
    original = path / FIELDS[0] / target
    outside = tmp_path / 'outside'
    outside.write_bytes(original.read_bytes())
    original.unlink()
    original.symlink_to(outside)
    assert get(client).status_code == 400


def test_size_limit_checked_before_reading_payload(delivery, monkeypatch):
    _, client = delivery
    monkeypatch.setattr(bundles, 'MAX_BUNDLE_BYTES', 9)
    assert get(client).status_code == 413


def test_fields_can_resolve_to_different_same_cycle_feeds(tmp_path):
    long = make_store(tmp_path, 'DYNAMICAL_HRRR48', FIELDS[:2])
    short = make_store(tmp_path, 'DYNAMICAL_HRRR18', FIELDS[2:])
    app = FastAPI()
    app.include_router(bundles.router, prefix='/api/v1/zarr')
    with patch.dict(registry.SOURCES, make_dynamical_sources(tmp_path), clear=True), TestClient(app) as client:
        header, payload = unpack(get(client, source='DYNAMICAL_HRRR'))
        for f in header['fields']:
            root = long if f['name'] in FIELDS[:2] else short
            assert payload[f['offset']:f['offset']+f['length']] == (root / f['name'] / '1.0.0').read_bytes()
