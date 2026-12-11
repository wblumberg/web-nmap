import copy
import importlib.util
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import subprocess
import sys
import threading
from types import SimpleNamespace

import pytest
import requests

from tools.load_testing.__main__ import main
from tools.load_testing.client import access_headers, confirmed_target, preflight, response_diagnostics
from tools.load_testing.har import import_har
from tools.load_testing.reporting import DeliverySummary
from tools.load_testing.workload import origin, parse_workload, request_path, validate_response


def configuration(path='/api/v1/zarr/TEST/frame/value/0.0', kind='binary'):
    return {'version': 1, 'concurrency': 2, 'think_seconds': [0.1, 0.1],
        'scenarios': [{'name': 'weather', 'stages': [{'name': 'frame', 'requests': [
            {'name': 'test-chunk', 'path': path, 'kind': kind}]}]}]}


@pytest.mark.parametrize('value', [
    '//other.example/api/v1/zarr/X', 'https://other.example/api/v1/catalog/sources',
    '/api/v1/account/me', '/api/v1/forecasts', '/api/v1/events',
    '/api/v1/zarr/../account/me', '/api/v1/zarr/%2e%2e/account/me',
    '/api/v1/zarr/%252e%252e/account/me', '/api/v1/zarr/%5caccount',
    '/api/v1/zarr/x#fragment', '/api/v1/catalog/sources?refresh=true',
    '/api/v1/zarr/x?token=secret', '/api/v1/zarr/x?CF_Authorization=secret',
    '/api/v1/zarr/x?cachebuster=123', '/api/v1/zarr/x%0aheader',
])
def test_rejects_unsafe_or_nonweather_requests(value):
    with pytest.raises(ValueError):
        request_path(value)


def test_preserves_response_changing_queries_and_fingerprint():
    path = '/api/v1/zarr/X/c/fhr/3/t/0.0?member=2&revision=abc'
    config = configuration(path)
    workload = parse_workload(config)
    assert workload.unique_requests()[0].path == path
    assert parse_workload(copy.deepcopy(config)).fingerprint == workload.fingerprint
    config['scenarios'][0]['stages'][0]['requests'][0]['path'] = path.replace('member=2', 'member=3')
    assert parse_workload(config).fingerprint != workload.fingerprint


@pytest.mark.parametrize('field,value', [
    ('concurrency', 0), ('concurrency', True), ('concurrency', 65),
    ('timeout_seconds', float('nan')), ('think_seconds', [3, 1]),
    ('version', True), ('scenarios', []), ('headers', {'Authorization': 'secret'}),
])
def test_schema_rejects_invalid_settings(field, value):
    data = configuration()
    data[field] = value
    with pytest.raises(ValueError):
        parse_workload(data)


def test_har_removes_credentials_bodies_private_routes_and_foreign_origins():
    def entry(url, method='GET', status=200):
        return {'request': {'url': url, 'method': method,
            'headers': [{'name': 'CF-Access-Client-Secret', 'value': 'header-secret'}],
            'cookies': [{'name': 'CF_Authorization', 'value': 'cookie-secret'}]},
            'response': {'status': status, 'content': {'mimeType': 'application/octet-stream',
                'text': 'body-secret'}, 'headers': [{'name': 'Set-Cookie', 'value': 'response-secret'}]}}
    document = {'log': {'entries': [
        entry('https://weather.example/api/v1/zarr/TEST/c/t/0.0?member=2'),
        entry('https://weather.example/api/v1/account/me'),
        entry('https://weather.example/api/v1/zarr/TEST/c/t/0.0?token=query-secret'),
        entry('https://foreign.example/api/v1/zarr/TEST/c/t/0.0'),
        entry('https://weather.example/api/v1/zarr/TEST/c/t/0.0', method='POST'),
        entry('https://weather.example/api/v1/zarr/TEST/c/t/0.0', status=302),
    ]}}
    data, skipped = import_har(document, 'https://weather.example')
    assert skipped == 5
    output = json.dumps(data)
    assert 'secret' not in output
    assert 'weather.example' not in output
    assert '?member=2' in output
    assert len(parse_workload(data).unique_requests()) == 1


