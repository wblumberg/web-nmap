# User-browser RRFS load, 18 November 2026

Input: `web-nmap-diagnostics-2026-11-18T19-50-14-668Z.json`.
Cycle 2026111618, F000–F084, 500 hPa height/temperature/grid-relative winds/RH.
Native 1799×1059 grid. Packed contours were active.

## Finding

The full observed load is **17.259 seconds**. Final line/text completion was
17.251 seconds after map-load-start, eight milliseconds before map-load-complete.
This is a complete capture: 85 decoded frames, 85 frame additions, 170 contour
results, and 340 renderer collections. No worker fallback or renderer-error
events were recorded. The original approximately 18-second observation is
reproduced in the user's actual browser.

**Serial frame preparation remains the dominant measured wait.** The 84
additional-frame `durationMs` values sum to 13.174 seconds, approximately 76%
of load wall time. Their setup portion sums to 13.111 seconds; constructing
the product definitions takes only 63 milliseconds in total. The initial
bootstrap is separate and does not await all initial GPU/collection work.

The remaining 4.085 seconds is not all fetching: it includes initial setup,
request waits, browser yields, and scheduling between sequential preparations.
41 of 84 additional frames had decoded by the preceding frame's completion.
For the other frames, summing positive differences between decode-ready and
preceding-preparation completion gives 3.100 seconds. That is a scheduling
indicator, **not** an isolated fetch-time measurement: browser yields and
main-thread delivery can overlap those intervals.

## Per-component elapsed medians

| Measurement | Median |
|---|---:|
| Additional frame preparation | 152 ms |
| Height contour setup | 147.5 ms |
| Temperature contour setup | 139 ms |
| Wind-barb setup | 108 ms |
| RH fill setup | 38 ms |
| Packed contour worker round trip | 129 ms |
| Packed native/binding invocation | 69 ms |
| Unpack and geographic transformation | 3 ms |
| Line collection creation | 26 ms |
| Text collection creation | 1 ms |

These medians describe overlapping work and **must not be added**. The kernel
invocation excludes automatic contour-level discovery. Worker round trip also
includes input cloning, worker queueing/startup, level discovery, and result
delivery. Subtracting medians does not partition the remaining 60 milliseconds
into those causes. Label setup returning early is why collection completions
are separately recorded. Collection creation is not a GPU execution timer.

## Fetching and decoding

All 85 frames used decoder workers; all 425 chunk requests returned HTTP 200.
The chunks contained 470.17 MiB of compressed response bodies, with no IndexedDB
hits. Median chunk header arrival was 4 ms, body reading 32 ms, and total
request/body elapsed time 40 ms. Those times overlap across requests and can
include worker scheduling, so summing them is not a wall-time allocation.

Median complete fetched/decoded frame delivery was 195 ms; median worker
duration was 145 ms. Decode-worker pool queueing was essentially zero. Median
worker-to-main message delivery was 12 ms, with p95 61 ms. Field construction,
cache insertion, and typed-array reconstruction are negligible in these events.
The five variables already use native Float16 storage/output. Their individual
conversion medians were 1–2 ms; further Float16 conversion changes are not the
primary remedy for this capture.

There were 5,062,475 contour vertices in 73,704 paths across the loop. The
packed representation removes the expensive previous boundary behavior, but
native contour computation and downstream rendering still run for each frame.

## Next implementation target

### Follow-up: bounded look-ahead user capture

`web-nmap-diagnostics-2026-11-18T20-08-41-416Z.json` confirms the two-frame
window was enabled: `preparationConcurrency: 2`, with 84 additional frames using
staged preparation. Same source, cycle, 500-hPa product and F000–F084 keys;
both captures fetched 85 frames with zero decoded-cache hits and completed all
170 contour results and 340 line/text collections without captured errors.

| Endpoint | Serial | Two-frame look-ahead |
|---|---:|---:|
| Map load complete | 17.259 s | 15.348 s |
| Final renderer collection complete, relative to load start | 17.251 s | 15.354 s |

The observed load reduction is **1.911 seconds, 11.1%**. Final renderer readiness
improved by 1.897 seconds, 11.0%, so the improvement is not an early completion
marker artifact. This is one before/after pair, not a repeated controlled trial.

Native packed contour invocation remains essentially unchanged: median 69 ms
before and 68 ms after. Worker round-trip median increased from 129 to 167 ms;
frame setup median increased from 151.5 to 203 ms; fetched/decoded frame delivery
median increased from 195 to 221 ms. Publication wait median was 0 ms, p95 1 ms.
Overlapping more work improved total throughput despite longer individual waits;
the larger waits are consistent with contention/queueing, but the export cannot
isolate that remainder into a pure queue-time measurement. Summing the new
overlapping frame durations as wall time would be incorrect.

