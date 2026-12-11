"""Bounded SPC transfers with adaptive pacing, shared cooldowns and retries."""
import json
import logging
import math
import os
from pathlib import Path
import tempfile
import threading
import time

import requests
from requests.adapters import HTTPAdapter
from backend.ingest_pipelines.common import telemetry
from urllib3.exceptions import InvalidHeader
from urllib3.util.retry import Retry

LOG = logging.getLogger(__name__)
TRANSIENT_STATUS = {500, 502, 503, 504}


class RequestGate:
    def __init__(self, interval=0, cooldown_path=None, *, persist=True, clock=None, sleep=None):
        if not math.isfinite(interval) or interval < 0:
            raise ValueError('SPC request interval must be nonnegative and finite')
        self.interval = self.minimum_interval = interval
        self._successes = 0
        self.path = Path(cooldown_path) if cooldown_path else None
        self.persist = persist
        self._clock, self._sleep = clock or time.monotonic, sleep or time.sleep
        self._lock = threading.Lock()
        self._next = self._until = 0
        self.error = None
        if self.path and self.path.exists():
            value = json.loads(self.path.read_text())
            deadline = float(value['not_before'])
            if not math.isfinite(deadline):
                raise ValueError('Invalid saved SPC cooldown deadline')
            remaining = max(deadline - time.time(), 0)
            self._until = self._clock() + remaining
            if remaining:
                LOG.warning('Keeping saved SPC cooldown: no requests for %.0fs (%s)', remaining, value.get('reason', 'provider error'))

    def wait(self):
        while True:
            with self._lock:
                if self.error is not None:
                    raise self.error
                now = self._clock()
                delay = max(self._next, self._until) - now
                if delay <= 0:
                    self._next = now + self.interval
                    return
            # Do not hold the lock while waiting: another worker can extend the cooldown.
            self._sleep(min(delay, 30))

    def cooldown_remaining(self):
        """Let a scheduled invocation exit instead of sleeping through a cooldown."""
        with self._lock:
            return max(0, self._until - self._clock())

    def success(self):
        with self._lock:
            if self._clock() < self._until:
                return  # An older in-flight response cannot undo a new cooldown.
            self._successes += 1
            if self._successes >= 32 and self.interval > self.minimum_interval:
                self.interval = max(self.minimum_interval, self.interval / 2)
                if self.interval < .05:
                    self.interval = self.minimum_interval
                self._successes = 0
                LOG.info('SPC healthy transfers: request spacing reduced to %.3fs', self.interval)

    def pause(self, seconds, reason, *, error=None):
        with self._lock:
            now = self._clock()
            self._until = max(self._until, now + seconds)
            self._successes = 0
            self.interval = max(self.minimum_interval, min(2, max(.25, self.interval * 2)))
            if error is not None:
                self.error = error
            if self.path and self.persist:
                temporary = None
                try:
                    self.path.parent.mkdir(parents=True, exist_ok=True)
                    with tempfile.NamedTemporaryFile('w', dir=self.path.parent, delete=False) as stream:
                        temporary = stream.name
                        json.dump({'not_before': time.time() + self._until - now, 'reason': reason}, stream)
                    os.replace(temporary, self.path)
                except OSError:
                    LOG.warning('Could not save SPC cooldown; this process still observes it', exc_info=True)
                finally:
                    if temporary and Path(temporary).exists():
                        Path(temporary).unlink()