@pytest.mark.parametrize('status,media,body', [
    (302, 'text/html', b''), (403, 'text/html', b'access denied'),
    (200, 'text/html', b'<html>login</html>'),
    (200, 'application/octet-stream', b' <!DOCTYPE html>challenge'),
    (200, 'application/json', b'{"error":"sign in"}'),
    (200, 'application/octet-stream', b''),
])
def test_binary_validation_rejects_login_errors_and_empty_bodies(status, media, body):
    spec = parse_workload(configuration()).unique_requests()[0]
    assert validate_response(spec, status, {'Content-Type': media}, body)


def test_json_shape_and_optional_digest():
    data = configuration('/api/v1/catalog/sources', 'json')
    item = data['scenarios'][0]['stages'][0]['requests'][0]
    item['json_keys'] = ['sources']
    spec = parse_workload(data).unique_requests()[0]
    headers = {'Content-Type': 'application/json; charset=utf-8'}
    assert validate_response(spec, 200, headers, b'{"sources":[]}') is None
    assert validate_response(spec, 200, headers, b'{"error":"secret"}') == 'Required JSON keys are missing'
    item['sha256'] = '0' * 64
    assert 'SHA-256' in validate_response(parse_workload(data).unique_requests()[0], 200, headers, b'{"sources":[]}')


def test_explicit_target_and_service_auth():
    assert confirmed_target('http://localhost:123/', 'http://localhost:123', 'none') == 'http://localhost:123'
    for value in ['https://user:secret@host', 'https://host/path', 'https://host?token=secret']:
        with pytest.raises(ValueError):
            origin(value)
    with pytest.raises(ValueError):
        confirmed_target('https://one.example', 'https://two.example', 'none')
    with pytest.raises(ValueError):
        confirmed_target('http://localhost:123', 'http://localhost:123', 'service-token')
    with pytest.raises(ValueError):
        access_headers('service-token', {'WEBNMAP_LOAD_ACCESS_CLIENT_ID': 'id'})
    assert access_headers('none', {'WEBNMAP_LOAD_ACCESS_CLIENT_SECRET': 'secret'}) == {}
    assert access_headers('service-token', {'WEBNMAP_LOAD_ACCESS_CLIENT_ID': 'id',
        'WEBNMAP_LOAD_ACCESS_CLIENT_SECRET': 'secret'}) == {
            'CF-Access-Client-Id': 'id', 'CF-Access-Client-Secret': 'secret'}


def test_preflight_validates_all_requests_without_following_redirects_or_retrying():
    calls = []
    class Session:
        def get(self, url, **kwargs):
            calls.append((url, kwargs))
            return SimpleNamespace(status_code=302, headers={'Content-Type': 'text/html'}, content=b'login-secret')
    report = preflight(parse_workload(configuration()), 'https://example.com', {}, session=Session())
    assert len(calls) == 1
    assert calls[0][1]['allow_redirects'] is False
    assert report['failures'][0]['error'] == 'Expected HTTP 200; received 302'
    assert 'login-secret' not in json.dumps(report)


def test_denial_diagnostics_do_not_log_auth_redirect_queries_cookies_or_bodies():
    diagnostics = response_diagnostics(302, {'Server': 'cloudflare', 'Content-Type': 'text/html',
        'CF-Ray': '1234567890abcdef-IAD', 'Set-Cookie': 'cookie-secret',
        'Location': 'https://team.cloudflareaccess.com/cdn-cgi/access/login/app?token=redirect-secret'}, b'body-secret')
    assert diagnostics['category'] == 'cloudflare-access-login'
    assert diagnostics['cloudflare_ray'] == '1234567890abcdef-IAD'
    assert 'secret' not in json.dumps(diagnostics)
    unknown = response_diagnostics(403, {'Server': 'cloudflare'}, b'Forbidden')
    assert unknown['category'] == 'cloudflare-fronted-forbidden'
    assert not unknown['challenge_detected']


