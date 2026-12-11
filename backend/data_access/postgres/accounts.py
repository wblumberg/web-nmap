"""Persistent application users and owner-scoped, immutable product exports."""
import json
from uuid import uuid4

from sqlalchemy import text

from .engine import get_engine


async def resolve_user(identity):
    # Email has been verified by Access. A new Access subject for the same
    # issuer/email (for example after seat removal) preserves the internal ID.
    async with get_engine().begin() as connection:
        result = await connection.execute(text('''
            INSERT INTO app_users (id, issuer, email, cloudflare_subject)
            VALUES (:id, :issuer, :email, :subject)
            ON CONFLICT (issuer, email) DO UPDATE
                SET cloudflare_subject = EXCLUDED.cloudflare_subject, last_seen_at = now()
            RETURNING id, email, active, created_at, last_seen_at
        '''), {'id': uuid4(), **identity})
        return dict(result.mappings().one())


async def save_export(export_id, user_id, created_at, payload, checksum):
    async with get_engine().begin() as connection:
        await connection.execute(text('''
            INSERT INTO product_exports (id, user_id, created_at, feature_count, sha256, payload)
            VALUES (:id, :user_id, :created_at, :count, :sha256, CAST(:payload AS jsonb))
        '''), {'id': export_id, 'user_id': user_id, 'created_at': created_at,
               'count': len(payload['features']), 'sha256': checksum,
               'payload': json.dumps(payload, allow_nan=False)})


async def read_export(export_id, user_id):
    async with get_engine().connect() as connection:
        result = await connection.execute(text('''
            SELECT payload FROM product_exports WHERE id = :id AND user_id = :user_id
        '''), {'id': export_id, 'user_id': user_id})
        value = result.scalar_one_or_none()
        return json.loads(value) if isinstance(value, str) else value


async def list_exports(user_id):
    async with get_engine().connect() as connection:
        result = await connection.execute(text('''
            SELECT id, created_at, feature_count, sha256 FROM product_exports
            WHERE user_id = :user_id ORDER BY created_at DESC LIMIT 100
        '''), {'user_id': user_id})
        return [dict(row) for row in result.mappings()]
