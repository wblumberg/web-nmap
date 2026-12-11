"""Every HTTP attempt, including retries and redirects, must respect SPC pacing."""
from concurrent.futures import ThreadPoolExecutor
import io
import json
import logging
import threading
import time

import pytest
import requests
from requests.adapters import HTTPAdapter

from backend.ingest_pipelines.forecasts.spc_http import PoliteHTTP, RequestGate


class Clock:
    def __init__(self):
        self.now = 0
    def sleep(self, seconds):
        self.now += seconds
    def __call__(self):
        return self.now


def client_and_server(monkeypatch, statuses, headers=None):
    client, clock, calls = PoliteHTTP(), Clock(), []
    client.gate = RequestGate(interval=2, clock=clock, sleep=clock.sleep)

    def send(adapter, request, **kwargs):
        calls.append((clock(), request.url))
        status = statuses[len(calls) - 1]
        if isinstance(status, Exception):
            raise status
        response = requests.Response()
        response.status_code = status
        response.url, response.request = request.url, request
        response.raw = io.BytesIO(b'chunk' if response.status_code == 200 else b'')
        response.headers.update((headers or {}).get(len(calls), {}))
        return response

    monkeypatch.setattr(HTTPAdapter, 'send', send)
    return client, clock, calls


def test_successful_requests_and_redirects_use_shared_pacing(monkeypatch):
    client, clock, calls = client_and_server(monkeypatch, [302, 200, 200], {1: {'Location': '/chunk'}})
    assert client.get_bytes(client.session, 'https://example.test/start') == b'chunk'
    assert client.get_bytes(client.session, 'https://example.test/other') == b'chunk'
    assert [stamp for stamp, _ in calls] == [0, 2, 4]
    assert calls[1][1] == 'https://example.test/chunk'
    assert client.session().headers['User-Agent'].startswith('WebNMAP-SPC-REFS/')


@pytest.mark.parametrize('status', [200, 304, 405, 501])
def test_head_never_reads_a_body_and_allows_get_fallback(monkeypatch, status):
    client, clock, calls = client_and_server(monkeypatch, [status], {1: {'ETag': '"v1"'}})
    send = HTTPAdapter.send
    attempts = []

    def capture(adapter, request, **kwargs):
        attempts.append((request.method, kwargs['timeout']))
        return send(adapter, request, **kwargs)

    monkeypatch.setattr(HTTPAdapter, 'send', capture)
    actual, headers = client.head(client.session, 'https://example.test/.zmetadata')
    assert actual == status
    assert headers['ETag'] == '"v1"'
    assert attempts == [('HEAD', (10, 60))]
    assert len(calls) == 1
    assert client.gate.error is None


def test_scheduled_caller_can_skip_a_persisted_cooldown():
    clock = Clock()
    gate = RequestGate(clock=clock, sleep=clock.sleep)
    gate.pause(900, 'HTTP 429')
    assert gate.cooldown_remaining() == 900
    clock.sleep(60)
    assert gate.cooldown_remaining() == 840


def test_gateway_retries_wait_minutes_and_log_each_retry(monkeypatch, caplog):
    client, clock, calls = client_and_server(monkeypatch, [502, 502, 200])
    with caplog.at_level(logging.WARNING):
        assert client.get_bytes(client.session, 'https://example.test/field/0') == b'chunk'
    assert [stamp for stamp, _ in calls] == [0, 60, 180]
    assert 'retry 1/2' in caplog.text and 'retry 2/2' in caplog.text


def test_server_retry_after_extends_minimum_backoff(monkeypatch):
    client, clock, calls = client_and_server(monkeypatch, [503, 200], {1: {'Retry-After': '300'}})
    assert client.get_bytes(client.session, 'https://example.test/chunk') == b'chunk'
    assert [stamp for stamp, _ in calls] == [0, 300]


@pytest.mark.parametrize('error', [requests.Timeout('timeout'), requests.ConnectionError('connection lost'),
                                  requests.exceptions.ChunkedEncodingError('truncated body')])
def test_transport_failures_use_the_same_minute_cooldown(monkeypatch, error):
    client, clock, calls = client_and_server(monkeypatch, [error, 200])
    assert client.get_bytes(client.session, 'https://example.test/chunk') == b'chunk'
    assert [stamp for stamp, _ in calls] == [0, 60]


