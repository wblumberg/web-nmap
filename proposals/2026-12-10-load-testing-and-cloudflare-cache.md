# Load testing and Cloudflare cache comparison

Status: initial harness, bounded 30-user weather baseline, and disposable
30-user forecast-submission benchmark, and five-minute combined soak implemented
and measured. Cloudflare configuration/comparison remains pending.
See [operator instructions](../docs/load-testing.md).
The [glyph proposal](2026-12-10-map-glyphs-and-skew-t.md) is a separate change.

Measure sustainable weather delivery and quantify how much shared edge caching
reduces origin requests and bandwidth. Use Locust for HTTP demand and a browser
benchmark for decoding, layer preparation, GPU upload, and display latency.

## Existing instrumentation and boundaries

The API exports request counts, response preparation latency, and response size.
It also emits `Server-Timing` and request IDs. Browser Zarr diagnostics record
Cloudflare cache headers, Resource Timing, IndexedDB reuse, and metadata reuse.
The API latency histogram measures through `call_next`, rather than complete
client download. Measure consumed responses in Locust and displayed frames in
the browser. Cached request IDs/timings describe the cache-populating response.

Keep tooling in `tools/load_testing/`, settings in `settings/load_testing/`, and
dependencies in `environments/python/load_testing.yaml`. Tests must not import
the API or discover operational storage/DB settings. Use explicit origins and
GET-only weather workloads; never copy credentials into manifests or reports.

## Repeatable workload

Record actual browser weather sessions, sanitize their HARs, and freeze the
selected source/time/cycle/member/variable URLs. Review the resulting requests
and organize them into ordered stages. Within a stage, request independent
chunks concurrently with a per-user limit. Across stages, preserve dependencies.
An explicitly enabled journey-local cache can model already-loaded data.

Cover these scenarios incrementally:

| Scenario | Main demand |
| --- | --- |
| Map opening | Discovery, metadata, first-frame burst |
| Animation loading | Multiple distinct frames/chunks |
| Multiple products from one model | Shared metadata and overlapping fields |
| Point/profile loops | Range queries and DB-backed responses |
| New publication | Many users requesting a new frame together |
| Mixed browsing | Different regions, fields, cycles, and members |

Do not translate fast playback into a network fetch on every displayed frame.
Loaded playback normally uses browser memory. Derive workload weights, pacing,
and bursts from representative sessions. A separately implemented SSE scenario
must measure connections, event delay, and reconnects rather than ordinary
finite-response latency.

Validate HTTP status, MIME type, JSON structure, and binary size; optionally
compare frozen body hashes. Redirects, login HTML, challenge pages, incomplete
responses, and errors count as failures. Disable redirects and request retries
so failed demand remains visible.

## Cloudflare Access

Authorize a dedicated service token with a Service Auth policy, retaining the
existing email/PIN Allow policy for people. Send `CF-Access-Client-Id` and
`CF-Access-Client-Secret` from environment variables on HTTPS requests. Scope
the credential to the intended test application or weather paths. Service
tokens do not satisfy WebNMAP's human-account verifier; keep account/export and
forecast-writing tests separate.

Before load, check a small request set for successful data responses and verify
that an unauthenticated client remains denied after a weather object is warm.
Compare a human session and service-token request against the same object to
detect different cache behavior. Avoid disabling Access to run the benchmark.

## Comparison matrix

| Mode | Path | Purpose |
| --- | --- | --- |
| `origin` | Direct production serving stack | Origin capacity baseline |
| `edge-bypass` | Cloudflare/Tunnel with scoped cache bypass | Uncached edge path |
| `edge-cold` | Cloudflare/Tunnel after controlled targeted purge | Fill/miss and arrival burst |
| `edge-warm` | Same edge path after preload | Shared repeat-demand savings |

Mode names in the harness are labels, not cache configuration. Use the same
manifest and load shape. Compare bypass versus warm to isolate caching, and
report geographic/network differences separately. Keep origin filesystem and
application cache state controlled or documented. A cold CDN does not imply a
cold disk or cold API process.

Zarr metadata and numeric chunk paths require explicit cache eligibility rules;
origin `public, max-age` headers alone do not establish that Cloudflare caches
these paths. Start by respecting existing five-minute metadata and one-hour
chunk TTLs. Allowlist shared weather routes, bypass personal routes, diagnostics,
and SSE, and avoid caching transient publication errors. Preserve all query
parameters affecting bytes or data selection. Use revision-aware URLs before
extending TTLs on reprocessed data.

Preflight requests warm caches. For a cold run, preflight first, then purge only
the benchmark objects/hostname and start the run without another preflight.
Do not simulate cold cache with random query parameters or an HTTP no-cache
header. Establish actual HIT/MISS/BYPASS outcomes and inspect effective Access
and cache rules before treating results as a CDN comparison.

## Measurement and acceptance

Report HTTP and complete-journey p50/p95/p99, successful frames/sessions per
second, errors/timeouts, observed cache status, body bytes, and serving locations.
Collect origin request counters, proxy response bytes, host network egress,
API CPU/RAM, storage activity, DB pool/query pressure, and generator utilization.
Client body lengths are not exact wire bandwidth. Locust does not execute JS,
decode compressed weather grids, or render charts.

