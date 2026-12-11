"""Verify Cloudflare Access assertions before using a visitor's identity."""
from dataclasses import dataclass
from functools import lru_cache
import asyncio
import os
import re
import time

import httpx
import jwt
from fastapi import HTTPException


@dataclass(frozen=True)
class AccessSettings:
    mode: str = 'off'
    issuer: str = ''
    audience: str = ''

    @classmethod
    def from_env(cls):
        # The database configuration loads the repository .env before startup.
        mode = os.environ.get('WEBNMAP_AUTH_MODE', 'off').strip().lower()
        if mode == 'off':
            return cls()
        if mode != 'cloudflare':
            raise ValueError('WEBNMAP_AUTH_MODE must be off or cloudflare')
        issuer = os.environ.get('WEBNMAP_ACCESS_TEAM_DOMAIN', '').strip().rstrip('/')
        if not re.fullmatch(r'https://[a-z0-9-]+\.cloudflareaccess\.com', issuer):
            raise ValueError('Set WEBNMAP_ACCESS_TEAM_DOMAIN to your HTTPS Cloudflare team domain')
        audience = os.environ.get('WEBNMAP_ACCESS_AUD', '').strip()
        if not re.fullmatch(r'[a-fA-F0-9]{64}', audience):
            raise ValueError('Set WEBNMAP_ACCESS_AUD to the application audience tag')
        return cls(mode, issuer, audience)


class AccessVerifier:
    def __init__(self, settings, fetch_keys=None):
        self.settings = settings
        self._fetch_keys = fetch_keys or self._download_keys
        self._keys = {}
        self._expires = 0
        self._refresh_after = 0
        self._lock = asyncio.Lock()

    async def _download_keys(self):
        async with httpx.AsyncClient(timeout=5, follow_redirects=False) as client:
            response = await client.get(self.settings.issuer + '/cdn-cgi/access/certs')
            response.raise_for_status()
            if len(response.content) > 256 * 1024:
                raise ValueError('Unexpected signing key response size')
            return response.json()

    async def _key(self, kid):
        async with self._lock:
            now = time.monotonic()
            if now >= self._expires or (kid not in self._keys and now >= self._refresh_after):
                if now < self._refresh_after:
                    raise HTTPException(503, 'Sign-in verification is temporarily unavailable')
                # Unknown key IDs cannot force a key download on every request.
                self._refresh_after = now + 30
                try:
                    document = await self._fetch_keys()
                    keys = {}
                    for entry in document['keys']:
                        if (isinstance(entry, dict) and entry.get('kty') == 'RSA' and entry.get('use', 'sig') == 'sig'
                                and entry.get('alg', 'RS256') == 'RS256'
                                and isinstance(entry.get('kid'), str)):
                            keys[entry['kid']] = jwt.PyJWK.from_dict(entry, algorithm='RS256').key
                    if not keys:
                        raise ValueError('No suitable signing keys')
                    self._keys = keys
                    self._expires = now + 300
                except (httpx.HTTPError, ValueError, KeyError, TypeError, jwt.PyJWTError):
                    raise HTTPException(503, 'Sign-in verification is temporarily unavailable') from None
            key = self._keys.get(kid)
            if key is None:
                raise HTTPException(401, 'Invalid sign-in; reload WebNMAP to sign in again')
            return key

    async def verify(self, token):
        if not token or len(token) > 16384:
            raise HTTPException(401, 'Sign in to WebNMAP')
        try:
            header = jwt.get_unverified_header(token)
            kid = header.get('kid')
            if header.get('alg') != 'RS256' or not isinstance(kid, str) or not 1 <= len(kid) <= 256:
                raise ValueError('Invalid token header')
            key = await self._key(kid)
            claims = jwt.decode(token, key, algorithms=['RS256'], issuer=self.settings.issuer,
                                audience=self.settings.audience, leeway=15,
                                options={'require': ['exp', 'iat', 'iss', 'aud', 'sub', 'email']})
            subject, email = claims['sub'], claims['email']
            if (claims.get('type') != 'app' or not isinstance(subject, str)
                    or not subject.strip() or len(subject) > 256
                    or not isinstance(email, str) or len(email) > 320
                    or not re.fullmatch(r'[^\s@]+@[^\s@]+\.[^\s@]+', email)):
                raise ValueError('A human identity is required')
            return {'issuer': self.settings.issuer, 'subject': subject, 'email': email.casefold()}
        except (jwt.PyJWTError, ValueError, TypeError, KeyError):
            raise HTTPException(401, 'Invalid or expired sign-in; reload WebNMAP to sign in again') from None


@lru_cache(maxsize=1)
def get_access_verifier():
    return AccessVerifier(AccessSettings.from_env())


class AccountPrivacyMiddleware:
    """Personal responses, including authorization errors, must not enter shared caches."""
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        path = scope.get('path', '')
        private = any(path == prefix or path.startswith(prefix + '/')
                      for prefix in ('/api/v1/account', '/api/v1/product-exports', '/api/v1/forecasts'))

        async def private_send(message):
            if private and message['type'] == 'http.response.start':
                headers = [(k, v) for k, v in message.get('headers', [])
                           if k.lower() not in (b'cache-control', b'cdn-cache-control', b'cloudflare-cdn-cache-control')]
                headers.extend([(b'cache-control', b'private, no-store'),
                                (b'cdn-cache-control', b'no-store'),
                                (b'cloudflare-cdn-cache-control', b'no-store')])
                message = {**message, 'headers': headers}
            await send(message)
        await self.app(scope, receive, private_send)
