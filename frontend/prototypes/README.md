# Browser prototypes

Maintained prototype pages live here. Their webpack builds go into ignored
subdirectories of `frontend/public/prototypes/`, which the existing WebNMAP
development server serves directly. No API source, ingest, or server restart
is needed. These pages are independent of the main application bundle.

## Map glyphs

From `frontend/`, with the WebNMAP Node environment active:

```sh
npm run prototype:glyphs
```

Open **http://127.0.0.1:5173/prototypes/glyphs/**. For edit/rebuild cycles:

```sh
npm run prototype:glyphs -- --watch
```

Refresh the page after rebuilding; the dev server intentionally does not watch
static files. The demo uses the application's existing local basemap assets and
its pinned MapLibre CDN script. All weather values, identities, and timestamps
are synthetic. It makes no weather API or catalog requests.

Choose Skew-T, pressure profiles, height profiles, or pies. Size, spacing,
station count, and time are adjustable. Click a glyph for an expanded chart
with axes and source/time/cycle/member metadata. Play replaces the resident
frame every 750 ms. Hide releases its GPU resources. Tilt/rotate, Dateline,
and the projection selector exercise screen sizing and geographic placement.

Skew-Ts show isobars, isotherms, temperature, and dewpoint; they do not compute
thermodynamic diagnostics. The analytic examples include inversions, moisture
contrasts, independent missing traces, and below-ground levels. Pies show
four invented category amounts. Height profiles show synthetic wind speed
against meters AGL; these are separate from real VAD observations.

The panel reports CPU geometry preparation, GPU setup, layout, draw calls,
and estimated buffer/texture bytes. These are developer measurements, not
GPU completion times or a browser heap measurement. Hidden glyphs stay in
compact batched geometry; the shader suppresses their triangles. Preparation
and retained memory therefore scale with input count, even when thinning
leaves only a few visible charts.

## Renderer API and input contract

The reusable implementation lives in `external/autumnplot-gl-extensions/src/`,
exported by `autumnplot-gl-extensions`:

```js
import {SkewTGlyphs, GlyphPlotLayer} from 'autumnplot-gl-extensions';

const charts = new SkewTGlyphs([{
    id: 'example-profile',
    coord: {lon: -97.44, lat: 35.22},
    pressure_hpa: [1000, 900, 800, 700],
    temperature_c: [28, 18, null, 2],
    dewpoint_c: [22, 12, 4, -5],
    surface_pressure_hpa: 985,
    metadata: {source: 'synthetic', valid_time: '2026-12-10T00:00:00Z'},
}], {width_px: 120, height_px: 160, minimum_spacing_px: 150});
map.addLayer(new GlyphPlotLayer('example-glyphs', charts));
map.on('click', event => console.log(charts.queryPoint(event.point)));
```

All glyphs need stable unique `id` values and `coord: {lon, lat}`. Charts use
common axes in CSS pixels and stay upright. WebGL2 is required. Geometry uses
one immutable shared background buffer and program per chart style/context,
one trace buffer per component, and a compact texture of projected anchors.
Normal views use two draw calls (pies use one), independent of station count.
Repeated Mercator worlds add trace passes, reusing the same geometry. Globe
horizon culling uses the same MapLibre 5.1 transform check as its markers.

`GlyphPlotLayer` extends the normal upstream `PlotLayer` with disposal on
`map.removeLayer`. Plain `PlotLayer` renders glyphs, but its upstream removal
hook does not dispose components; call `charts.dispose()` explicitly if using
it. The extension's existing `MultiPlotLayer` owns staging, frame replacement,
and disposal automatically; the prototype uses that path. Glyph GPU preparation
has no asynchronous texture/font/network dependencies.

Skew-T arrays must align and pressure must be finite and positive. Rows sort by
descending pressure; the first entire input row at a duplicate level wins.
Missing temperature/dewpoint values break only their own trace. Levels below
`surface_pressure_hpa` are masked. Pressure gaps over `max_pressure_gap_hpa`
(default 200 hPa) break both traces. No values are extrapolated. The WebNMAP
adapter `src/domain/glyphProfiles.js` converts Pa/hPa and K/°C before plotting.

`VerticalProfileGlyphs` requires `coordinate: 'pressure'` plus
`pressure_range_hpa: [bottom, top]`, or `coordinate: 'height'` plus
`height_range_m: [bottom, top]` and `height_reference: 'AGL' | 'MSL'`. Height
records declare the same reference and provide aligned `height_m` arrays.
Supply `value_range: [min, max]` and
`series: [{key, label, units, color}]`. Series share the numeric range.
`max_vertical_gap` defaults to 200 hPa or 2,000 m, respectively.

`PieGlyphs` takes `values` arrays of nonnegative finite contributions,
`diameter_px`, and optional `colors`. `mode: 'amounts'` normalizes amounts;
`mode: 'fractions'` requires a sum of one within 1e-6. All-zero pies are omitted.
Negative and nonfinite contributions are rejected. Picking uses circular bounds.

Focused checks, from `frontend/`:

```sh
npm test -- src/__tests__/mapGlyphs.test.js src/__tests__/multiPlotExtension.test.js
npm run prototype:glyphs
npm run build
```

An optional real Firefox/WebGL check exercises every chart, picking, high DPI,
bearing/pitch, globe, repeated worlds, resize, frame replacement, and removal.
It also measures 12 displayed replacements at each of 24/120/500/1,000 stations:

```sh
python prototypes/glyphs/browser_check.py --geckodriver /path/to/geckodriver
```

Firefox must be on `PATH` (or pass `--firefox`). Screenshots and JSON diagnostics
go to `/tmp/webnmap-glyph-check/` by default; `--output` and `--url` override
those locations. Timings depend on browser, hardware, and render scheduling.

The prototype build is generated output and should not be committed. Remove
`frontend/public/prototypes/glyphs/` to stop serving it; renderer code does not
add products to the main selector or register backend sources.
