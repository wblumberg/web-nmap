"""Validated, host-independent weather request journeys. No network I/O."""
from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json
import math
import re
from urllib.parse import parse_qsl, unquote, urlsplit

from backend.configuration_io import load_document


ALLOWED_PREFIXES = (
    '/api/v1/catalog/', '/api/v1/zarr/', '/api/v1/gridded/',
    '/api/v1/db-points/', '/api/v1/db-profiles/', '/api/v1/geometries/',
    '/api/v1/timematch/',
)
# Unknown query keys are rejected rather than silently removed, which could
# change the requested field/time. Headers and cookies never enter manifests.
QUERY_KEYS = frozenset('after before start end center window_minutes before_minutes '
    'after_minutes bbox fields variables arrays member members cycle fhr fhrs '
    'limit offset cursor paginate encoding format time key level levels '
    'bin_minutes most_recent most_recent_only return_age region revision v'.split())
NAME = re.compile(r'^[A-Za-z0-9_./:{} -]{1,120}$')


def origin(value: str) -> str:
    """Require a bare HTTP(S) origin, with no credentials or URL components."""
    parsed = urlsplit(value)
    if (parsed.scheme not in ('http', 'https') or not parsed.hostname
            or parsed.username is not None or parsed.password is not None
            or parsed.path not in ('', '/') or parsed.query or parsed.fragment
            or any(c.isspace() for c in value)):
        raise ValueError('Target must be an HTTP(S) origin without credentials, path, or query')
    parsed.port  # Validate the port before any requests.
    return f'{parsed.scheme}://{parsed.netloc}'.rstrip('/')


def request_path(value: str) -> str:
    if not isinstance(value, str):
        raise ValueError('Request path must be a string')
    parsed = urlsplit(value)
    decoded = unquote(parsed.path)
    if (not value.startswith('/') or value.startswith('//') or parsed.scheme
            or parsed.netloc or parsed.fragment or '\\' in decoded or '%' in decoded
            or any(ord(c) < 32 or ord(c) == 127 for c in unquote(value))
            or any(segment in ('.', '..') for segment in decoded.split('/'))):
        raise ValueError('Requests must use relative paths without traversal or fragments')
    if decoded != '/api/v1/health' and not any(decoded.startswith(p) for p in ALLOWED_PREFIXES):
        raise ValueError('Only read-only weather and catalog paths are supported')
    if any(key not in QUERY_KEYS for key, _ in parse_qsl(parsed.query, keep_blank_values=True)):
        raise ValueError('Unsupported query key; do not include credentials or cache-busting parameters')
    return value


def _keys(data, allowed, required=()):
    if not isinstance(data, dict) or set(data) - set(allowed) or set(required) - set(data):
        raise ValueError(f'Expected mapping with required keys {sorted(required)} and allowed keys {sorted(allowed)}')


def _number(value, low, high):
    if type(value) not in (int, float) or not math.isfinite(value) or not low <= value <= high:
        raise ValueError(f'Expected a finite number between {low} and {high}')
    return value


def _name(value):
    if not isinstance(value, str) or not NAME.fullmatch(value):
        raise ValueError('Names must be 1–120 characters of letters, numbers, spaces, or _./:{}-')
    return value


@dataclass(frozen=True)
class Request:
    name: str
    path: str
    kind: str
    json_keys: tuple[str, ...]
    content_types: tuple[str, ...]
    min_bytes: int
    sha256: str | None
    reuse: bool


@dataclass(frozen=True)
class Stage:
    name: str
    requests: tuple[Request, ...]
    pause_seconds: float


@dataclass(frozen=True)
class Scenario:
    name: str
    weight: int
    stages: tuple[Stage, ...]


@dataclass(frozen=True)
class Workload:
    concurrency: int
    timeout_seconds: float
    think_seconds: tuple[float, float]
    scenarios: tuple[Scenario, ...]
    fingerprint: str

    def unique_requests(self):
        # Keep distinct validators for the same URL: both must pass preflight.
        return tuple(dict.fromkeys(r for s in self.scenarios for stage in s.stages for r in stage.requests))