@pytest.mark.parametrize('headers,body,category', [
    ({'CF-Mitigated': 'challenge'}, b'page', 'cloudflare-challenge'),
    ({}, b'Invalid Host header', 'webpack-host-rejected'),
    ({}, b'<title>Cloudflare Access</title>', 'cloudflare-access-page'),
    ({'Content-Type': 'application/json'}, b'{"detail":"not configured for zarr transport"}', 'origin-zarr-transport-disabled'),
])
def test_response_denial_markers(headers, body, category):
    assert response_diagnostics(403, headers, body)['category'] == category


def test_first_only_preflight_fetches_one_request_and_keeps_diagnostics():
    data = configuration()
    data['scenarios'][0]['stages'][0]['requests'].append(
        {'name': 'other', 'path': '/api/v1/health', 'kind': 'json'})
    calls = []
    class Session:
        def get(self, url, **kwargs):
            calls.append(url)
            return SimpleNamespace(status_code=403, headers={'Server': 'cloudflare'}, content=b'Forbidden')
    report = preflight(parse_workload(data), 'https://example.com', {}, session=Session(), first_only=True)
    assert len(calls) == len(report['failures']) == 1
    assert report['first_only']
    assert report['failures'][0]['diagnostics']['category'] == 'cloudflare-fronted-forbidden'


def test_cache_preflight_requires_successful_weather_hit_and_redacts_network_errors():
    class Session:
        def get(self, *args, **kwargs):
            raise requests.ConnectionError('credential-secret')
    report = preflight(parse_workload(configuration()), 'https://example.com', {},
                       session=Session(), require_hit=True)
    assert len(report['failures']) == 2
    assert 'credential-secret' not in json.dumps(report)
    summary = DeliverySummary()
    summary.record('chunk', 200, {'CF-Cache-Status': 'HIT', 'CF-Ray': '123abc-IAD',
        'Set-Cookie': 'secret', 'Age': '50'}, 123, False)
    group = summary.document()['groups']['chunk']
    assert group['cache_counts'] == {'HIT': 1}
    assert group['cloudflare_locations'] == {'IAD': 1}
    assert group['response_body_bytes'] == 123
    assert group['age_min_seconds'] == group['age_max_seconds'] == 50
    assert group['age_samples'] == 1
    assert 'secret' not in json.dumps(summary.document())


def test_offline_cli_validates_yaml_and_rejects_duplicate_keys(tmp_path, capsys):
    path = tmp_path / 'workload.yaml'
    path.write_text('version: 1\nversion: 1\n')
    with pytest.raises(SystemExit) as exc:
        main(['validate', str(path)])
    assert exc.value.code == 2
    assert main(['validate', 'settings/load_testing/scenarios.yaml']) == 0
    assert 'distinct_requests' in capsys.readouterr().out


@pytest.fixture
def fixture_server():
    """A disposable HTTP server; never import the API or connect to weather stores."""
    class Handler(BaseHTTPRequestHandler):
        paths = []
        active = 0
        maximum = 0
        lock = threading.Lock()

        def do_GET(self):
            import time
            with self.lock:
                type(self).active += 1
                type(self).maximum = max(type(self).maximum, type(self).active)
                self.paths.append(self.path)
            try:
                time.sleep(0.02)
                self.send_response(200)
                self.send_header('Content-Type', 'application/octet-stream')
                self.send_header('CF-Cache-Status', 'HIT')
                self.send_header('CF-Ray', 'fixture-IAD')
                self.send_header('Content-Length', '4')
                self.end_headers()
                self.wfile.write(b'data')
            finally:
                with self.lock:
                    type(self).active -= 1

        def log_message(self, *args):
            pass
    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield f'http://127.0.0.1:{server.server_port}', Handler
    server.shutdown()
    server.server_close()
    thread.join()


def test_preflight_cli_against_disposable_fixture(fixture_server, tmp_path):
    host, handler = fixture_server
    workload = tmp_path / 'workload.json'
    workload.write_text(json.dumps(configuration()))
    output = tmp_path / 'preflight.json'
    assert main(['preflight', str(workload), '--host', host, '--confirm-target', host,
                 '--require-cache-hit', '--output', str(output)]) == 0
    assert len(handler.paths) == 1
    report = json.loads(output.read_text())
    assert report['groups']['test-chunk']['cache_counts'] == {'HIT': 1}


