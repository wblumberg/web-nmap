# Weather delivery load testing

The weather harness replays read-only HTTP journeys through Locust. It compares
direct-origin, edge-bypass, edge-cold, and edge-warm runs using identical request
paths. Delivery modes label reports; they do not change Cloudflare rules, purge
caches, or add cache-busting headers/parameters.

Use the [load-testing proposal](../proposals/2026-12-10-load-testing-and-cloudflare-cache.md)
for the measurement plan. The initial implementation provides workload validation,
sanitized HAR extraction, single-pass preflight, weighted journeys with bounded
parallel stages, optional journey-local reuse, and cache delivery summaries.
There is also a separate, explicitly enabled forecast submission burst runner
and a disposable PostgreSQL/API benchmark stack.

For the email/PIN-protected edge comparison, follow the separate
[Cloudflare setup guide](cloudflare-load-testing.md).
For a sustained run with weather and writes in the same isolated API, use the
[combined soak guide](combined-load-testing.md).

## Environment and offline checks

From the repository root:

```sh
conda env create -f environments/python/load_testing.yaml
conda activate webnmap-load-testing
python -m tools.load_testing validate settings/load_testing/scenarios.yaml
python -m tools.load_testing validate settings/load_testing/fixture.yaml
python -m pytest -q tools/load_testing/tests
```

Validation and HAR extraction send no requests. The tests use disposable
loopback HTTP fixtures and a short real Locust subprocess; they never import
the API or connect to weather stores or a database. Locust lives in its own
process because importing it monkey-patches Python networking/threading.

`scenarios.yaml` checks health and catalog discovery only. It does not measure
weather bandwidth. `fixture.yaml` exercises a complete tiny synthetic frame,
parallel chunks, and replay reuse without operational services.

## Try the isolated fixture

In one terminal, with the load-testing environment active:

```sh
python -m tools.load_testing.fixture_server --port 8765
```

In another terminal, from the repository root in the same environment:

```sh
python -m tools.load_testing preflight settings/load_testing/fixture.yaml \
  --host http://127.0.0.1:8765 \
  --confirm-target http://127.0.0.1:8765 \
  --output .cache/load_testing/fixture-preflight.json

python -m locust -f tools/load_testing/locustfile.py \
  --workload settings/load_testing/fixture.yaml \
  --host http://127.0.0.1:8765 \
  --confirm-target http://127.0.0.1:8765 \
  --delivery-mode origin \
  --delivery-report .cache/load_testing/fixture-delivery.json \
  --headless --users 2 --spawn-rate 1 --run-time 10s --stop-timeout 10 \
  --csv .cache/load_testing/fixture --html .cache/load_testing/fixture.html
```

Stop the fixture server with Ctrl-C. Its valid Zarr v2 arrays contain two tiny
synthetic fields. It emits no fake Cloudflare headers: cache status should be
`UNREPORTED`. Its throughput is not WebNMAP capacity or CDN performance.

## Capture a representative workload

In browser developer tools, record network traffic while opening products and
loading their animation frames. Record a realistic session with normal browser
caching. A separate cold-browser recording can measure first-visit demand.
Keep the original HAR private; it can contain cookies, Access tokens, and bodies.
HAR files and `.cache/load_testing/` are ignored by Git.

```sh
python -m tools.load_testing import-har /tmp/private-weather-session.har \
  --source-origin https://weather.example.com \
  --output .cache/load_testing/weather-session.json
python -m tools.load_testing validate .cache/load_testing/weather-session.json
```

The importer retains only HTTP 200 GETs from the selected origin on approved
weather/catalog paths. It copies relative paths, response MIME types, and known
metadata validators. It drops headers, cookies, bodies, personal endpoints,
foreign hosts, and requests with unknown query keys. It preserves approved
query parameters verbatim, including member/revision selections. It refuses to
overwrite an existing output. Review skipped counts: missing requests can make
a trace incomplete. Add necessary query keys to the reviewed allowlist with a
test rather than silently stripping parameters. Record a separate data-origin
HAR if the browser uses a different weather transport origin.