The bounded overlap is beneficial in this capture, but it does not remove the
remaining native contour and renderer throughput limits or reach 2–3 seconds.

### Three- and four-frame user comparisons

The next exports confirm actual configured windows of three
(`20-14-39-576Z`) and four (`20-15-21-920Z`). Both used the same cycle, product
and 85 forecast hours. Each fetched 425 successful chunks totaling 493,013,822
bytes and produced 73,704 paths / 5,062,475 vertices and 340 completed renderer
collections. No error or worker fallback events were captured. These counts
establish matching workload sizes, not bitwise geometry equivalence.

| Preparation window | Load complete | Final renderer collection ready |
|---|---:|---:|
| Serial baseline | 17.259 s | 17.251 s |
| 2 | 15.348 s | 15.354 s |
| 3 | 16.470 s | 16.479 s |
| 4 | 14.999 s | 15.002 s |

Four was fastest in these captures, but only 0.349 s (2.3%) faster than two.
Three was 1.122 s (7.3%) slower than two. Relative to the original serial
capture, four saved 2.260 s (13.1%). Each setting has one capture, so the small
four-versus-two difference is not established as a reliable improvement.

Native contour invocation median stayed about 68–71 ms for all three parallel
windows. Worker round-trip medians were 167 / 167 / 184.5 ms for windows
2 / 3 / 4, while frame-setup medians were 203 / 203 / 222 ms. Larger windows
did not make individual operations faster. More overlap offsets some of the
longer waits, consistent with diminishing returns from contention and queueing.
Do not sum overlapping setup durations to derive load wall time.

Decision: retain two as the default; four remains an optional setting for this
user's workload. There is no evidence here supporting raising the cap further
as the route to a 2–3-second load. The next substantive target remains reducing
the per-load contour/renderer work, rather than expanding look-ahead again.

### Twelve-kilometre contour-smoothing result

Capture `web-nmap-diagnostics-2026-11-18T20-36-36-861Z.json` confirms 12 km
requested FWHM (six binomial passes, effective 12.24 km), WASM filtering on all
170 height/temperature contour calls, and four-frame preparation. Same source,
cycle, frame keys and 425 chunk bodies totaling 493,013,822 bytes as the previous
four-frame run. All 85 frames and 340 collections completed with no error or
fallback events.

| Measurement | Four-frame unsmoothed | Four-frame smoothed |
|---|---:|---:|
| Map load complete | 14.999 s | 23.281 s |
| Final collection ready | 15.002 s | 23.315 s |
| Contour paths | 73,704 | 14,557 |
| Contour vertices | 5,062,475 | 3,590,404 |
| Median native contour invocation | 69 ms | 71 ms |
| Median worker round trip | 184.5 ms | 938.5 ms |
| Median smoothing call | — | 179 ms |

The measured load was 8.282 seconds (55.2%) slower despite 29.1% fewer vertices
and 80.2% fewer paths. The filter's 170 durations sum to 27.466 worker-seconds,
overlapping across workers; that sum is not added to wall time. Native contour
invocation did not become materially faster. Fewer output vertices do not remove
the full-grid scanning work. Filter work and associated waiting dominate the
new worker round trips; the experiment did not produce a speed improvement.

For faster loading, restore unsmoothed contours with
`localStorage.setItem('webnmap.rrfs500ContourFwhmKm', '0')` and reload. Retaining
the smoothed appearance without repeating this cost on each load requires
preprocessing/cache at publication, or a substantially faster filtering path.
Publishing smoothed packed contour sidecars would also remove the per-load
native contour calculation. This capture does not establish that another filter
or smoothing width would be faster; do not infer a benefit from vertex count
alone. The raw fields and sampling remained unchanged in this experiment.

### Original implementation recommendation

Replace the one-frame-at-a-time preparation dependency with a **bounded
look-ahead preparation stage**, initially two frames, while committing frame
keys in requested order and enforcing existing count/byte/GPU limits. This
must overlap contour and geometry preparation, not merely issue more chunk
requests. It must preserve shared line/label results and propagate cancellation
and errors. Unbounded Promise.all across 85 native frames would add memory and
main-thread pressure without providing a controlled solution.

This is a throughput change, not a promise of a particular speedup. At roughly
152 ms median sequential preparation, the current architecture cannot reach
2–3 seconds for 85 frames. If bounded overlap remains insufficient, publishing
or caching reusable contour geometry is the next architectural remedy; changing
chunk compression alone leaves the dominant work intact.

## Diagnostic limitation

The snapshots report 85 timeline frames but zero retained layers/resources.
Those memory counters are unavailable/incomplete here, not evidence of zero
resident memory. Backend snapshots cover one sampled process and only the
last 100 request records; they cannot characterize the entire API load. The
client event timeline is complete and supports the timing conclusions above.
