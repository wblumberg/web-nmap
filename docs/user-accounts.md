# Cloudflare Access accounts

WebNMAP uses the existing Cloudflare email/PIN login for identity. It maintains
its own user records and records Product Generation exports under the verified
account. Saved map procedures continue to use browser storage; this integration
does not read, migrate, or synchronize them.

## Configuration

Install the backend requirements, then apply the additive migration once:

```sh
conda env update -f environments/python/backend.yaml
python -m tools.database.setup_accounts
```

The setup command applies only migration `014_application_accounts.sql` in one
transaction. It creates `app_users` and `product_exports`, plus the owner/date
index. It does not modify weather tables. It is safe to rerun.

In the private repository `.env`, configure:

```dotenv
WEBNMAP_AUTH_MODE=cloudflare
WEBNMAP_ACCESS_TEAM_DOMAIN=https://your-team.cloudflareaccess.com
WEBNMAP_ACCESS_AUD=your_64_character_application_audience_tag
```

Find the AUD in **Zero Trust → Access controls → Applications → Edit →
Additional settings**. The team domain and AUD identify the trusted issuer and
application; they are not login tokens. Keep the existing allowed-email policy
and PIN login. The Access application should cover the frontend and its `/api/`
paths. Reverse proxies must forward `Cf-Access-Jwt-Assertion` to FastAPI. The
existing webpack API proxy forwards this header.

Restart the API after changing its environment. The frontend shows the signed-in
email in the top bar. Reload through the public, Access-protected app URL to
receive the assertion. Direct localhost requests have no authenticated identity
and receive HTTP 401 for account features when Cloudflare mode is enabled.

`WEBNMAP_AUTH_MODE=off` explicitly enables local development: the identity route
reports no user, the top bar shows **Local session**, and the browser can export
ordinary GeoJSON without attribution or an archive record. A missing token,
invalid configuration, expired login, or unavailable account service never
selects this fallback when Cloudflare mode is enabled. Drawing and weather
display do not wait for account availability.

## Product exports

The existing export button now sends the FeatureCollection to the API. After
authentication, the API replaces the collection and feature-level `webnmap`
metadata with:

```json
{
  "export_id": "server-generated-uuid",
  "exported_at": "server-generated-UTC-time",
  "exported_by": {"id": "internal-user-uuid", "email": "verified@example.com"}
}
```

This identifies the person exporting the collection, including any imported
content. It does not assert that person originally drew every imported feature.
The complete export is archived before download; a failed archive operation
blocks that attributed download. The GeoJSON file remains editable, while the
database retains the original export and a SHA-256 digest of its canonical JSON.

Exports are immutable and private to their owner. These endpoints are available:

| Endpoint | Behavior |
| --- | --- |
| `GET /api/v1/account/me` | Verified user profile; creates/updates the internal account |
| `POST /api/v1/product-exports` | Archive and download an attributed FeatureCollection |
| `GET /api/v1/product-exports` | List the signed-in user's latest 100 export records |
| `GET /api/v1/product-exports/{id}` | Download an owned archived export; other users receive 404 |

The browser's product drafts remain in memory. No server draft editor, sharing
interface, procedure sync, or automatic export-retention policy is introduced.
Exports accept JSON requests up to 25 MiB and at most 10,000 features. Non-finite
geometry values are rejected. A sign-in or save failure produces an export error
instead of silently downloading an unattributed file.

## Identity and privacy

The API verifies RS256 signatures using the configured team's HTTPS signing-key
endpoint, checks the exact issuer and application audience, checks token time
claims, and requires a human application identity with email and subject. Keys
are cached with rotation support and refresh backoff. Neither an email header
alone nor browser-selected identity fields establish an account.

An internal UUID owns the exports. The account key is the trusted issuer plus
the verified, case-normalized email. A changed Cloudflare subject for the same
verified email preserves the UUID. Changes to the team issuer or email create
separate accounts and require explicit administrative reconciliation; changing
a login method alone does not grant ownership through a browser field.

All account and export responses, including authorization failures, set private,
no-store cache headers. If Cloudflare cache rules override origin headers,
configure a cache bypass for `/api/v1/account/*` and `/api/v1/product-exports*`.
Keep shared weather-data caching separate from personal endpoints. Existing
read-only weather routes retain their behavior and rely on the deployed Access
policy for public admission.

## Validation

```sh
python -m unittest backend.api.tests.test_access_accounts
# Opt-in real database check; temporary test identities and exports are removed.
WEBNMAP_ACCOUNT_DB_TEST=1 python -m unittest backend.api.tests.test_accounts_database
cd frontend
node node_modules/vitest/vitest.mjs run src/__tests__/accountClient.test.js src/__tests__/procedureStore.test.js
```

Verified December 1, 2026: 10 authentication/API checks, the opt-in database
ownership check, 8 account-client tests, 3 procedure tests, and 9 forecast
validation tests passed. The production frontend build passed. A broader run
also encountered an unrelated, unchanged forecast-suite test expecting
`exclusive` where the suite currently specifies `nestedOrdinal`.

The running API and frontend proxy passed health, missing-identity, forged-email,
assertion-forwarding, and private-response checks. Signing-key access and schema
permissions were verified using the active API's environment. The public account
URL redirects to the configured Access team. A live Firefox check confirmed map
startup, the unsigned session indicator, and blocked unauthenticated exports.
Automated authentication checks use locally signed test assertions; a live human
PIN login was not automated. Temporary database test records were removed.

References: [Cloudflare assertion validation](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/),
[identity claims](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/application-token/),
and [seat management](https://developers.cloudflare.com/cloudflare-one/team-and-resources/users/seat-management/).
