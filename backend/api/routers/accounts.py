"""Cloudflare-backed user profiles and attributed Product Generation exports."""
from datetime import datetime, timezone
import hashlib
import json
import math
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy.exc import SQLAlchemyError

from ..access_identity import get_access_verifier
from backend.data_access.postgres import accounts as store

router = APIRouter(tags=['User accounts'])
MAX_EXPORT_BYTES = 25 * 1024 * 1024


async def require_user(request: Request):
    verifier = get_access_verifier()
    if verifier.settings.mode == 'off':
        raise HTTPException(403, 'Account features are not enabled')
    identity = await verifier.verify(request.headers.get('Cf-Access-Jwt-Assertion'))
    try:
        user = await store.resolve_user(identity)
    except SQLAlchemyError:
        raise HTTPException(503, 'User accounts are temporarily unavailable') from None
    if not user['active']:
        raise HTTPException(403, 'This WebNMAP account is disabled')
    return user


@router.get('/account/me')
async def current_user(request: Request):
    if get_access_verifier().settings.mode == 'off':
        return {'enabled': False, 'user': None}
    user = await require_user(request)
    return {'enabled': True, 'user': {key: user[key] for key in ('id', 'email', 'created_at', 'last_seen_at')}}


def validate_collection(value):
    if not isinstance(value, dict) or value.get('type') != 'FeatureCollection':
        raise HTTPException(422, 'Expected a GeoJSON FeatureCollection')
    features = value.get('features')
    if not isinstance(features, list) or len(features) > 10000:
        raise HTTPException(422, 'An export must contain at most 10,000 features')

    def coordinates(coords, depth):
        if not isinstance(coords, list):
            return False
        if depth == 0:
            try:
                return (len(coords) >= 2 and all(isinstance(v, (int, float)) and not isinstance(v, bool)
                                               and math.isfinite(v) for v in coords))
            except OverflowError:
                return False
        return bool(coords) and all(coordinates(item, depth - 1) for item in coords)

    depths = {'Point': 0, 'MultiPoint': 1, 'LineString': 1, 'MultiLineString': 2,
              'Polygon': 2, 'MultiPolygon': 3}
    for feature in features:
        if (not isinstance(feature, dict) or feature.get('type') != 'Feature'
                or not isinstance(feature.get('properties'), dict)):
            raise HTTPException(422, 'Invalid GeoJSON feature')
        geometry = feature.get('geometry')
        if (not isinstance(geometry, dict) or not isinstance(geometry.get('type'), str)
                or geometry.get('type') not in depths
                or not coordinates(geometry.get('coordinates'), depths[geometry['type']])):
            raise HTTPException(422, 'Invalid or non-finite geometry coordinates')
    return value


async def read_json_document(request, maximum=MAX_EXPORT_BYTES):
    if request.headers.get('content-type', '').split(';')[0].strip().lower() != 'application/json':
        raise HTTPException(415, 'Send product exports as application/json')
    if request.headers.get('sec-fetch-site') == 'cross-site':
        raise HTTPException(403, 'Open WebNMAP to export products')
    parts, size = [], 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > maximum:
            raise HTTPException(413, 'Document exceeds the upload size limit')
        parts.append(chunk)
    try:
        def reject_constant(value):
            raise ValueError('Non-finite JSON')
        def finite_float(value):
            number = float(value)
            if not math.isfinite(number):
                raise ValueError('Non-finite JSON number')
            return number
        return json.loads(b''.join(parts), parse_constant=reject_constant, parse_float=finite_float)
    except (ValueError, UnicodeError, RecursionError):
        raise HTTPException(422, 'Invalid product export JSON') from None


async def read_collection(request):
    return validate_collection(await read_json_document(request, MAX_EXPORT_BYTES))


def export_response(payload):
    return Response(json.dumps(payload, allow_nan=False), media_type='application/geo+json', headers={
        'Content-Disposition': 'attachment; filename="products.geojson"',
        'X-WebNMAP-Export-ID': payload['webnmap']['export_id'],
    })


@router.post('/product-exports', status_code=201)
async def create_product_export(request: Request, user=Depends(require_user)):
    payload = await read_collection(request)
    export_id, now = uuid4(), datetime.now(timezone.utc)
    attribution = {'export_id': str(export_id), 'exported_at': now.isoformat(),
                   'exported_by': {'id': str(user['id']), 'email': user['email']}}
    # Authoritative fields always come from the authenticated server context.
    # This identifies who exported the collection, including imported content.
    payload['webnmap'] = attribution
    for feature in payload['features']:
        feature['properties']['webnmap'] = attribution
    serialized = json.dumps(payload, allow_nan=False, sort_keys=True, separators=(',', ':'))
    checksum = hashlib.sha256(serialized.encode()).hexdigest()
    try:
        await store.save_export(export_id, user['id'], now, payload, checksum)
    except SQLAlchemyError:
        raise HTTPException(503, 'The attributed export could not be saved; try again') from None
    response = export_response(payload)
    response.status_code = 201
    return response


@router.get('/product-exports')
async def my_exports(user=Depends(require_user)):
    try:
        return {'exports': await store.list_exports(user['id'])}
    except SQLAlchemyError:
        raise HTTPException(503, 'Product exports are temporarily unavailable') from None


@router.get('/product-exports/{export_id}')
async def get_product_export(export_id: UUID, user=Depends(require_user)):
    try:
        payload = await store.read_export(export_id, user['id'])
    except SQLAlchemyError:
        raise HTTPException(503, 'Product exports are temporarily unavailable') from None
    if payload is None:
        raise HTTPException(404, 'Product export not found')
    return export_response(payload)