def parse_workload(data) -> Workload:
    _keys(data, ('version', 'concurrency', 'timeout_seconds', 'think_seconds', 'scenarios'), ('version', 'scenarios'))
    if type(data['version']) is not int or data['version'] != 1:
        raise ValueError('Expected workload version 1')
    concurrency = data.get('concurrency', 6)
    if type(concurrency) is not int:
        raise ValueError('Concurrency must be an integer')
    _number(concurrency, 1, 64)
    timeout = _number(data.get('timeout_seconds', 30), 0.1, 300)
    think = data.get('think_seconds', [1, 3])
    if not isinstance(think, list) or len(think) != 2:
        raise ValueError('think_seconds must contain minimum and maximum seconds')
    think = tuple(_number(x, 0, 3600) for x in think)
    if think[0] > think[1]:
        raise ValueError('think_seconds minimum exceeds maximum')
    scenarios = []
    if not isinstance(data['scenarios'], list) or not data['scenarios']:
        raise ValueError('At least one scenario is required')
    for scenario in data['scenarios']:
        _keys(scenario, ('name', 'weight', 'stages'), ('name', 'stages'))
        weight = scenario.get('weight', 1)
        if type(weight) is not int:
            raise ValueError('Scenario weight must be an integer')
        _number(weight, 1, 10000)
        if not isinstance(scenario['stages'], list) or not scenario['stages']:
            raise ValueError('Each scenario needs stages')
        stages = []
        for stage in scenario['stages']:
            _keys(stage, ('name', 'requests', 'pause_seconds'), ('name', 'requests'))
            if not isinstance(stage['requests'], list) or not stage['requests']:
                raise ValueError('Each stage needs requests')
            requests = []
            for item in stage['requests']:
                _keys(item, ('name', 'path', 'kind', 'json_keys', 'content_types', 'min_bytes', 'sha256', 'reuse'),
                      ('name', 'path', 'kind'))
                if item['kind'] not in ('json', 'binary'):
                    raise ValueError('Request kind must be json or binary')
                json_keys = item.get('json_keys', [])
                types = item.get('content_types', [])
                for values in (json_keys, types):
                    if not isinstance(values, list) or not all(isinstance(x, str) and x for x in values):
                        raise ValueError('json_keys and content_types must be lists of nonempty strings')
                if item['kind'] != 'json' and json_keys:
                    raise ValueError('json_keys only applies to JSON')
                size = item.get('min_bytes', 1)
                if type(size) is not int or size < 0:
                    raise ValueError('min_bytes must be a nonnegative integer')
                digest = item.get('sha256')
                if digest is not None and (not isinstance(digest, str) or not re.fullmatch('[0-9a-f]{64}', digest)):
                    raise ValueError('sha256 must contain 64 lowercase hexadecimal characters')
                reuse = item.get('reuse', False)
                if type(reuse) is not bool:
                    raise ValueError('reuse must be true or false')
                requests.append(Request(_name(item['name']), request_path(item['path']), item['kind'],
                    tuple(json_keys), tuple(x.lower() for x in types), size, digest, reuse))
            stages.append(Stage(_name(stage['name']), tuple(requests),
                _number(stage.get('pause_seconds', 0), 0, 3600)))
        scenarios.append(Scenario(_name(scenario['name']), weight, tuple(stages)))
    if len({s.name for s in scenarios}) != len(scenarios):
        raise ValueError('Scenario names must be unique')
    fingerprint = hashlib.sha256(json.dumps(data, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    return Workload(concurrency, timeout, think, tuple(scenarios), fingerprint)


def load_workload(path) -> Workload:
    return parse_workload(load_document(path))


def validate_response(spec: Request, status: int, headers, body: bytes) -> str | None:
    """Return a bounded error message; never include response bodies or secrets."""
    if status != 200:
        return f'Expected HTTP 200; received {status}'
    media = headers.get('Content-Type', '').split(';')[0].strip().lower()
    prefix = body[:256].lstrip().lower()
    if media in ('text/html', 'application/xhtml+xml') or prefix.startswith((b'<!doctype html', b'<html')):
        return 'Received HTML instead of weather data (Access login or challenge possible)'
    if len(body) < spec.min_bytes:
        return 'Response is shorter than min_bytes'
    if spec.content_types and media not in spec.content_types:
        return 'Unexpected content type'
    if spec.kind == 'json':
        if media != 'application/json' and not media.endswith('+json'):
            return 'Expected a JSON content type'
        try:
            data = json.loads(body)
        except (ValueError, UnicodeError):
            return 'Response is not valid JSON'
        if spec.json_keys and (not isinstance(data, dict) or not set(spec.json_keys) <= set(data)):
            return 'Required JSON keys are missing'
    elif media.startswith('text/') or media == 'application/json' or media.endswith('+json'):
        return 'Expected binary weather data'
    if spec.sha256 and hashlib.sha256(body).hexdigest() != spec.sha256:
        return 'Response SHA-256 differs from the frozen fixture'
    return None
