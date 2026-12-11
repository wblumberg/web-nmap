# autumnplot-gl-extensions

This package keeps WebNMAP-specific drawing code separate from upstream
autumnplot-gl. It targets the pinned npm release 4.1.1; the geometry renderer
uses several upstream internal rendering modules, so check compatibility and
rerun the frontend tests and build when upgrading that version.

`GeometryComponent` accepts an array of features with GeoJSON `geometry`,
optional `properties`, `style`, `text`, and per-vertex `data`. It renders
Point and MultiPoint text, LineString and MultiLineString paths, and Polygon
and MultiPolygon fills and outlines. Polygon holes are supported. Line and
text styles accept `line_cmap` and `text_cmap` respectively. Packed lightning
points use `PackedMultiPoint` with interleaved longitude/latitude coordinates,
`text_codes`, `text_code_map`, and a data value for each point. Text requires
a glyph URL in the map style or the `font_url_template` option.
The WebNMAP style points at `/static/font/{fontstack}/{range}.pbf`; those font
assets must be provided by the deployment for lightning symbols and labels to
render. Missing glyph requests are reported as rendering errors.

The package exports `createWatchBox`, `createWarningBox`, `createTrack`, and
`createSpaghettiPlot` helpers. `queryPoint(lon, lat, tolerance)` can sample
features; its default point/line tolerance is 0.25 degrees.