Imported requests start as sequential stages with no inferred timing or
dependencies. Review/edit the JSON manifest, or maintain a commented YAML
workload using `backend.configuration_io` conventions. Put independent requests
for a frame in one stage and dependent metadata/data requests in ordered stages.
Add `pause_seconds` for meaningful think/playback delays. Do not replay raw HAR
timings blindly: they include network waits from the original session.

## Workload contract

```yaml
version: 1
concurrency: 6
timeout_seconds: 30
think_seconds: [1, 3]
scenarios:
  - name: selected-weather-loop
    weight: 1
    stages:
      - name: first-frame
        requests:
          - name: selected-source/chunks
            path: /api/v1/zarr/SOURCE/FRAME/VARIABLE/0.0
            kind: binary
            content_types: [application/octet-stream]
            min_bytes: 1
            reuse: true
```

Replace `SOURCE`, `FRAME`, `VARIABLE`, and the chunk coordinates with actual
captured URLs; the harness does not substitute them or discover latest data.
Forecast and frame-bundle URLs are also accepted under `/api/v1/zarr/`.
Freeze requests against a retained snapshot before comparisons so retention
or reprocessing does not change the test halfway through.

Requests require a stable statistics `name`, a relative `path`, and `kind` of
`json` or `binary`. JSON requests can require top-level `json_keys`; both kinds
support exact MIME `content_types`, `min_bytes`, and an optional lowercase
`sha256` of the consumed response body. Hash checking adds generator CPU work.
Match validators to actual endpoint contracts and legal empty responses.
Binary responses reject HTML, text, and JSON error pages. All requests require
HTTP 200; redirects are not followed. Retries are disabled and TLS certificates
are verified.

Each virtual user repeatedly chooses a weighted scenario and runs a fresh
journey, waiting `think_seconds` between journeys. Within a stage, at most
`concurrency` requests are in flight for that user. A failed stage stops its
dependent stages. `reuse: true` suppresses duplicate successful URLs within that
journey, including duplicates in one batch; it resets at the next journey.
It is an explicit approximation of loaded-data reuse, not an HTTP/TTL cache.
HAR imports default to `reuse: false`, preserving requests actually observed
on the network. Catalog/latest polling generally should not use reuse.

## Preflight and Access authentication

Before testing an operational origin, confirm its URL, intended load/duration,
data/state/spool roots, database target, and monitoring. Exported isolation
settings alone do not replace reviewing source definitions with absolute paths.
Use the production serving stack for representative results; webpack development
compilation can otherwise dominate timings.

Every network command requires `--host` and matching `--confirm-target` bare
HTTP(S) origins. The harness does not load `.env` or API/source registries.
Keep direct-origin access private.

For Cloudflare, create a dedicated expiring service token authorized by a
Service Auth policy on the intended test application/weather paths. Retain the
human email/PIN policy. Supply credentials through the process environment:

```text
WEBNMAP_LOAD_ACCESS_CLIENT_ID
WEBNMAP_LOAD_ACCESS_CLIENT_SECRET
```

Use your private shell/secret-manager workflow to set them; do not put values
in command history, settings, a HAR-derived manifest, or browser code. With
`--access-auth service-token`, both values are required and the target must use
HTTPS. `--access-auth none` ignores these variables. Credentials are supplied
on every weather request, with no redirect that could forward them elsewhere.
Service auth does not create a human account or permit attributed exports.

```sh
python -m tools.load_testing preflight .cache/load_testing/weather-session.json \
  --host https://weather.example.com \
  --confirm-target https://weather.example.com \
  --access-auth service-token \
  --output .cache/load_testing/edge-preflight.json
```

Preflight fetches each distinct request/validator once and fails on redirects,
HTML/challenges, unexpected status/MIME/shape, or failed connections. Run it again
with `--require-cache-hit` to require at least one successful Zarr HIT when
checking warm-cache eligibility. A HIT on one object does not establish that
every route is cacheable. Preflight fills caches: run it before the targeted
purge for a cold-cache measurement, then start Locust without another preflight.
Locust itself does not perform hidden preflight requests.