Define error-rate and complete-frame latency objectives before increasing load.
Run a staged ramp, sustained soak, and synchronized new-frame burst, with
explicit duration and resource limits. Repeat equivalent runs and summarize
variance. Add other generator regions after the first comparison is reliable.
Quantify origin reduction at equal offered work, using origin counters/egress,
rather than assuming every MISS reaches the origin or summing cached headers.

## Delivery stages

1. Implement offline validation/HAR extraction, bounded Locust journeys,
   response validation, environment-based service-token support, and delivery
   summaries. Include a disposable loopback fixture and tests.
2. Capture reviewed weather manifests and confirm an isolated or operational
   benchmark target and load limits. Run the origin baseline.
3. Review/apply scoped Access and cache configuration with explicit operational
   approval; verify admission and cache correctness, then run the matrix.
4. Add synchronized arrivals/SSE, distributed load, automated comparison and
   thresholds, and a browser rendering benchmark as measured needs require.

The first stage is implemented in this change. HAR extraction intentionally
starts sequentially; it does not infer browser dependencies or parallelism.
Locust can run distributed workers; each worker writes its own delivery summary.
The initial harness does not aggregate those summaries automatically or manage
Cloudflare policies/purges.

## Thirty-user baseline and forecast submissions

The expected peak is approximately 30 simultaneous users, with overlapping
weather requests and potentially synchronized forecast submissions. The selected
initial origin is `http://localhost:5173` through webpack. The intended future
Cloudflare hostname is `https://caelumforge.org`.

A maintained 50-second profile ramps through 5, 10, 20, and 30 users. A metadata
builder can freeze complete Zarr v2 model frames, including array attributes and
all chunk coordinates. The first workload uses three RRFS fields at three
forecast hours, shared across every participant, with 10–20 seconds between
fresh journeys. The [measured weather baseline](../docs/benchmarks/load-testing-30users-localhost-20261210.json)
completed 2,640 HTTP requests and 80 journeys without failures. Whole-journey
p95 was approximately 450 ms across the full ramp; only 20 seconds were at 30
users. It is a local, warm-origin HTTP measurement, excluding browser rendering.

Forecast traffic uses a separate one-shot burst runner. It checks distinct
human identities, refuses to overwrite existing drafts, saves and validates
explicit task responses, then synchronizes submissions after every participant
is ready. Unique per-participant submission keys are checkpointed before writes.
Deliberate same-key retries must return the original receipt. Downloads must
match the participant and their canonical payload checksum. Personal responses
must remain private and uncached. The weather replay/HAR path remains GET-only.

With approval, a disposable PostgreSQL cluster and forecast-only API were created
under a private temporary root. Only account/forecast migrations 014–017 were
applied there. Thirty local signed human JWTs exercised real signature/claim
validation, account resolution, forecast geometry validation, and SQL storage.
The [submission benchmark](../docs/benchmarks/forecast-submissions-30users-local-20261210.json)
verified 30 receipts and exactly 30 database submissions from 30 users after
idempotency retries. Submission p95 was approximately 244 ms for a synthetic
three-task, nine-contour package. Both disposable services were stopped; the
existing app/database and Cloudflare configuration were unchanged.

Shared edge caching can reduce competing weather reads, but draft saving,
forecast validity checks, and submission writes still execute at the origin.
The [combined soak](../docs/benchmarks/combined-30users-5min-local-20261210.json)
subsequently held 30 weather users for five minutes after a thirty-second ramp,
with three 30-user forecast bursts in the same API process. It completed 21,252
weather GETs, 644 three-frame journeys, and 90 verified submissions without
failures. Weather GET p95 rose from 5.834 ms outside forecast workflows to
54.886 ms during them; submission p95 was 253–267 ms across rounds. The workflow
overlap sample covers 132 GETs and four journeys, so its tail estimates are small.
Private database counts confirmed 90 submissions, 90 unique keys, and 30 users
across three packages. Disposable services stopped after the run.

The combined runner captures a fixed snapshot through the selected weather API,
preserves compressed field bytes in native time=1 Zarr fixtures, and serves them
through the canonical forecast chunk route beside forecast submissions. Its
test source adapter replaces live inventory resolution. It records sanitized
request timings, process resource samples, and per-round weather overlap. See
the [combined guide](../docs/combined-load-testing.md) and
[PIN-safe Cloudflare setup](../docs/cloudflare-load-testing.md).

Next, vary geometry/payload complexity and compare equivalent weather workloads
through Cloudflare. These local, warm-snapshot results omit webpack, the full
API middleware/watchers, browser rendering, and CDN/network effects; they do
not establish full deployment capacity or CDN savings.

Rollout requires a confirmed target, representative frozen requests, agreed
rate/duration, private credentials, and monitoring. Use separate data/state/spool
roots and a separate database for experiments; review absolute source paths.
Rollback stops the generators and restores any reviewed temporary edge rules,
then revokes the test token. No ingest, migration, retention, service restart,
cache purge, or Cloudflare setting change is performed by the tooling.

## References

- [Locust tasks and HTTP clients](https://docs.locust.io/en/stable/writing-a-locustfile.html)
- [Fast HTTP client and bounded concurrency](https://docs.locust.io/en/stable/increase-performance.html)
- [Cloudflare service tokens](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/)
- [Default cache eligibility](https://developers.cloudflare.com/cache/concepts/default-cache-behavior/)
- [Cloudflare cache response statuses](https://developers.cloudflare.com/cache/concepts/cache-responses/)