def test_real_locust_bounded_parallel_journey_and_reuse(fixture_server, tmp_path):
    # Importing Locust monkey-patches the pytest process, including the native
    # fixture server thread. Only the subprocess should import it.
    if importlib.util.find_spec('locust') is None:
        pytest.skip('Run integration test in environments/python/load_testing.yaml')
    host, handler = fixture_server
    data = configuration()
    stage = data['scenarios'][0]['stages'][0]
    item = stage['requests'][0]
    item['reuse'] = True
    stage['requests'] = [dict(item, path=f'{item["path"]}?member={i}') for i in range(4)]
    data['scenarios'][0]['stages'].append(copy.deepcopy(stage))
    workload = tmp_path / 'workload.json'
    workload.write_text(json.dumps(data))
    report = tmp_path / 'delivery.json'
    command = [sys.executable, '-m', 'locust', '-f', 'tools/load_testing/locustfile.py',
        '--workload', str(workload), '--host', host, '--confirm-target', host,
        '--delivery-mode', 'origin', '--delivery-report', str(report),
        '--headless', '-u', '1', '-r', '1', '-t', '2s', '--stop-timeout', '5', '--only-summary']
    result = subprocess.run(command, capture_output=True, text=True, timeout=25)
    assert result.returncode == 0, result.stdout + result.stderr
    output = json.loads(report.read_text())
    group = output['groups']['test-chunk']
    assert group['requests'] == len(handler.paths) > 0
    assert group['failures'] == 0
    assert group['cache_counts'] == {'HIT': group['requests']}
    assert 1 < handler.maximum <= 2
    # Each completed journey requests four chunks once; its second stage reuses
    # them. SESSION statistics establish the number of completed journeys.
    import re
    match = re.search(r'SESSION\s+weather\s+(\d+)', result.stdout + result.stderr)
    assert match, result.stdout + result.stderr
    assert group['requests'] == int(match.group(1)) * 4
    assert output['workload_sha256'] == parse_workload(data).fingerprint


def test_synthetic_zarr_fixture_metadata_and_chunk_contract():
    import struct
    from tools.load_testing.fixture_server import ROOT, objects
    routes = objects()
    media, body = routes[ROOT + '.zmetadata']
    assert media == 'application/json'
    metadata = json.loads(body)['metadata']
    array = metadata['temperature/.zarray']
    assert array['shape'] == array['chunks'] == [1, 2, 2]
    assert array['dtype'] == '<f4'
    assert metadata['temperature/.zattrs']['units'] == 'K'
    assert struct.unpack('<4f', routes[ROOT + 'temperature/0.0.0'][1]) == (270, 275, 280, 285)


def test_real_locust_disconnect_is_counted_in_delivery_report(fixture_server, tmp_path):
    if importlib.util.find_spec('locust') is None:
        pytest.skip('Requires the load-testing environment')
    host, handler = fixture_server
    # Exercise a transport failure without probing any operational service.
    original = handler.do_GET
    def disconnect(self):
        self.connection.close()
    handler.do_GET = disconnect
    try:
        workload = tmp_path / 'workload.json'
        workload.write_text(json.dumps(configuration()))
        report = tmp_path / 'delivery.json'
        result = subprocess.run([sys.executable, '-m', 'locust', '-f', 'tools/load_testing/locustfile.py',
            '--workload', str(workload), '--host', host, '--confirm-target', host,
            '--delivery-mode', 'origin', '--delivery-report', str(report),
            '--headless', '-u', '1', '-r', '1', '-t', '1s', '--stop-timeout', '5', '--only-summary'],
            capture_output=True, text=True, timeout=20)
        assert result.returncode == 1, result.stdout + result.stderr
        group = json.loads(report.read_text())['groups']['test-chunk']
        assert group['requests'] == group['failures'] > 0
        assert group['response_body_bytes'] == 0
        assert 'AttributeError' not in result.stderr
    finally:
        handler.do_GET = original
