# Cloudflare comparison with email PIN protection

Use an Access service token for automated shared-weather requests and keep the
email/PIN policy for people. Cache Rules control edge caching separately from
tunnel routing. The tooling does not change Cloudflare configuration or purge
objects automatically.

## Access and private credentials

Create an expiring token under **Zero Trust → Access controls → Service
credentials → Service Tokens**. In the application protecting the weather URLs,
add **Service Auth**, with an Include rule selecting that token. Retain the
existing human Allow policy. A dedicated path application must also retain the
human policy so browser requests keep working.
[Cloudflare service-token instructions](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/).

These interactive zsh prompts avoid putting credential values in shell history:

```sh
read -r "WEBNMAP_LOAD_ACCESS_CLIENT_ID?Cloudflare Client ID: "
read -rs "WEBNMAP_LOAD_ACCESS_CLIENT_SECRET?Cloudflare Client Secret: "
printf '\n'
export WEBNMAP_LOAD_ACCESS_CLIENT_ID WEBNMAP_LOAD_ACCESS_CLIENT_SECRET
```

`--access-auth service-token` sends the values in `CF-Access-Client-Id` and
`CF-Access-Client-Secret`. Keep them out of maintained settings, manifests, HARs,
browser code, and reports. The tunneled hostname must reach the same retained
weather data throughout the comparison. A dedicated benchmark hostname can
isolate temporary rules from ordinary traffic; use it consistently if chosen.

## Cache rule

In **Caching → Cache Rules**, create a custom rule for the selected hostname:

```text
(http.host eq "caelumforge.org" and starts_with(http.request.uri.path, "/api/v1/zarr/"))
```