@pytest.mark.parametrize('status', [400, 403, 429])
def test_access_denial_or_rate_limit_stops_all_requests_without_retry(monkeypatch, status):
    client, clock, calls = client_and_server(monkeypatch, [status])
    with pytest.raises(requests.HTTPError):
        client.get_bytes(client.session, 'https://example.test/chunk')
    with pytest.raises(requests.HTTPError):
        client.get_bytes(client.session, 'https://example.test/different-chunk')
    assert len(calls) == 1
    assert client.gate.error.response.status_code == status


def test_exhausted_gateway_errors_stop_other_chunks_and_keep_error_status(monkeypatch):
    client, clock, calls = client_and_server(monkeypatch, [502, 502, 502])
    with pytest.raises(requests.HTTPError) as caught:
        client.get_bytes(client.session, 'https://example.test/chunk')
    assert caught.value.response.status_code == 502
    with pytest.raises(requests.HTTPError):
        client.get_bytes(client.session, 'https://example.test/next-chunk')
    assert len(calls) == 3


def test_missing_chunks_are_not_retried_or_repolled_in_same_run(monkeypatch):
    client, clock, calls = client_and_server(monkeypatch, [404, 200])
    for _ in range(2):
        with pytest.raises(requests.HTTPError):
            client.get_bytes(client.session, 'https://example.test/missing')
    assert len(calls) == 1
    assert client.get_bytes(client.session, 'https://example.test/present') == b'chunk'
    assert len(calls) == 2


def test_cooldown_survives_a_new_process_client_and_dry_run_does_not_write(tmp_path):
    path = tmp_path / 'state.json'
    first = RequestGate(cooldown_path=path)
    first.pause(900, 'HTTP 429')
    saved = path.read_bytes()
    clock = Clock()
    second = RequestGate(cooldown_path=path, clock=clock, sleep=clock.sleep, persist=False)
    second.pause(1800, 'HTTP 503')
    assert path.read_bytes() == saved
    second.wait()
    assert clock() >= 1800
    assert json.loads(saved)['reason'] == 'HTTP 429'


def test_gate_limits_starts_across_worker_threads():
    gate = RequestGate(interval=.03)
    starts, lock = [], threading.Lock()

    def request():
        gate.wait()
        with lock:
            starts.append(time.monotonic())

    with ThreadPoolExecutor(max_workers=4) as executor:
        list(executor.map(lambda _: request(), range(4)))
    assert len(starts) == 4
    assert min(b - a for a, b in zip(sorted(starts), sorted(starts)[1:])) >= .025


def test_healthy_default_has_no_artificial_delay(monkeypatch):
    client, clock, calls = client_and_server(monkeypatch, [200] * 4)
    client.gate = RequestGate(clock=clock, sleep=clock.sleep)
    for _ in range(4):
        assert client.get_bytes(client.session, 'https://example.test/chunk') == b'chunk'
    assert [stamp for stamp, _ in calls] == [0] * 4


def test_adaptive_spacing_recovers_after_healthy_responses_without_losing_floor():
    clock = Clock()
    gate = RequestGate(clock=clock, sleep=clock.sleep)
    gate.pause(60, 'HTTP 502')
    assert gate.interval == .25
    for _ in range(64):
        gate.success()
    assert gate.interval == .25  # in-flight responses during cooldown cannot recover
    gate.wait()
    for _ in range(32):
        gate.success()
    assert gate.interval == .125
    gate.pause(60, 'HTTP 502')
    assert gate.interval == .25
    floor = RequestGate(interval=2, clock=clock, sleep=clock.sleep)
    floor.pause(60, 'HTTP 502')
    floor.wait()
    for _ in range(64):
        floor.success()
    assert floor.interval == 2


def test_empty_success_response_is_retried_instead_of_cached(monkeypatch):
    client, clock, calls = client_and_server(monkeypatch, [200, 200])
    original = HTTPAdapter.send

    def send(adapter, request, **kwargs):
        response = original(adapter, request, **kwargs)
        if len(calls) == 1:
            response.raw = io.BytesIO(b'')
        return response

    monkeypatch.setattr(HTTPAdapter, 'send', send)
    assert client.get_bytes(client.session, 'https://example.test/chunk') == b'chunk'
    assert [stamp for stamp, _ in calls] == [0, 60]
