import json
import os
import time
import unittest
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import httpx
import jwt
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import FastAPI, HTTPException
from sqlalchemy.exc import SQLAlchemyError

from backend.api.access_identity import AccessSettings, AccessVerifier, AccountPrivacyMiddleware
from backend.api.routers import accounts

SETTINGS = AccessSettings('cloudflare', 'https://test.cloudflareaccess.com', 'a' * 64)
PRIVATE = rsa.generate_private_key(public_exponent=65537, key_size=2048)
JWK = {**json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(PRIVATE.public_key())), 'kid': 'first', 'use': 'sig'}
USER = {'id': uuid4(), 'email': 'person@example.com', 'active': True,
        'created_at': '2026-12-01T00:00:00Z', 'last_seen_at': '2026-12-01T00:00:00Z'}


def token(**changes):
    claims = {'iss': SETTINGS.issuer, 'aud': [SETTINGS.audience], 'iat': int(time.time()) - 1,
              'exp': int(time.time()) + 300, 'nbf': int(time.time()) - 1,
              'type': 'app', 'sub': 'cloudflare-user', 'email': 'Person@Example.com'}
    claims.update(changes)
    return jwt.encode(claims, PRIVATE, algorithm='RS256', headers={'kid': 'first'})


def collection():
    return {'type': 'FeatureCollection', 'webnmap': {'exported_by': {'email': 'spoof@example.com'}},
            'features': [{'type': 'Feature', 'geometry': {'type': 'Point', 'coordinates': [-97, 35]},
                          'properties': {'kind': 'text', 'text': 'H', 'webnmap': {'exported_by': 'spoof'}}}]}


class VerifierTests(unittest.IsolatedAsyncioTestCase):
    async def test_signed_identity_and_cached_keys(self):
        fetch = AsyncMock(return_value={'keys': [JWK]})
        verifier = AccessVerifier(SETTINGS, fetch)
        for _ in range(3):
            identity = await verifier.verify(token())
            self.assertEqual(identity['email'], 'person@example.com')
        fetch.assert_awaited_once()

    async def test_invalid_claims_algorithms_and_signatures_are_denied(self):
        verifier = AccessVerifier(SETTINGS, AsyncMock(return_value={'keys': [JWK]}))
        invalid = [None, 'junk', token(iss='https://other.cloudflareaccess.com'),
                   token(aud=['b' * 64]), token(exp=int(time.time()) - 100),
                   token(nbf=int(time.time()) + 300), token(iat=int(time.time()) + 300),
                   token(sub=''), token(email=None), token(email='not-an-email'), token(type='org'),
                   jwt.encode({'email': USER['email']}, 'wrong-key' * 8, algorithm='HS256', headers={'kid':'first'})]
        other = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        invalid.append(jwt.encode(jwt.decode(token(), options={'verify_signature': False}), other,
                                  algorithm='RS256', headers={'kid': 'first'}))
        for value in invalid:
            with self.subTest(value=str(value)[:10]), self.assertRaises(HTTPException) as error:
                await verifier.verify(value)
            self.assertEqual(error.exception.status_code, 401)

    async def test_rotation_unknown_key_backoff_and_key_outage(self):
        fetch = AsyncMock(return_value={'keys': [JWK]})
        verifier = AccessVerifier(SETTINGS, fetch)
        await verifier.verify(token())
        unknown = jwt.encode(jwt.decode(token(), options={'verify_signature': False}), PRIVATE,
                             algorithm='RS256', headers={'kid': 'next'})
        for _ in range(4):
            with self.assertRaises(HTTPException) as error:
                await verifier.verify(unknown)
            self.assertEqual(error.exception.status_code, 401)
        fetch.assert_awaited_once()
        verifier._refresh_after = 0
        fetch.return_value = {'keys': [JWK, {**JWK, 'kid': 'next'}]}
        self.assertEqual((await verifier.verify(unknown))['email'], USER['email'])
        failed = AsyncMock(side_effect=httpx.ConnectError('unavailable'))
        verifier = AccessVerifier(SETTINGS, failed)
        for _ in range(3):
            with self.assertRaises(HTTPException) as error:
                await verifier.verify(token())
            self.assertEqual(error.exception.status_code, 503)
        failed.assert_awaited_once()

    def test_incomplete_configuration_never_selects_local_mode(self):
        for values in ({'WEBNMAP_AUTH_MODE': 'cloudflare'}, {'WEBNMAP_AUTH_MODE': 'typo'},
                       {'WEBNMAP_AUTH_MODE':'cloudflare', 'WEBNMAP_ACCESS_TEAM_DOMAIN':'http://localhost',
                        'WEBNMAP_ACCESS_AUD':'a'*64}):
            with patch.dict(os.environ, values, clear=True), self.assertRaises(ValueError):
                AccessSettings.from_env()


class AccountRouteTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.app = FastAPI()
        self.app.add_middleware(AccountPrivacyMiddleware)
        self.app.include_router(accounts.router, prefix='/api/v1')
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url='http://test')
        self.verifier = AccessVerifier(SETTINGS, AsyncMock(return_value={'keys': [JWK]}))
        self.verify_patch = patch.object(accounts, 'get_access_verifier', return_value=self.verifier)
        self.verify_patch.start()
        self.user_patch = patch.object(accounts.store, 'resolve_user', new=AsyncMock(return_value=USER))
        self.resolve = self.user_patch.start()
        self.headers = {'Cf-Access-Jwt-Assertion': token()}

    async def asyncTearDown(self):
        self.verify_patch.stop()
        self.user_patch.stop()
        await self.client.aclose()

    def private(self, response):
        self.assertEqual(response.headers['Cache-Control'], 'private, no-store')
        self.assertEqual(response.headers['Cloudflare-CDN-Cache-Control'], 'no-store')

    async def test_profile_requires_signed_identity_and_is_not_cacheable(self):
        response = await self.client.get('/api/v1/account/me', headers=self.headers)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['user']['email'], USER['email'])
        self.private(response)
        self.assertEqual(self.resolve.call_args.args[0]['email'], USER['email'])
        for url in ['/api/v1/account/me', '/api/v1/product-exports']:
            response = await self.client.get(url, headers={'Cf-Access-Authenticated-User-Email': USER['email']})
            self.assertEqual(response.status_code, 401)
            self.private(response)

    async def test_export_stamps_server_identity_and_is_archived_before_download(self):
        with patch.object(accounts.store, 'save_export', new=AsyncMock()) as save:
            response = await self.client.post('/api/v1/product-exports', headers=self.headers, json=collection())
            self.assertEqual(response.status_code, 201, response.text)
            body = response.json()
            stamp = body['webnmap']
            self.assertEqual(stamp['exported_by'], {'id': str(USER['id']), 'email': USER['email']})
            self.assertEqual(body['features'][0]['properties']['webnmap'], stamp)
            self.assertEqual(body['features'][0]['geometry'], collection()['features'][0]['geometry'])
            self.assertEqual(save.call_args.args[1], USER['id'])
            self.assertEqual(save.call_args.args[3], body)
            self.assertEqual(response.headers['X-WebNMAP-Export-ID'], stamp['export_id'])
            self.private(response)

    async def test_other_users_exports_are_not_returned(self):
        with patch.object(accounts.store, 'read_export', new=AsyncMock(return_value=None)) as read:
            response = await self.client.get('/api/v1/product-exports/' + str(uuid4()), headers=self.headers)
            self.assertEqual(response.status_code, 404)
            self.assertEqual(read.call_args.args[1], USER['id'])
            self.private(response)

    async def test_disabled_user_and_database_failure_block_export(self):
        self.resolve.return_value = {**USER, 'active': False}
        response = await self.client.post('/api/v1/product-exports', headers=self.headers, json=collection())
        self.assertEqual(response.status_code, 403)
        self.private(response)
        self.resolve.return_value = USER
        with patch.object(accounts.store, 'save_export', new=AsyncMock(side_effect=SQLAlchemyError('private details'))):
            response = await self.client.post('/api/v1/product-exports', headers=self.headers, json=collection())
            self.assertEqual(response.status_code, 503)
            self.assertNotIn('private details', response.text)
            self.private(response)

    async def test_invalid_or_cross_site_exports_do_not_write(self):
        with patch.object(accounts.store, 'save_export', new=AsyncMock()) as save:
            invalid = collection()
            invalid['features'][0]['geometry']['coordinates'] = [None, 35]
            bad_type = collection()
            bad_type['features'][0]['geometry']['type'] = ['Point']
            for args, expected in [({'json':invalid},422), ({'json':bad_type},422),
                                   ({'content':json.dumps(collection()).replace('"H"','1e999'),'headers':{'Content-Type':'application/json'}},422),
                                   ({'content':'NaN','headers':{'Content-Type':'application/json'}},422),
                                   ({'content':'{}'},415),
                                   ({'json':collection(),'headers':{'Sec-Fetch-Site':'cross-site'}},403)]:
                args['headers'] = {**self.headers, **args.get('headers', {})}
                response = await self.client.post('/api/v1/product-exports', **args)
                self.assertEqual(response.status_code, expected, response.text)
                self.private(response)
            with patch.object(accounts, 'MAX_EXPORT_BYTES', 8):
                response = await self.client.post('/api/v1/product-exports', headers=self.headers, json=collection())
                self.assertEqual(response.status_code, 413)
            save.assert_not_awaited()

    async def test_explicit_local_mode_returns_no_identity_and_disallows_attributed_exports(self):
        self.verifier.settings = AccessSettings()
        response = await self.client.get('/api/v1/account/me')
        self.assertEqual(response.json(), {'enabled':False, 'user':None})
        self.private(response)
        response = await self.client.post('/api/v1/product-exports', json=collection())
        self.assertEqual(response.status_code, 403)
        self.resolve.assert_not_awaited()


if __name__ == '__main__':
    unittest.main()