class PoliteHTTP:
    def __init__(self):
        self.gate = RequestGate()
        self.retries = 2
        self._local = threading.local()
        self._missing, self._missing_lock = {}, threading.Lock()

    def configure(self, root, *, interval=0, retries=2, dry_run=False):
        self.gate = RequestGate(interval, Path(root) / '.spc-http-cooldown.json', persist=not dry_run)
        self.retries = retries
        with self._missing_lock:
            self._missing.clear()

    def session(self):
        if not hasattr(self._local, 'session'):
            client = self

            class PacedAdapter(HTTPAdapter):
                def send(self, *args, **kwargs):
                    # Every request, redirect and explicit retry passes the same gate.
                    client.gate.wait()
                    return super().send(*args, **kwargs)

            session = requests.Session()
            session.headers['User-Agent'] = os.environ.get('WEBNMAP_SPC_USER_AGENT', 'WebNMAP-SPC-REFS/0.1')
            # Disable hidden urllib3 retries so none can bypass pacing/cooldowns.
            adapter = PacedAdapter(max_retries=0)
            session.mount('https://', adapter)
            session.mount('http://', adapter)
            self._local.session = session
        return self._local.session

    def get_bytes(self, session_factory, url, **kwargs):
        return self._request(session_factory, 'GET', url, **kwargs)[1]

    def head(self, session_factory, url, **kwargs):
        """Probe metadata through the same pacing, retry and cooldown policy."""
        status, _, headers = self._request(session_factory, 'HEAD', url, **kwargs)
        return status, headers

    def _request(self, session_factory, method, url, **kwargs):
        timeout = kwargs.pop('timeout', (10, 60))
        kwargs.setdefault('allow_redirects', True)
        with self._missing_lock:
            cached = self._missing.get(url)
        if cached and time.monotonic() < cached[0]:
            LOG.debug('Keeping cached SPC 404; not polling again yet: %s', url)
            raise cached[1]
        for attempt in range(self.retries + 1):
            response = None
            try:
                request = session_factory().get if method == 'GET' else session_factory().head
                with telemetry.Transfer() as measured:
                    response = request(url, timeout=timeout, stream=True, **kwargs)
                    # Some static servers do not implement HEAD. The scheduler can
                    # fall back to one small metadata GET without stopping transfers.
                    if method == 'HEAD' and response.status_code in (405, 501):
                        return response.status_code, b'', dict(response.headers)
                    response.raise_for_status()
                    payload = response.content if method == 'GET' else b''
                    if method == 'GET':
                        measured.add(len(payload))
                if method == 'GET' and not payload:
                    raise requests.exceptions.ChunkedEncodingError('Empty SPC response body', response=response)
                self.gate.success()
                return getattr(response, 'status_code', 200), payload, dict(getattr(response, 'headers', {}))
            except requests.RequestException as exc:
                if self.gate.error is not None:
                    raise
                status = exc.response.status_code if exc.response is not None else None
                if status is not None and status < 400:
                    status = None  # e.g. an empty/truncated body accompanying HTTP 200
                retry_after = 0
                if exc.response is not None:
                    try:
                        retry_after = Retry().get_retry_after(exc.response) or 0
                    except InvalidHeader:
                        LOG.warning('Invalid SPC Retry-After header; using conservative backoff')
                if status == 404:
                    with self._missing_lock:
                        self._missing[url] = (time.monotonic() + max(300, retry_after), exc)
                    raise
                if status in (403, 429):
                    cooldown = max(3600 if status == 403 else 900, retry_after)
                    self.gate.pause(cooldown, f'HTTP {status}', error=exc)
                    LOG.error('SPC HTTP %s: stopping all new requests; cooldown %.0fs. Do not repeatedly restart the job.', status, cooldown)
                    raise
                transient = status in TRANSIENT_STATUS or isinstance(exc, (
                    requests.ConnectionError, requests.Timeout, requests.exceptions.ChunkedEncodingError))
                if not transient:
                    self.gate.pause(max(60, retry_after), f'Non-retryable HTTP {status}', error=exc)
                    LOG.error('Non-retryable SPC request failure: stopping queued requests: %s', exc)
                    raise
                if attempt == self.retries:
                    cooldown = max(900, retry_after)
                    self.gate.pause(cooldown, f'HTTP {status or type(exc).__name__}', error=exc)
                    LOG.error('SPC retries exhausted: stopping all new requests; cooldown %.0fs. Published data are retained.', cooldown)
                    raise
                delay = max(60 * 2 ** attempt, retry_after)
                self.gate.pause(delay, f'HTTP {status or type(exc).__name__}')
                LOG.warning('SPC %s %s: %s; pause all requests for at least %.0fs, then retry %d/%d',
                            method, url, f'HTTP {status}' if status else type(exc).__name__, delay, attempt + 1, self.retries)
            finally:
                if response is not None and hasattr(response, 'close'):
                    response.close()
        raise AssertionError('unreachable')


CLIENT = PoliteHTTP()