## Run the comparison

After reviewing and authorizing the target and load, use the fixture Locust
command with the reviewed manifest, confirmed origin, Access mode, and desired
user/ramp/duration values. Change report prefixes for every run. The example's
two users and ten seconds are a wiring check, not a capacity recommendation.

| Mode label | Establish this condition externally |
| --- | --- |
| `origin` | Direct origin through the production serving stack |
| `edge-bypass` | Protected Cloudflare hostname with a scoped cache bypass rule |
| `edge-cold` | Same protected hostname after targeted purge of benchmark objects |
| `edge-warm` | Same protected hostname after preload |

Keep workload fingerprints, user counts, spawn rates, durations, load-generator
location, and server/cache state comparable. Do not force bypass with random
queries or request `Cache-Control: no-cache`; that changes the request workload.
Cold runs should include new-frame arrival behavior, not only old shared assets.

Cloudflare needs explicit cache eligibility for Zarr metadata and numeric chunk
paths. Start with origin TTLs; preserve response-changing queries. Exclude
account/export/forecast routes, diagnostics, SSE, and transient missing-object
errors. Verify a warm authenticated HIT remains inaccessible without credentials.
Test a human session too, since its cookies can produce different cache behavior.
Applying rules/policies, purging objects, restarting services, and running live
load are separate operator actions requiring confirmed targets.

## Read results

Locust CSV/HTML includes GET statistics and `SESSION` samples. A SESSION covers
the complete ordered journey, including configured stage pauses and reused
frames, but excludes between-journey think time. It measures HTTP completion,
not visible rendering. The default Locust aggregate mixes GET and SESSION
samples; use their separate rows, not the aggregate, for request/session RPS,
latency, and failure rates. Default headless exit behavior fails on failed samples.

The JSON delivery report counts HTTP requests only, grouped by stable request
name, with status/cache counts, failures, consumed body bytes, observed Age
ranges, and Cloudflare locations. `UNREPORTED` means no recognized cache status, not a cache
miss. Reports omit request URLs, auth headers, response bodies, cookies, and
cached backend request IDs. The fingerprint detects changed workload files.

Use Locust's `--master`/`--worker` options for distributed runs with identical
workloads and per-worker credentials. Each worker writes a PID-suffixed delivery
report; aggregate these separately. The master writes Locust statistics and no
delivery summary. First establish single-generator correctness and avoid
overloading its CPU/network before scaling out.

Monitor origin metrics, proxy response bytes, host egress, API CPU/RAM, disk
activity, and DB pool/query pressure independently. Client body lengths exclude
protocol overhead and may reflect HTTP decompression. Cloudflare headers can
describe revalidation or tiered reuse without a fresh origin transfer; use origin
counters/egress to quantify savings. Establish latency/error objectives before
ramps or soak tests, and report repeated-run variability.

SSE timing, synchronized weather publication arrivals, automated thresholds/
comparison, and an actual-browser decode/render benchmark remain follow-up work.
No CDN speedup or WebNMAP capacity is established by the synthetic fixture.

## Shared weather data with up to 30 users

The first selected origin is `http://localhost:5173`; the planned Cloudflare
hostname is `https://caelumforge.org`. The local origin includes webpack and its
API proxy. Do not treat localhost latency as an internet/CDN prediction.

`prepare-zarr` builds a fixed forecast workload from actual Zarr v2 metadata.
It reads array attributes, including encoding information, enumerates every
chunk required for the selected frames, and writes host-independent relative
URLs. It does not download chunks or select a moving latest cycle automatically.