Choose **Eligible for cache**. Zarr metadata and numeric chunk paths need explicit
eligibility. See [rule creation](https://developers.cloudflare.com/cache/how-to/cache-rules/create-dashboard/)
and [default eligibility](https://developers.cloudflare.com/cache/concepts/default-cache-behavior/).

Set Edge TTL to **Use cache-control header if present, bypass cache if not**,
and respect browser cache headers. WebNMAP currently sends five-minute metadata
and one-hour chunk TTLs. Keep the complete URL/query cache key: member, variable,
forecast-hour, and revision selections must remain distinct. Do not put auth
credentials into shared weather cache keys. See
[TTL settings](https://developers.cloudflare.com/cache/how-to/cache-rules/settings/)
and [cache keys](https://developers.cloudflare.com/cache/how-to/cache-keys/).

Set origin status codes **300–599** to **Do not store** (`-1` in the API), leaving
successful responses on origin TTLs. This prevents cached publication errors and
redirects. See [status TTLs](https://developers.cloudflare.com/cache/how-to/configure-cache-status-code/).

Keep explicit bypass rules for `/api/v1/account*`, `/api/v1/product-exports*`,
`/api/v1/forecasts*`, `/api/v1/events*`, and `/api/v1/diagnostics*`; ensure other
rules do not override them. Do not expand the weather rule to all `/api/` routes.
Draft saving, validation, and submissions remain private and execute at origin.

## Preflight and admission checks

Activate the load-testing environment, then run the same frozen manifest twice:

```sh
python -m tools.load_testing preflight .cache/load_testing/rrfs-shared-2026121016.json \
  --host https://caelumforge.org --confirm-target https://caelumforge.org \
  --access-auth service-token --output .cache/load_testing/cf-preflight-1.json

python -m tools.load_testing preflight .cache/load_testing/rrfs-shared-2026121016.json \
  --host https://caelumforge.org --confirm-target https://caelumforge.org \
  --access-auth service-token --require-cache-hit \
  --output .cache/load_testing/cf-preflight-2.json
```

Choose a retained cycle if the example has expired. Inspect `cache_counts` for
each chunk group: one metadata HIT does not prove every field chunk is cached.
Redirects, login HTML, challenges, missing data, and invalid MIME/shape fail
preflight. Investigate persistent `BYPASS`/`DYNAMIC`, `Set-Cookie`, and effective
rules before applying load.

### If every request returns 401 or 403

First diagnose one request rather than repeating the full workload:

```sh
python -m tools.load_testing preflight .cache/load_testing/rrfs-shared-2026121016.json \
  --host https://caelumforge.org --confirm-target https://caelumforge.org \
  --access-auth service-token --first-only \
  --output .cache/load_testing/cf-auth-check.json
```

Failures include bounded response diagnostics: server family, MIME type,
Cloudflare Ray ID when present, and fixed markers for an Access page/redirect,
a challenge, webpack's invalid-host rejection, or a disabled origin Zarr source.
They omit bodies, cookies, credentials, and redirect query parameters. A generic
Cloudflare-fronted 403 alone does not prove which layer rejected the request.
`--first-only` is a diagnostic probe, not a complete data/cache check.

Check the exact Access application that matches the hostname and path. Its
token policy must use **Service Auth**, and Include must select the matching
active service token. Keep the human PIN Allow policy separately. Re-enter the
Client ID and its matching Client Secret privately if necessary; a tunnel token
or Cloudflare account API token is not this credential pair.

With strict service-token authentication, failed authentication/authorization
returns 401/403 instead of the human login redirect. Recognized-token failures
appear in Access authentication logs, including incorrect secrets, expired or
disabled tokens, and tokens not authorized for the app. Unknown Client IDs or
malformed headers do not appear there. See
[strict service-token behavior](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/).

Use the Ray ID/time and the matched application to correlate Access logs and
zone security events. In **Zero Trust → Insights → Logs → Access authentication
logs**, turn on **Show service auth logs**; the default filter hides them.
Some blocked non-identity requests may still be absent, so absence alone does
not prove the request bypassed Access. See
[authentication logs](https://developers.cloudflare.com/cloudflare-one/insights/logs/dashboard-logs/access-authentication-logs/).
Challenge markers indicate a separate security check.
Resolve admission before changing cache settings or expecting HITs. After one
successful probe, repeat the full preflight and then verify cache behavior.

A banner such as **Error testing your policy: access.api.error.invalid_user_id**
is a policy-tester lookup failure, not an explanation of the HTTP request's
403. The tester evaluates existing user identities from previous logins. For a
service-token denial, inspect the actual application/domain and token policy's
Include/Require/Exclude conditions, alongside the real request diagnostics.
See [policy testing](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/policy-management/#test-your-policies).

Request one warmed URL in a new unauthenticated client and confirm Access still
denies it or redirects to login rather than returning weather bytes. Check a
normally signed-in browser too: human cookies can affect cache behavior.

Verified December 10, 2026 for the frozen 33-request RRFS workload: the first
successful pass had nine chunk MISSes, and the second had 33 HITs including all
nine chunks. A separate credential-free request to the same chunk URL returned
302 to the Access PIN login. These checks establish admission and cache reuse
for the selected objects; a sustained edge comparison remains a separate run.

## Run the comparison

| Run | Condition established by the operator |
| --- | --- |
| Direct origin | Private origin serving the same frozen weather requests |
| Edge bypass | Scoped cache-bypass rule on the benchmark weather path |
| Edge cold | Eligibility restored, then targeted purge of the benchmark URLs |
| Edge warm | Repeat after those URLs have been loaded |

Keep Access active throughout. Preflight before the cold-run purge, then start
without another preflight. Avoid purging unrelated content. Do not substitute
random query strings or request `Cache-Control: no-cache` for controlled state.

```sh
python -m locust \
  -f tools/load_testing/locustfile.py,tools/load_testing/shaped_load.py \
  --workload .cache/load_testing/rrfs-shared-2026121016.json \
  --load-profile settings/load_testing/30_users_soak.yaml \
  --host https://caelumforge.org --confirm-target https://caelumforge.org \
  --access-auth service-token --delivery-mode edge-warm \
  --delivery-report .cache/load_testing/cf-warm-delivery.json \
  --headless --stop-timeout 10 \
  --csv .cache/load_testing/cf-warm --csv-full-history \
  --html .cache/load_testing/cf-warm.html --only-summary
```

Use corresponding labels and fresh output prefixes for bypass/cold runs. Mode
flags only label reports. Compare latency/errors, cache status, body bytes, and
origin request counters/egress. Scrape metrics directly on the private API's
actual port. Bypass versus warm from the same generator isolates cache benefits
more clearly than a localhost-versus-remote comparison. Restore temporary rules
and revoke the test token when finished.

## Human identities for forecast submissions

A service token does not identify a human forecast author. Through Access,
submission tests need distinct human application sessions. People complete PIN
login once and reuse the session until it expires; there is no PIN per request.
Keep tokens in the private identity inventory described in the
[operator guide](load-testing.md#existing-isolated-targets).

The disposable local API trusts its generated human JWTs only inside its own
loopback subprocess. Do not expose that test API as the public application or
expect its tokens to authenticate to the production Access application.
