"""Single-pass preflight; no API imports, .env loading, or cache manipulation."""
import os
import re
from urllib.parse import urlsplit

from .reporting import DeliverySummary
from .workload import origin, validate_response


def access_headers(mode, environ=None):
    if mode == 'none':
        return {}
    if mode != 'service-token':
        raise ValueError('Access mode must be none or service-token')
    environ = os.environ if environ is None else environ
    client_id = environ.get('WEBNMAP_LOAD_ACCESS_CLIENT_ID')
    secret = environ.get('WEBNMAP_LOAD_ACCESS_CLIENT_SECRET')
    if not client_id or not secret:
        raise ValueError('Set both WEBNMAP_LOAD_ACCESS_CLIENT_ID and WEBNMAP_LOAD_ACCESS_CLIENT_SECRET')
    return {'CF-Access-Client-Id': client_id, 'CF-Access-Client-Secret': secret}


def confirmed_target(host, confirm_target, access_mode):
    if not host or not confirm_target or origin(host) != origin(confirm_target):
        raise ValueError('--confirm-target must match the explicit --host origin')
    target = origin(host)
    if access_mode == 'service-token' and not target.startswith('https://'):
        raise ValueError('Service tokens require an HTTPS target')
    return target


def response_diagnostics(status, headers, body):
    """Classify fixed markers; never return bodies, cookies, or redirect tokens.

    A cloudflare Server header alone does not identify which layer denied a
    request: an origin's 403 can also travel through Cloudflare.
    """
    server = headers.get('Server', '').lower()
    family = next((name for name in ('cloudflare', 'uvicorn', 'nginx', 'apache', 'express') if name in server), 'unknown')
    media = headers.get('Content-Type', '').split(';')[0].strip().lower()
    if not re.fullmatch(r'[a-z0-9!#$&^_.+-]+/[a-z0-9!#$&^_.+-]+', media):
        media = 'unknown'
    text = body[:128 * 1024].lower()
    try:
        redirect = urlsplit(headers.get('Location', ''))
        access_redirect = bool(redirect.hostname and redirect.hostname.endswith('.cloudflareaccess.com')
                               and redirect.path.startswith('/cdn-cgi/access/login'))
    except ValueError:
        access_redirect = False
    challenge = headers.get('CF-Mitigated', '').lower() == 'challenge' or b'cf-chl-' in text
    invalid_host = b'invalid host header' in text
    access_page = b'cloudflare access' in text or b'cloudflareaccess.com' in text
    disabled_transport = b'not configured for zarr transport' in text
    category = ('webpack-host-rejected' if invalid_host else 'cloudflare-challenge' if challenge else
        'cloudflare-access-login' if access_redirect else 'cloudflare-access-page' if access_page else
        'origin-zarr-transport-disabled' if disabled_transport else
        'cloudflare-fronted-forbidden' if status == 403 and family == 'cloudflare' else 'unclassified')
    ray = headers.get('CF-Ray', '')
    ray = ray if re.fullmatch(r'[0-9a-fA-F]{8,32}(?:-[A-Z]{3})?', ray) else None
    return {'category': category, 'server_family': family, 'content_type': media,
            'cloudflare_ray': ray, 'challenge_detected': challenge, 'access_login_redirect': access_redirect}


def preflight(workload, host, headers, session=None, require_hit=False, first_only=False):
    """Consume and validate each distinct request once, outside load statistics.

    This fills caches. Run it before a targeted purge when measuring cold cache.
    It never requests a purge or changes cache-control/query parameters.
    """
    import requests
    owned = session is None
    session = requests.Session() if owned else session
    summary = DeliverySummary()
    failures = []
    weather_hit = False
    try:
        selected = workload.unique_requests()
        if first_only:
            selected = selected[:1]
        for spec in selected:
            try:
                response = session.get(host + spec.path, headers=headers, allow_redirects=False,
                                       timeout=workload.timeout_seconds)
                error = validate_response(spec, response.status_code, response.headers, response.content)
                summary.record(spec.name, response.status_code, response.headers, len(response.content), bool(error))
                if error:
                    failures.append({'name': spec.name, 'error': error,
                        'diagnostics': response_diagnostics(response.status_code, response.headers, response.content)})
                if not error and spec.path.startswith('/api/v1/zarr/'):
                    weather_hit |= response.headers.get('CF-Cache-Status', '').upper() == 'HIT'
            except requests.RequestException:
                # Exception text may contain connection/request internals.
                summary.record(spec.name, 0, {}, 0, True)
                failures.append({'name': spec.name, 'error': 'Connection failed or timed out'})
    finally:
        if owned:
            session.close()
    if require_hit and not weather_hit:
        failures.append({'name': 'cache-preflight', 'error': 'No successful Zarr response reported a cache HIT'})
    return summary.document(workload_sha256=workload.fingerprint, target_origin=host, failures=failures,
                            require_hit=require_hit, first_only=first_only)