```sh
python -m tools.load_testing prepare-zarr \
  --source DYNAMICAL_RRFS --cycle 2026121016 --fhrs 1 2 3 \
  --fields composite_reflectivity pressure_msl temperature_2m \
  --host http://localhost:5173 --confirm-target http://localhost:5173 \
  --output .cache/load_testing/rrfs-shared-2026121016.json
python -m tools.load_testing validate-profile settings/load_testing/30_users.yaml
```

Use an available retained cycle when repeating this command; the example is a
frozen December 10 baseline. HAR remains the preferred way to reproduce a
particular browser product's exact request sequence. The metadata-built
workload measures complete selected fields, without claiming a browser trace.
Repeated users share the same URLs, with no cache-busting, and start fresh
journeys every 10–20 seconds. This approximates users loading/switching views;
it does not repeatedly download a loop already playing in browser memory.

After preflight, apply the bounded profile:

```sh
python -m locust \
  -f tools/load_testing/locustfile.py,tools/load_testing/shaped_load.py \
  --workload .cache/load_testing/rrfs-shared-2026121016.json \
  --load-profile settings/load_testing/30_users.yaml \
  --host http://localhost:5173 --confirm-target http://localhost:5173 \
  --delivery-mode origin \
  --delivery-report .cache/load_testing/rrfs-30users-origin-delivery.json \
  --headless --stop-timeout 10 \
  --csv .cache/load_testing/rrfs-30users-origin --csv-full-history \
  --html .cache/load_testing/rrfs-30users-origin.html --only-summary
```

The profile sets user count and duration; omit `--users`, `--spawn-rate`, and
`--run-time` when using it. The maintained profile runs 5 users for 10 seconds,
10 for 10, 20 for 10, and 30 for 20, including ramp time in each stage. Profile
validation rejects counts over 30. Delivery reports include observed spawn
levels and the profile fingerprint. The unshaped runner remains available for
other explicit user counts. Review load-generator and backend utilization before
extending the duration or adding more products.

The [first measured baseline](benchmarks/load-testing-30users-localhost-20261210.json)
completed 2,640 GETs and 80 three-frame journeys without failures. Whole-journey
p95 was approximately 450 ms, with chunk-group p95 of 30–31 ms. These statistics
cover the entire 50-second ramp, with only 20 seconds at 30 users. The generator
and target shared a host, origin caches were warmed by preflight, and no browser
rendering or forecast writes were included.

## Forecast submission bursts

Forecast writes always reach the API/database and are private and uncached.
Cloudflare can reduce competing shared-weather traffic, but cannot offload
draft saving, forecast validation, or submission persistence.

Use distinct users. Reusing one account introduces contention on the same draft
row and optimistic revision, which does not represent 30 independent forecasters.
The burst runner exercises the actual sequence:

1. Verify the authenticated user and assignment/task identities.
2. Read the draft and refuse to overwrite existing work.
3. Save explicit responses with `expectedRevision: 0`, retaining the server's
   returned revision, then validate it.
4. After all participants prepare successfully, release submissions together.
   Each participant gets one unique submission key, persisted in a progress report.
5. Optionally POST the same key again to verify idempotency, then download the
   receipt and verify ownership and the SHA-256 of its canonical payload.

No automatic network retries, draft deletion, account creation, or cleanup occurs
in the burst runner. If preparation fails, it sends no submission burst; already
saved drafts remain. A progress report written before network activity preserves
submission keys, and another checkpoint precedes the burst. Do not rerun against
the same assignment by discarding keys and overwriting participant drafts.

### Disposable API and PostgreSQL

The approved local submission benchmark uses a new PostgreSQL cluster and a
forecast-only FastAPI process, separate from the app at port 5173. Run this in
the **backend** environment, which supplies FastAPI, asyncpg, SQLAlchemy,
cryptography, Shapely/SciPy, and uvicorn:

```sh
conda activate webnmap
python -m tools.load_testing.isolated_forecasts \
  --participants 30 --vertices 128 \
  --postgres-bin /usr/pgsql-17/bin \
  --report .cache/load_testing/forecast-isolated-30users.json
```

