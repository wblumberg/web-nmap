# Map glyphs and Skew-T rendering

Status: renderer and synthetic prototype implemented. See
[prototype instructions](../frontend/prototypes/README.md). Source integration
and advanced thermodynamic overlays remain deferred. This implementation adds
no backend sources or main-application products.

Extend `autumnplot-gl-extensions` with small charts anchored to map locations.
Build Skew-T glyphs first, then reuse their rendering facilities for vertical
profiles and pie charts. Keep scientific data preparation in WebNMAP adapters
and pipelines, and plotting in the extension package.

## Existing implementation

[`vad.js`](../frontend/src/domain/dataProducts/vad.js) converts VAD observations
into upstream `RawProfileField` objects and renders `Hodographs`. In pinned
autumnplot-gl 4.1.1, hodographs combine a shared canvas background texture with
polylines whose vertices have pixel offsets from geographic anchors.

The extension package already contains geometry batching, renderer lifecycle
support, and `MultiPlotLayer`. Reuse those facilities where their contracts fit.
The existing polygon renderer uses geographic coordinates; screen-sized pie
sectors need an offset triangle renderer. Do not force thermodynamic or category
data into the wind-specific profile structure.

## Rendering components

Add components under `frontend/external/autumnplot-gl-extensions/src/`:

| Component | Responsibility |
| --- | --- |
| `GlyphCollection` | Geographic anchors, screen offsets, visibility, clipping, batching, resource ownership |
| `SkewTGlyphs` | Log-pressure and skew-temperature transforms, background, temperature/dewpoint traces |
| `VerticalProfileGlyphs` | One or more variables against pressure or height |
| `PieGlyphs` | Sectors for nonnegative categorical contributions |
| Shared background resources | Reuse axes/backgrounds across glyphs and frames |

Components implement the normal `PlotComponent` interface and work through
existing `PlotLayer` and `MultiPlotLayer` orchestration. Proposed usage:

```js
const glyphs = new SkewTGlyphs(profiles, {
    width_px: 120,
    height_px: 160,
    pressure_range_hpa: [1050, 100],
    temperature_range_c: [-50, 50],
    minimum_spacing_px: 150,
});
const layer = new apgl.PlotLayer('sounding_glyphs', glyphs);
```

Use stable thinning and viewport culling with room for labels. Charts remain
upright and maintain consistent screen dimensions during pan, zoom, bearing,
and pitch changes. Batch by material/style rather than allocate a map layer or
canvas texture for every station. Clip traces in glyph-local coordinates.
Picking opens a larger chart with labels and full station/time/cycle/member
metadata. Preserve world wrapping and projection behavior supported by the
existing renderer.

Make async readiness and ownership explicit: cancel or release late resources,
dispose buffers/textures on replacement or eviction, and share immutable
background resources with reference-counted ownership.

## Data and scientific behavior

Each thermodynamic profile provides longitude, latitude, pressure in hPa,
temperature and dewpoint in degrees Celsius, and source/time identity. Optional
height and earth-relative wind components support later barbs and coloring.
Adapters convert units before plotting. Preserve array alignment and missing
levels; temperature and dewpoint gaps are independent. Reject invalid pressure,
define sorting and duplicate-level handling, mask below-ground model levels,
and avoid extrapolation through absent layers.

Use common axis ranges across glyphs for comparison. The first version displays
isobars, skewed isotherms, and temperature/dewpoint traces. Add dry/moist adiabats,
mixing-ratio lines, parcel traces, and buoyancy shading separately, with validated
thermodynamic calculations and explicit parcel assumptions. Do not calculate
CAPE or other scientific diagnostics in drawing shaders.

For pies, reject negative/nonfinite contributions, define whether inputs are
amounts or normalized fractions, and omit all-zero pies. Vertical profiles must
declare pressure versus height and AGL versus MSL explicitly.

## Thermodynamic source integration

VAD supplies winds and cannot populate a Skew-T. Renderer development starts
with small synthetic profiles, followed by one real thermodynamic source.

Observed soundings can reuse the existing profiles table, `ProfileDBSource`,
and `/api/v1/db-profiles/{source_id}` response contract. A new source still needs
its ingest implementation, catalog registration, and matching browser product.
Keep database work in `backend/data_access/postgres/`.

For models, publish sampled vertical columns for a station network or regular
lattice. Preserve cycle, forecast hour, member, valid time, vertical coordinate,
units, and revision. Avoid downloading every full horizontal grid at every
vertical level just to draw sparse glyphs. Retain sufficient vertical resolution
for inversions and moisture layers, and load a detailed selected profile on
demand. Determine the source's actual archived fields before specifying its
storage/API extension; existing display grids are not evidence of complete
soundings.

## Implementation and acceptance

1. Build the common anchor/offset renderer and synthetic profile adapter.
2. Add minimal Skew-T backgrounds, independent traces, clipping, and picking.
3. Integrate one source through existing catalog/product boundaries.
4. Add vertical profiles and pies, then advanced sounding overlays.

Regression tests cover pressure transforms, unit conversion, missing values,
duplicates, clipping, and zero/invalid pies. Compare known sounding coordinates
and appearance with [MetPy SkewT](https://unidata.github.io/MetPy/latest/api/generated/metpy.plots.SkewT.html).
Browser checks cover bearing, pitch, high-DPI displays, overlapping glyphs,
projection/world wrapping, and frame replacement/removal. Benchmark increasing
glyph/level counts and repeated playback, reporting CPU preparation, draw calls,
GPU upload, frame time, and retained memory. Run focused Vitest tests and
`cd frontend && npm run build` after implementation.

Ship as an opt-in product initially. No archive regeneration is required for the
renderer alone; source publication may require separate backfill and deployment.
Confirm operational targets before execution. Roll back by disabling the product
and reverting its source registration/deployment together when applicable.