The geometry renderer was recovered from
[wblumberg/autumnplot-gl commit 167cdaa](https://github.com/wblumberg/autumnplot-gl/commit/167cdaafcd2d90e99f935bf97d99241bcefa23fb)
and adapted here. Its MIT license is included in this directory.

Upstream barbs do not support the old temporal-window shader. Scatterometer
loops therefore prepare a filtered frame when the active time changes, keeping
one frame resident instead of changing a GPU uniform. This preserves the time
window but can make rapid playback slower. Upstream components do not provide
general-purpose opacity control across all component types. Filled contours retain upstream opacity
and the pattern extension below applies it to shading and patterns together.

## Packed contour preparation

`installPackedContours` prepares each immutable Float16/Float32 field once in
the worker pool. All color groups and labels share the preparation promise and
range. Explicit levels outside the finite range are removed before dispatch;
boundary levels remain eligible and all-missing fields produce no contour jobs.
Automatic levels are checked in the worker as well. Unsupported field types
retain the upstream behavior.

An optional `field.contourSmoothing` instruction runs before the range scan.
The app worker supports binomial and Gaussian filtering, using the same Float16
WASM kernels as the synchronous recipe. It returns an owned smoothed buffer;
the adapter updates the plotting field before contour readiness so subsequent
CPU sampling uses the plotted values. Caller-owned source buffers are preserved.
Treat field data and smoothing settings as immutable after construction. Weak
cache ownership follows the field lifetime; no additional global grid cache is
introduced. Recipes without the packed adapter retain synchronous smoothing.

Call `pool.warmup()` during application startup to initialize every worker and
exercise representative contour and smoothing kernels. Concurrent callers share
one warmup promise. Warmup does not block map initialization; subsequent real
jobs still initialize on demand if warmup fails.

`onPrepared` / `contour-input-prepared` records the shared smoothing and range
work. `onTiming` / `contour-prepared` records each requested level group, its
`preparationId`, range and requested/retained/skipped level counts. A fully
skipped group has `skipped=true` and `jobId=null`; it is not another worker job.
Preparation wait times overlap across groups and must not be added together.

## Per-level contour styling

`StyledContour` accepts the usual `levels`/`interval` and `quad_as_tri` options.
Its `color`, `line_width`, and `line_style` options each accept a constant or a
function of the numeric contour level. Use explicit colors rather than `cmap`.
`StyledContourLabels` inherits the line color for each level; an optional
`text_color` constant/function overrides it. Font, formatter, density, and halo
options follow upstream `ContourLabels`.

```js
const contours = new StyledContour(field, {
    levels: [100, 250, 500, 1000, 1500, 2000],
    color: level => level < 500 ? '#FFB6C1' : '#e83a4b',
    line_width: level => level < 1000 ? 1 : 2.5,
    line_style: '-',
});
const labels = new StyledContourLabels(contours, {
    halo: true, halo_color: '#080808',
    font_url_template: '/static/font/{fontstack}/{range}.pbf',
});
const layers = [new PlotLayer('contours', contours), new PlotLayer('labels', labels)];
```

The two layers share one geometry promise and at most one packed contour job for the
combined levels. Worker smoothing and range filtering still apply once per
field. Internal line batches group occupied colors/widths/dash styles; internal
text batches preserve upstream placement within each color group. Map layer
count and GPU draw batch count are distinct. Async readiness includes every
batch, and disposal cleans up both completed and late-arriving resources.
After `contours.updateField(nextField)`, call `labels.updateField()` to refresh
the matching labels. SfcOA MLCAPE/MLCIN uses these components alongside its
single CIN fill, giving three plot layers per frame.

## Frame memory accounting

Renderer sharing, line-worker and GPU-cache integration are documented in
[the RRFS benchmark guide](../../../docs/rrfs-renderer-optimizations.md).
`SharedBarbs.js` uses leases for immutable billboard resources;
`LineGeometryPool.js` transfers dedicated-worker outputs. `RendererLifecycle.js`
awaits native collection readiness and supplies cleanup for upstream gridded
components. The copied line geometry/contour grouping retain the upstream MIT
license. Re-check the pinned internal APIs when upgrading autumnplot-gl.

The custom `MultiPlotLayer.getFrameDiagnostics(context?)` reports retained
CPU typed-array backing stores and estimated GPU buffers/textures using the
installed autumn-wgl wrappers' allocation metadata. It includes staged frames,
supports Float16 polyfill arrays, and avoids WebGL queries/readbacks. Frame
counts describe committed frames; `stagedFrameCount` identifies extra hidden
preparations whose storage is already included in the memory totals.

Pass the same fresh context object to each layer in one snapshot or GPU budget
calculation to deduplicate shared backing stores and GL handles across layers
and frames. Each layer then reports its contribution to that combined total;
an independent call without a context measures everything reachable from that
layer. Removed/discarded entries no longer contribute. Counts describe resources
reachable from the renderer, not driver memory awaiting asynchronous cleanup.

GPU byte estimates cover buffer element storage and base-level texture formats,
including sized float formats, half precision and image/canvas uploads. Unknown
allocation formats increment `unmeasuredGpuResources` rather than silently
pretending to have a known size. Shader/driver overhead, mipmap overhead, ordinary
JS objects, canvas backing stores and shared grid caches are outside these byte
estimates. Ordinary GeoJSON coordinate arrays have their own geometry metrics;
packed typed coordinates are included here. CPU upload arrays still retained in
texture specs count as CPU storage. This layer does not discard those arrays
early, so `cpuReleasedBytes` remains zero.

WebNMAP uses the shared context in both its exported diagnostics and the
existing GPU byte-budget eviction check. This accounting does not configure
a byte budget for sources that have none.

## Patterned filled contours

The package exports `ContourFill` (also named `PatternedContourFill`), extending
upstream 4.1.1 filled contours with procedural patterns. Use this import in a
product that needs hatching; importing `ContourFill` from `autumnplot-gl` still
selects the upstream implementation, which does not interpret `patterns`.
`instability.js` already uses the extended component.

```js
import {ContourFill} from 'autumnplot-gl-extensions';

const fill = new ContourFill(data.mlcin, {
    cmap: transparent, // Or use a regular colormap for shading beneath patterns.
    opacity: 1,
    patterns: [
        {range: [-100, -50], type: 'hatch', color: '#43bddc',
            opacity: 0.9, spacing: 9, width: 1.5, angle: 45},
        {range: [-Infinity, -100], type: 'crosshatch', color: '#4380dc',
            opacity: 0.9, spacing: 9, width: 1.5, angle: 45},
    ],
});
```

Each pattern accepts:

| Option | Meaning | Default |
| --- | --- | --- |
| `range` | Inclusive lower bound, exclusive upper bound, in the displayed field's units; infinities are allowed | `[-Infinity, Infinity]` |
| `type` | `hatch`, `crosshatch`, `dots`, or `checkerboard` | `hatch` |
| `color` | Upstream hex color, optionally including alpha | `#000000` |
| `opacity` | Pattern opacity from 0 to 1, multiplied by color alpha | `1` |
| `spacing` | Positive distance between lines/dot centers; checkerboard cell size, in CSS pixels | `9` |
| `width` | Positive line width or dot diameter in CSS pixels; unused by checkerboard | `1.5` |
| `angle` | Counterclockwise rotation in degrees from horizontal | `45` |

Patterns overlay the colormap in array order, including where the colormap is
transparent. Global `opacity` applies to the complete result. Patterns stay the
same screen size while zooming and on HiDPI displays; they are anchored to the
viewport rather than geographic coordinates. NaNs remain missing, and colormap
masks, computed scalar expressions, field updates, globe rendering and wrapped
flat-map rendering use the upstream behavior. Adjacent intervals do not double
paint their shared boundary: exactly -100 belongs to `[-100, -50)` above.
Hatch lines and dots use shader derivatives for antialiasing.

With no patterns, rendering delegates to upstream without changing its shader.
`dispose()` releases the component's textures and programs while preserving
shared grid geometry. Pattern settings are set at construction; recreate the
component after changing them. The extension relies on the pinned upstream
shader layout and reports an incompatibility if its insertion point changes.


## Scalar-colored observation barbs

Upstream 4.1.1 `StationPlot` ignores barb `cmap`, `color_by`, and
`missing_color`; upstream `Barbs.cmap` colors by wind speed only.
Use `ScalarColoredStationPlot` as a drop-in station-plot component:

```js
import {ScalarColoredStationPlot} from 'autumnplot-gl-extensions';
const plot = new ScalarColoredStationPlot(obsField, {
    thin_fac: 25,
    config: {wind: {type: 'barb', cmap: temperatureMap,
        color_by: 'flight_level_temp_f', missing_color: '#808080'}},
});
const layer = new apgl.PlotLayer('temperature-colored-winds', plot);
```

Each observation supplies `wind: [speed_knots, direction_from_degrees]` and
an independent numeric temperature. Missing/nonfinite temperatures use
`missing_color`; missing winds are omitted. Float32 wind components preserve
exact southerlies. `updateField(newObsField)` rebuilds the batches.
Noncolored station elements delegate to upstream StationPlot.
For a raw vector field use `new ScalarColoredBarbs(vectorField, values, options)`.

The implementation groups barbs by occupied palette color, masking the original
grid so thinning remains consistent across colors. It uses one upstream draw
batch and full-grid vector pair per occupied color. This is suitable for sparse
station/RECON observations. For dense grids, a future GPU extension should add
an independent scalar sampler to BillboardCollection, keeping wind magnitude
for the barb glyph and the scalar for color in a single draw batch.

## Vector arrows and deformation axes

The following helpers return `GeometryComponent` instances for use in a
`PlotLayer`. They use geographic lengths in kilometers, so their apparent size
changes with map zoom. They do not require fonts.

```js
import {createVectorArrows, createDeformationAxes} from 'autumnplot-gl-extensions';
const arrows = createVectorArrows([
    {coord: {lon: -97, lat: 35}, u: 10, v: 5},
], {km_per_unit: 2, head_fraction: 0.25, style: {line_color: '#ffffff', line_width: 2}});
const axes = createDeformationAxes([
    {coord: {lon: -97, lat: 35}, stretching: 2e-5, shearing: 1e-5},
], {length_km: 100, style: {line_color: '#ff00ff', line_width: 2}});
const arrowLayer = new apgl.PlotLayer('vectors', arrows);
const axisLayer = new apgl.PlotLayer('deformation', axes);
```

Arrow vectors are earth-relative: positive u is east, positive v is north,
and the arrow points **toward** the vector. Shaft length is
`hypot(u,v) * km_per_unit`; zero/missing vectors are omitted. Meteorological
speed/direction-from data must first become `u=-speed*sin(direction)` and
`v=-speed*cos(direction)` with direction in radians.

Deformation inputs are earth-relative stretching `du/dx - dv/dy` and shearing
`dv/dx + du/dy` in the same rate unit. The dilatation axis is the positive
eigenvector of the trace-free symmetric strain tensor:
`theta = atan2(shearing, stretching)/2`. It is an undirected centered line;
`length_km` is its total length. Zero/missing deformation is omitted.
Alternatively pass `angle_deg`, measured counterclockwise from east, modulo
180 degrees. Add 90 degrees for the contraction axis. Rotate grid-relative
winds/derivatives into earth coordinates before using these helpers.

For grid products, select a spatial subset using `grid.getEarthCoords()`,
then create records at those coordinates. These helpers plot supplied values;
they do not estimate spatial derivatives. Rebuild or use `updateFeatures()`
when the records change. Dense interactive vector fields would benefit from
an instanced GPU glyph component with pixel lengths and automatic thinning;
the geometry helpers provide an available path for modest overlays now.


## Structured-grid barb thinning

WebNMAP installs `src/StructuredGridThinning.js` on the pinned 4.1.1
`StructuredGrid` base at renderer startup, even when optional renderer
optimizations are off. It applies to plain/shared barbs and structured station
plots; unstructured station thinning retains its upstream behavior.

Structured density uses powers of two. Positive finite `thin_fac` settings are
rounded up to the next power of two (10 → 16, 200 → 256); values below 1 use 1.
Zero, negative, nonfinite and values above `Number.MAX_SAFE_INTEGER` fail early.
Geometry and visibility use the same normalized factor, and fractional map
maximum zooms use integer sampling strides. Existing power-of-two settings
retain their intended density.

The patch bounds visibility calculations and visits only retained points.
Upstream's non-power-of-two modulo loop can continue into subnormal numbers;
its thinned-grid visibility loop also revisits discarded points and overwrites
subsequent rows. Per-axis visibility tables avoid repeating the same calculation
for each point. Wind samples, lazy unit conversions and relative-to flags retain
their upstream field behavior.

Smaller factors still request more barbs. At map maximum zoom 7, factors 64,
128 and 256 retain approximately all, one quarter and one sixteenth of a dense
model grid, respectively. The patch removes the pathological work without
placing a cap on the requested density. See
[investigation and validation](../../../docs/barb-thinning.md).

## Upstream magnitude-colored barbs

Autumnplot-gl 4.1.1 already supports colormaps on the standalone `Barbs`
component. The `06_shear` product in `frontend/src/domain/dataProducts/shear.js`
uses this path. Its shader computes `hypot(u,v)` and applies `cmap` to that
magnitude, independently of the glyph's rounded 5-knot bin. No extension is
needed for magnitude coloring:

```js
const wind = new apgl.RawVectorField(grid, uKnots, vKnots, {relative_to: 'earth'});
const barbs = new apgl.Barbs(wind, {cmap: shearMap, thin_fac: 16});
```

Use `relative_to: 'grid'` when the supplied components follow the model grid.
Autumnplot uses this flag when preparing its projection-rotation texture;
rotations preserve magnitude and therefore the colormap value. Choose the
flag according to the source's convention, and keep the vector and colormap
units consistent. SPC components are ingested in m/s; the existing 0–6 km
shear product converts to knots before constructing barbs.

StationPlot's barb configuration does not forward `cmap` in upstream 4.1.1.
For RECON temperature coloring, keep using `ScalarColoredStationPlot`, since
temperature is an independent scalar rather than vector magnitude.

## Styled contour scheduling

`StyledContour` shares its geometry promise with `StyledContourLabels`, with
per-level `color`, `line_width` and `line_style` callbacks. Explicit levels may
set `contourConcurrency: 2` to calculate two interleaved level groups in the
existing contour pool. Other values and automatic intervals use one job.
The packed adapter shares smoothing/range preparation across both groups and
removes impossible levels before dispatch. Labels and style batches still use
the merged geometry, so this does not add visible map layers.

SFCOA MLCAPE/MLCIN uses two groups; the default remains one elsewhere. The local
[SFCOA benchmark](../../../docs/benchmarks/sfcoa-contour-concurrency-20261130.json)
measured about 19% lower geometry latency and 15% lower smoothing-plus-contour
latency, with identical vertices. Two groups cost more aggregate worker CPU and
copying. These measurements exclude HTTP delivery, labels, GPU upload and map
painting; use a fresh Map Diagnostics export to assess full application loads.

### Grid extrema and H/L labels

`findGridExtrema(values, ni, nj, {radius: 8, minRange: 2, maxCount: 40})`
returns `{minima, maxima}` arrays of `{index, i, j, value}`. Input is a numeric
row-major array. Two monotonic-deque passes find square-window extrema in O(N)
scan time; candidate sorting selects the strongest centers. The search radius
is in cells. `minRange` excludes neighborhoods whose max-minus-min is less than
or equal to that value; it is a local range filter, not topographic prominence.
Full windows are required: edges and windows touching NaN/Infinity are excluded.
Equal-valued candidates select the earliest source index deterministically.
Constant regions do not produce centers. Longitude does not wrap at grid edges.

Use `findGridExtremaAsync` in frame preparation to run the scan in a shared
worker. It copies inputs to Float32, preserving retained frame buffers. Without
Worker support it uses the synchronous implementation. `ExtremaLabels(field,
{extrema, ...options})` draws precomputed centers, or computes synchronously if
`extrema` is omitted. H/L symbols and rounded values use existing GPU text and
local glyphs; values are placed beneath their symbol. Set `highLabel`, `lowLabel`,
`highColor`, `lowColor`, `fontSize`, `valueFontSize`, or `formatValue` to customize.
Coordinates are projected only for retained centers.

`extremaRadiusForKm(grid, 200)` approximates a radius using regular grid spacing
at the domain center. The resulting window is square in grid space; distances
vary across latitude/projection. It is not an enclosed-isobar cyclone detector.
The application registers separate **MSLP with High / Low Centers** trial
products for dynamical GFS/HRRR/RRFS, GEFS/IFS ensemble means, and SPC SFCOA-HRRR.
These use a 200-km radius, local range >2 hPa, and at most 30 centers of each kind.
SFCOA pressure converts from Pa before materialization and uses its usual
smoothing; forecast fields use existing hPa inputs.

Validation: exhaustive-reference tests cover ties, missing values and window
sizes; synthetic pressure centers are tested at GFS/HRRR/RRFS-like resolutions.
Local Node scans of synthetic full-size fields took 159–182 ms for 1440×721
and 226–414 ms for roughly 1800×1060. These are scan timings, not live model
load or browser rendering timings. Actual weather placement needs visual review.

### Contour path smoothing

`StyledContour(field, {interval: 4, color: '#ffffff', path_smoothing: 2})`
enables two Chaikin corner-cutting passes. Use `StyledContourLabels(contour, …)`
to place labels on the same cached geometry. Set `path_smoothing: 0` to compare
with native contours; integers 0–3 are supported. The pressure-center trial
products enable two passes; other products retain their existing behavior.

This is geometric line smoothing, not scalar-field smoothing or GEMPAK subbox
interpolation. The packed contour worker smooths paths in grid projection space
before transferring geometry. Each pass doubles vertices, keeping work linear
in the path size. No denser scalar grid is allocated. Upstream fallback paths
use the same algorithm after projection back to grid coordinates. Closed rings
stay closed, separate paths stay separate, and open endpoints remain fixed.
Corner cutting can slightly shrink closed loops and move lines away from their
original interpolated positions; it does not guarantee topology preservation.
Pressure samples and center locations do not use the smoothed paths.

H/L pressure text now defaults to `valueOffsetY: -22`, increasing separation
beneath each symbol. Override it in `ExtremaLabels` for a different separation;
negative values move text downward in the existing glyph renderer.

### Experimental GPU bicubic pressure contours

`new BicubicContours(rawField, {interval: 4, color: '#908e80', line_width: 2})`
is a self-contained experimental line/label component used by **MSLP with
High / Low Centers**. Its WebGL2 fragment shader evaluates a uniform cubic
B-spline surface from sixteen nearest texel reads and draws antialiased isobars
using screen derivatives. Float-linear texture extensions, CPU readback, and a
dense interpolated scalar grid are not required. The pressure texture is
uploaded once per resident frame; curves are evaluated again at each redraw.
Cost scales with covered screen pixels, rather than extracted line vertices.
This is not the four-bilinear-fetch optimization: exact texel reads support
both R16F and R32F without relying on float-linear filtering support.

The existing worker contours supply sparse candidate anchors. Each accepted
anchor is projected onto the same B-spline surface with a bounded CPU Newton
solve; the numeric label shows the nominal interval value. Label density is
limited using screen positions at frame initialization (it does not dynamically
relayout on pan/zoom). Unsolvable anchors are omitted. Deferred SFCOA filtering
finishes before texture upload, ensuring labels and lines sample the same data.
H/L detection and pressures retain their previous calculation. The shader
never modifies scalar buffers. The established smoothed worker lines/labels
are used automatically if GPU initialization or rendering fails.

Quantized pressure fields can have flat plateaus exactly at an isobar value.
A default `level_bias: 0.02` hPa selects a consistent side of this degeneracy;
label anchors use the same bias. Set it to zero for exact nominal isovalues,
which may outline both plateau edges. Constant neighborhoods and very small
screen gradients are suppressed to prevent speckling. Missing 4×4 neighborhoods
and the outer grid cells are excluded, and longitude does not wrap in sampling.
Cubic B-spline reconstruction can soften extrema and move contour lines; it is
a visualization surface, not a replacement pressure analysis or cyclone finder.

Validation includes CPU basis/reconstruction/root tests, resource disposal and
shader-failure fallback tests, and a live one-frame SFCOA-HRRR browser render
with no GPU fallback or console errors. A real WebGL2 R32F test produced no
pixels for constant pressure and correctly placed contours on an affine field
(maximum colored-pixel departure 0.051 hPa, including the antialiasing fringe).
These checks do not establish a loop-speed improvement or mobile GPU performance.

Fine-grid duplicate-isobar regression: the screen-derivative distance estimate
can draw a false second edge at quantized pressure plateaus when several grid
cells fit in a screen pixel. The shader now requires the requested isovalue to
lie within the minimum and maximum of its 4×4 input neighborhood. Cubic B-spline
weights are nonnegative and sum to one, so values outside that range cannot be
crossings of this surface. This adds no texture fetches and preserves the actual
isobar. Run `python3 frontend/scripts/check-bicubic-gpu.py` from the repository
root (requires Firefox and geckodriver). Its negative control reproduces the old
artifact; the corrected shader must remove the false pixels while preserving
the real contour pixels. The fixture reads back pixels only for verification;
production rendering still performs no GPU readback.
