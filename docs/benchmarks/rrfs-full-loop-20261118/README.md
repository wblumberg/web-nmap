# Full rendered-loop comparison, 18 November 2026

Same production RRFS fetch/decode/product/layer pipeline, cycle `2026111618`,
F000–F084, native 1799×1059 grid, 500 hPa height/temperature/grid-relative winds
and RH. Actual catalog flags: worker decoding, native dtype preservation, no
decoded-field cache or IndexedDB chunk cache. All five fields were required
on every frame. Actual MapLibre 5.1.0, Firefox 153.6, zoom 4, maximum zoom 7.

| Measurement | Packed | Upstream |
|---|---:|---:|
| Last line/text collection ready | 25.045 s | 27.418 s |
| Stream callback pipeline returned | 25.047 s | 27.416 s |
| Sum of additional-frame preparation waits | 18.358 s | 22.156 s |
| Median additional-frame preparation | 180.5 ms | 180.0 ms |
| Median fetched/decoded frame delivery | 263 ms | 250 ms |
| Resident frames / completed collections | 85 / 340 | 85 / 340 |
| Captured errors | 0 | 0 |

First, middle and last frame render checks returned GL error 0 in both runs.
The frame-preparation sum covers the 84 additional frames; it excludes the
initial bootstrap. Fetching/decoding overlaps preparation, so summing decode
and preparation times is invalid. Neither readiness measure waits for GPU
completion across all 85 inactive frames; the three post-load selected-frame
checks explicitly finish GL work.

Packed contour medians: 65 ms kernel invocation, 160 ms worker round trip
(including input copies, queueing and delivery), and 3 ms reconstruction plus
coordinate transformation. Per-component setup medians were about 165–176 ms
for contours, 140 ms for barbs, and 33 ms for RH fill. These phases overlap;
do not add the component medians. Lines/text collection construction itself
had median elapsed times of 25/1 ms in the packed run.

This pair improved readiness by 2.37 s, roughly 9%, **not** the roughly one-third
synthetic-stage improvement. It supports keeping the handoff improvement but
does not establish a reliable speedup distribution from one pair. Sequential
frame readiness and other pipeline work remain material. The kernel invocation
alone does not explain the measured loop duration.

Scope and limitations: this is a standalone measurement entry importing the
production pipeline and products. It excludes Layer Manager matching, basemap
tiles, and initial source/grid discovery. Glyphs use locally served fonts.
An isolated graphics-enabled Firefox window was used after headless rendering
failed. The profile forced WebGL and layer readback; the renderer string was
privacy-masked as Intel HD Graphics. OS caches, other processes and browser
load were not controlled. Packed ran first, upstream second. These totals
should not be treated as reproducing the user's approximately 18-second load.
The initial failed runs with MapLibre's default maxZoom 22 were excluded;
production uses maxZoom 7, which substantially changes barb thinning.

Raw reports and summary are alongside this file. No source forecast data was
changed. The reproducible entry/config are `frontend/scripts/rrfs-full-loop.*`.

For the representative user-browser capture: reload the frontend, open Map
Diagnostics, **Clear history**, load the usual RRFS loop once, wait until it
has fully drawn plus two seconds, then **Export JSON**. Keep the diagnostics
sampling unpaused. Record pressure level, cycle, frame count, approximate
observed duration, browser, and whether this was the first load after reload.
The export now retains 2,000 events and records actual collection completion.