The command creates a private `/tmp/webnmap-forecast-load-*` root. PostgreSQL
listens only on that root's private Unix socket; the API uses a new loopback
port. It disables checkout dotenv loading, replaces the database DSN/data/state
roots, and ignores inherited libpq service/connection overrides. It initializes
only migrations 014–017 in the new `webnmap_load_test` database. No operational
database, service, ingest, weather watcher, or Cloudflare configuration is changed.

Thirty synthetic participants use separately signed human application JWTs.
The isolated API uses a generated local key source with the real signature,
claim, account, forecast-router, validation, and SQL storage code. That key
source is installed only in this subprocess; no production authentication code
or Access policy changes. Identity tokens remain in a mode-600 private file
under the temporary root and are not logged or included in benchmark reports.

The synthetic SPC-style package contains three hazard tasks with three nested
probability contours each. `--vertices` sets the number of distinct points per
contour; the closed ring includes one additional repeated point. Increasing
geometry complexity changes validation work and request size, so record it
alongside latency. Shapes are synthetic, with a simple rectangular region;
this is not a claim that every real forecast has the same cost.

After the burst, the command independently checks database counts for drafts,
submissions, distinct users, and submission keys. It terminates the API and
stops its private PostgreSQL instance in `finally`. Temporary data/logs remain
for inspection in the private root; nothing is copied into maintained source
directories. The report records this root. Repeating the command creates a new
cluster and assignment; choose a fresh report filename.

### Existing isolated targets

For a separately confirmed staging deployment, maintain a plan matching its
actual assignment and task UUIDs. The commented
[`forecast_submission.example.yaml`](../settings/load_testing/forecast_submission.example.yaml)
is a schema example, not a package available on the current server.

```sh
python -m tools.load_testing.forecast_burst validate \
  settings/load_testing/forecast_submission.example.yaml
python -m tools.load_testing.forecast_burst run /tmp/forecast-plan.yaml \
  --identities /tmp/private-identities.json \
  --host https://isolated-staging.example.com \
  --confirm-write-target https://isolated-staging.example.com \
  --output .cache/load_testing/staging-forecast-burst.json
```

The private identity inventory has owner-only permissions and this shape:

```json
{
  "version": 1,
  "target_origin": "https://isolated-staging.example.com",
  "auth": "cookie",
  "identities": [
    {"user_id": "ACTUAL_INTERNAL_ACCOUNT_UUID", "token": "PRIVATE_HUMAN_APPLICATION_TOKEN"}
  ]
}
```

Provide exactly as many distinct identities as the plan's participant count,
up to 30. `cookie` sends `CF_Authorization` through Access; `assertion` sends a
human `Cf-Access-Jwt-Assertion` directly to a trusted isolated origin. Each token
must match its real expected internal user UUID. The inventory is bound to the
confirmed target. Credentials require HTTPS except on loopback. Service tokens
cannot stand in for human submission identities. A cookie sent directly to
webpack does not cause Access to create the assertion header, so it cannot
authenticate that direct-origin forecast request by itself.

The submission runner reports per-operation p50/p95/p99, request/error counts,
release skew, and verified receipts. This one-shot burst uses a bounded thread
pool rather than Locust's repeating-user loop. Weather demand remains in Locust.
Separate initial weather and submission runs do not establish behavior under
combined demand. The [combined runner](combined-load-testing.md) adds sustained
weather reads and scheduled write bursts in one isolated API process.

The [first real submission benchmark](benchmarks/forecast-submissions-30users-local-20261210.json)
verified 30/30 receipts, 30 drafts, and exactly 30 immutable submissions from 30
distinct users, including one same-key retry each. Draft-save p95 was about
299 ms, explicit validation p95 185 ms, and submit p95 244 ms. Each participant
sent three tasks with nine total contours and 129 coordinates per closed ring;
the response JSON before normalization was approximately 30 KiB. This was a
single local burst without simultaneous weather load or Cloudflare, using
synthetic geometry and local signing keys. Both disposable services stopped
after the database counts were checked.
