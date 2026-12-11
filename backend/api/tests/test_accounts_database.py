"""Opt-in real database checks using isolated test identities, cleaned on exit."""
import hashlib
import json
import os
import unittest
from datetime import datetime, timezone
from uuid import uuid4

from sqlalchemy import text
from backend.data_access.postgres import accounts, engine


@unittest.skipUnless(os.environ.get('WEBNMAP_ACCOUNT_DB_TEST') == '1', 'requires the account schema and database access')
class AccountDatabaseTests(unittest.IsolatedAsyncioTestCase):
    async def test_stable_accounts_and_owner_scoped_exports(self):
        suffix = uuid4().hex
        first_email = f'account-test-{suffix}@example.invalid'
        second_email = f'account-other-{suffix}@example.invalid'
        issuer = 'https://webnmap-db-test.cloudflareaccess.com'
        identity = {'issuer': issuer, 'subject': 'first-subject', 'email': first_email}
        try:
            first = await accounts.resolve_user(identity)
            again = await accounts.resolve_user({**identity, 'subject': 'replacement-subject'})
            self.assertEqual(first['id'], again['id'])
            other = await accounts.resolve_user({**identity, 'email': second_email, 'subject': 'other-subject'})
            self.assertNotEqual(first['id'], other['id'])
            export_id, now = uuid4(), datetime.now(timezone.utc)
            payload = {'type':'FeatureCollection','features':[],
                       'webnmap':{'export_id':str(export_id),'exported_by':{'id':str(first['id']),'email':first_email}}}
            checksum = hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()
            await accounts.save_export(export_id, first['id'], now, payload, checksum)
            self.assertEqual(await accounts.read_export(export_id, first['id']), payload)
            self.assertIsNone(await accounts.read_export(export_id, other['id']))
            self.assertEqual((await accounts.list_exports(first['id']))[0]['id'], export_id)
            self.assertEqual(await accounts.list_exports(other['id']), [])
        finally:
            async with engine.get_engine().begin() as connection:
                params = {'issuer':issuer, 'first':first_email, 'second':second_email}
                await connection.execute(text('''DELETE FROM product_exports WHERE user_id IN
                    (SELECT id FROM app_users WHERE issuer=:issuer AND email IN (:first,:second))'''),params)
                await connection.execute(text('DELETE FROM app_users WHERE issuer=:issuer AND email IN (:first,:second)'),params)
            await engine.get_engine().dispose()
            engine._engine = None
