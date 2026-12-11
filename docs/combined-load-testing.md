# Combined weather and forecast submission soak

The combined benchmark serves a fixed weather snapshot and real forecast
submission routes in one disposable API process. A private PostgreSQL cluster
holds synthetic accounts, drafts, and immutable submissions. It avoids writing
to the development app's database or running its weather watchers and ingest.

For public edge authentication and caching, use the separate
[Cloudflare comparison procedure](cloudflare-load-testing.md).

## Run a bounded soak

Use the backend environment for the supervisor/API and the separate Locust
environment for weather clients. Prepare a fixed forecast manifest first; see
the [weather workload instructions](load-testing.md#shared-weather-data-with-up-to-30-users).

```sh
conda activate webnmap
python -m tools.load_testing.isolated_forecasts \
  --participants 30 --vertices 128 \
  --weather-workload .cache/load_testing/rrfs-shared-2026121016.json \
  --weather-origin http://localhost:5173 \
  --confirm-weather-origin http://localhost:5173 \
  --load-python /path/to/webnmap-load-testing/bin/python \
  --load-profile settings/load_testing/30_users_soak.yaml \
  --burst-at 60 150 240 \
  --report .cache/load_testing/combined-30users-5min.json
```

The maintained profile ramps through 5, 10, and 20 users for ten seconds each,
then holds 30 weather users for 300 seconds. At elapsed 60, 150, and 240 seconds,
the same 30 synthetic participants prepare and submit forecasts. Each round has
a fresh assignment, so existing draft revisions are preserved. The write driver
models foreground submissions alongside those participants' background weather
requests; it does not represent 30 additional people.

Select a currently retained model cycle if the example has expired. The read
origin receives one snapshot-copy pass before the soak. All sustained reads and
forecast writes then target the new loopback API, which does not involve webpack
or Cloudflare. Use a new report filename for each run.

## Weather fidelity and isolation

Snapshot capture accepts fixed forecast Zarr URLs, with no arbitrary endpoint
or query selection. It copies response bodies into a private temporary root.
Virtual 2-D field metadata gets a singleton time dimension and a one-value
forecast-hour coordinate. Compressed field chunks are preserved byte for byte;
they are not decoded or recompressed. A temporary source adapter resolves only
those captured frames.

The isolated API mounts the canonical `zarr_proxy` routes next to the real
forecast router. Preflight compares every delivered response's SHA-256 with
the captured bytes and checks the API PID header. Requests therefore exercise
the real forecast chunk delivery, authentication/claim verification, account
resolution, geometry validation, and forecast SQL storage in one process.
Live inventory lookup is replaced by the fixed snapshot adapter.

PostgreSQL uses only a private Unix socket, and the API binds a new loopback
port. Account/forecast migrations apply only to that new database. Local JWT
keys and synthetic identities belong only to this API subprocess. The command
stops the API, load generator, and PostgreSQL instance on completion or an
interrupt; private temporary files remain available for inspection.

## Results and interpretation

The combined report includes:

- Weather request counts, errors, consumed body bytes, and observed user levels.
- Separate raw request and complete-journey latency percentiles, split by
  whether requests overlap a forecast workflow.
- Per-round draft/save/validation/submission timing and verified receipts.
- Weather-request counts observed during each complete forecast workflow.
- Sampled API RSS and CPU time, plus independent final database counts.
- Paths to CSV/HTML, sanitized timing samples, resource samples, and snapshot
  checksums under the private temporary root.

Timing samples contain request type, configured statistics name, start time,
duration, response size, and failure flag. They omit URLs, credentials, headers,
and response bodies. `--request-samples` also enables this output for standalone
Locust runs. GET and SESSION statistics remain separate.

Overlap windows cover draft preparation through receipt verification, including
the submission and deliberate idempotency retry. A count of zero means a
workflow fell between weather-request bursts, even though weather users remained
active. The report does not claim every write overlapped a weather transfer.
Per-process RAM is sampled once per supervisor loop, with gaps while a forecast
burst runs; its recorded maximum may miss shorter peaks. CPU seconds cover the
observed process lifetime interval rather than independent database CPU.

Run regression tests before measuring, and avoid concurrent fixture tests or
other benchmark jobs on the same host. Preserve workload/profile fingerprints,
geometry complexity, and cache state between comparisons. These are local HTTP
measurements with synthetic contours and warm snapshot files; they do not include
browser decoding/rendering, internet latency, live watchers, or the CDN.

## December 10 measured run

The [clean five-minute result](benchmarks/combined-30users-5min-local-20261210.json)
held 30 weather users after the thirty-second ramp and completed all three
30-user submission bursts. No regression fixtures ran alongside the measured
run. The earlier run that overlapped fixture checks was discarded.

| Measurement | Result |
| --- | --- |
| Weather requests | 21,252; zero failures |
| Complete three-frame journeys | 644; zero failures |
| Verified forecast receipts | 90; exactly 90 database submissions |
| Distinct users and packages | 30 users, three packages |
| Weather GET p95 outside forecast workflows | 5.834 ms |
| Weather GET p95 during forecast workflows | 54.886 ms |
| Submission p95 by round | 266.898, 253.034, 263.660 ms |
| Weather requests overlapping each workflow | 33, 33, 66 |
| Sampled maximum API RSS | About 181 MiB |

All same-key retries returned the existing receipt; independent SQL counts
confirmed 90 distinct submission keys. Weather traffic and writes reached the
same API process. The load generator, API, and private PostgreSQL instance
stopped after validation.

The tested workload remained responsive, with a measurable increase in weather
latency during forecast work. Only 132 GETs and four complete journeys overlapped
those short workflows, so their tail latencies have small samples. These results
do not quantify CDN savings or prove capacity for larger forecasts or the full
production serving stack.
