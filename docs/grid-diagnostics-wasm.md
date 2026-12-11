# Map diagnostics in WebAssembly

## SfcOA dataProducts

Select **SPC SfcOA-HRRR → Basic** for these client-calculated products:

| Product ID | Layers |
|---|---|
| `sfcoa_hrrr_850mb_temperature_advection` | Height contours (dam), temperature contours (°C), earth-relative wind barbs (kt), temperature-advection fill (°C/hour) |
| `sfcoa_hrrr_250mb_wind_divergence` | Height contours (dam), wind barbs and speed fill (kt), purple divergence contours (10⁻⁵ s⁻¹; negative dashed) |
| `sfcoa_hrrr_850mb_deformation_axes` | Temperature contours (°C), blue dilatation axes |

Definitions live in `frontend/src/domain/dataProducts/sfcoaHrrrDiagnostics.js`.
Only native source fields are fetched; no additional ingest or publication is
needed for existing analyses containing those fields. Calculations use the
production WASM worker and the existing Autumnplot grid.

Diagnostic inputs receive a Gaussian filter with σ=6 projected km in Float64
worker scratch, before differentiation. This avoids rounding smoothed Kelvin
temperatures back to Float16. Source arrays are copied and remain unchanged.
The filter preserves original missing cells and normalizes over valid neighbors;
its kernel truncates at 3σ. Two temporary Float64 vectors (about 29 MiB on the
native SfcOA grid) are reused across the input fields, then released. This is
additional JavaScript worker scratch outside the WASM memory budget.
The engine/client option is `smoothing: {sigmaKm: 6}`; omit it for unfiltered
diagnostics. Physical smoothing currently requires a Lambert grid.

Existing SPC contour smoothing applies to height/temperature overlays. Divergence
is scaled to display units before Float16 conversion and receives additional
Gaussian display smoothing with σ=30 km. Its contours are ±4, 8, 16 in displayed
units. These settings are visible in the product titles. Deformation axes use
earth-relative angles, with fixed 52 km glyphs every 32 grid cells where total
deformation is at least 10⁻⁵ s⁻¹; glyph length does not encode magnitude.

Products expose an optional asynchronous `prepare_data(data, grid)` hook, followed
by synchronous `make_layers`. Layer builders await this hook for the initial
frame, each additional frame, and frames reloaded through the ring buffer.
Callers must await a layer builder when using a product with this hook; products
without it retain the existing synchronous return behavior. Prepared results
are frame-local and are not added to the raw decoded-data cache. Samplers retain
display-scaled fields rather than full diagnostic scratch/axis arrays.

Focused validation includes real-WASM synthetic product tests, smoothing against
a direct two-dimensional reference, worker option transfer, and preparation on
initial/additional/re-added loop frames. The browser smoke entry is
`frontend/scripts/sfcoa-products-smoke.browser.js`; it constructs all three
products using native-grid fields served under `/data/`.

## Diagnostic module

The module calculates horizontal advection, divergence, relative vorticity,
stretching/shearing/total deformation, deformation axes, and two-dimensional
kinematic frontogenesis on regular lat/lon and Lambert conformal conic grids.
It also exposes the scalar's physical grid-axis gradient components.

**Reuse the existing Autumnplot grid and fields.** The public adapter accepts
`PlateCarreeGrid` and `LambertGrid` directly. Their exact bounds, standard
parallels and Earth axes become a small worker descriptor; WebGL objects and
coordinate caches are never cloned. Diagnostics are returned as independently
owned Float32 arrays. The original grid remains available for plotting.

## Use with existing Autumnplot fields

```js
import * as apgl from 'autumnplot-gl';
import {createGridDiagnosticsClient} from '../services/gridDiagnostics.js';
import {makeDiagnosticPlotField} from '../services/diagnostics/plotFields.js';

const diagnostics = createGridDiagnosticsClient();
// wind is an existing RawVectorField/ComputedVectorField on grid.
// Its relative_to must match the stored wind components. Units default to m/s.
// theta is a scalar field containing physical potential temperature in K.
const result = await diagnostics.calculate({
    wind,
    scalar: theta,
    scalarUnits: 'K',
    outputs: ['advection', 'divergence', 'vorticity', 'totalDeformation',
              'dilatationAxis', 'contractionAxis', 'frontogenesis'],
});
const {field, units} = makeDiagnosticPlotField(apgl, wind.grid, result, 'frontogenesis');
const contours = new apgl.Contour(field, {interval: 0.5, color: '#ffffff'});
map.addLayer(new apgl.PlotLayer('derived-frontogenesis', contours));
// Use units for the colorbar/legend. Release the worker when its owner is removed:
// diagnostics.dispose();
```

Raw scalar fields take a buffer-copy path. Computed Autumnplot scalar expressions
can be evaluated through `iterateCPU()` without casting their physical values to
Float16 first. Expression evaluation happens on the calling thread; for large
grids, prefer raw arrays or packed descriptors so work stays in the worker.
Grid objects are not sent to the worker: only their public numeric parameters.
No duplicate full-grid latitude/longitude arrays are requested from Autumnplot.

You can supply arrays and an API `gridInfo` descriptor instead:

```js
const result = await diagnostics.calculate({
    grid: gridInfo,             // or the existing Autumnplot Grid
    u: uValues, v: vValues,    // same row-major grid, i/x varies fastest
    windReference: 'grid',     // required when no vector-field convention is supplied
    windUnits: 'm/s',           // 'm s-1', 'knots', and 'kt' are also accepted
    scalar: {values: packedTheta, scale: 0.01, offset: 250, missingValue: -32768},
    scalarUnits: 'K',
    outputs: ['advection', 'frontogenesis'],
});
```

Typed Float16 (native or polyfill), Float32/64, and signed/unsigned 8/16/32-bit
inputs are supported. Packed inputs also accept `scale_factor`, `add_offset`
and `fillValue` aliases. Missing codes are checked before scaling. NaN, infinity,
and nonfinite unpacked inputs become missing. Original buffers are copied and
remain attached; only copies and owned output arrays are transferred.

An existing vector field supplies `u`, `v`, its grid and `relative_to`. Verify that
this convention describes the source data: the module does not guess wind
orientation from a model name. SfcOA native eastward/northward components are
earth-relative. Preserve the actual native convention for HRRR/RRFS products.

## Outputs and units

| Output | Definition | Raw units |
|---|---|---|
| `advection` | `-(u gx + v gy)` | scalar unit / s |
| `divergence` | `A + D` | s^-1 |
| `vorticity` | `C - B`, relative vertical component | s^-1 |
| `stretchingDeformation` | `A - D` | s^-1 |
| `shearingDeformation` | `B + C` | s^-1 |
| `totalDeformation` | `hypot(A-D, B+C)` | s^-1 |
| `dilatationAxis` | `0.5 atan2(B+C, A-D)`, transformed to requested basis | radians, modulo pi |
| `contractionAxis` | dilatation axis + pi/2 | radians, modulo pi |
| `frontogenesis` | `-[A gx² + (B+C) gx gy + D gy²] / hypot(gx,gy)` | scalar unit / m / s |
| `gradientX`, `gradientY` | physical derivatives of the scalar along grid axes | scalar unit / m |

Here `A=du/dx`, `B=du/dy`, `C=dv/dx`, `D=dv/dy` are the **covariant physical
velocity-gradient components**, including curvature/map-factor terms. Wind and
scalar derivatives use the same local orthonormal grid basis. Divergence,
vorticity, total deformation, advection and frontogenesis are independent of
that local rotation. Stretching/shearing and gradient components are explicitly
labeled `basis: physical-grid` in their output metadata.

Axes default to Earth reference, counterclockwise from east, modulo 180°.
`axesReference: 'grid'` requests angles from positive grid-x instead. These are
unoriented axes; reversing an axis by 180° describes the same line. Where total
deformation is at or below `axisTolerance` (default 1e-12 s^-1), axes are NaN.
Choose a larger tolerance when weak/noisy deformation makes axes unstable.

Frontogenesis is the horizontal **kinematic Petterssen** term. Supply potential
temperature for conventional thermal frontogenesis. At a fixed pressure level,
you may convert temperature to potential temperature before calling. This module
does not infer pressure or calculate vertical tilting, diabatic, or full 3D
frontogenesis. With moisture or another scalar, the same formula is its
kinematic gradient-magnitude tendency. A flat valid scalar gradient gives zero;
a missing gradient or wind-derivative stencil gives NaN. Vorticity is relative;
Coriolis has not been added.

## Grid geometry and derivatives

Regular geographic descriptors use `grid_type: 'plate_carree'` (or `'latlon'`),
`ni/nj` and `lon_min/lon_max/lat_min/lat_max`. Optional 1D `longitudes` and
`latitudes` may be supplied. Longitude vectors can cross the dateline; they are
unwrapped before spacing validation. Endpoint-only longitudes must describe
the intended unwrapped axis. Increasing and decreasing coordinate axes work.

The default geographic Earth is a sphere of radius **6371229 m**. An Autumnplot
PlateCarreeGrid does not carry an Earth shape. Use
`gridOptions: {earthRadius: ...}` to match your data, or supply `proj_params.a/b`
in a descriptor for an oblate ellipsoid. On an ellipsoid, local meridional and
prime-vertical radii enter the geographic metric. Exact poles are masked because
the east/north basis becomes singular.

Global longitude axes automatically wrap when their spacing covers 360°, with
either unique longitudes or a duplicated seam endpoint. Duplicated seam columns
must describe the same physical meridian. `periodicLongitude: false` disables
wrapping; `true` requires a complete global axis. Regional grids never connect
their east and west edges automatically.

LCC descriptors use `grid_type: 'lambert'` (or `'lcc'`) and `proj_params` containing
`lon_0`, `lat_0`, `lat_1`, optional `lat_2`, `a/b`, and exact projected grid-center
bounds `x_first/x_last/y_first/y_last` in **metres**. Optional 1D `xCoordinates`
and `yCoordinates` in metres are also accepted. False origins `x_0/y_0` default
to zero. The Autumnplot adapter obtains these values directly from LambertGrid;
it does not estimate spacing from rounded geographic corners or assume a nominal
3-km distance is the physical distance everywhere.

For LCC the module derives conformal scale `k`, its projected derivatives, and
meridian convergence. Earth-relative vectors are rotated into the local grid
basis before differencing. With grid-relative physical components:

```text
A = k u_x - v k_y       B = k u_y + v k_x
C = k v_x + u k_y       D = k v_y - u k_x
gx = k scalar_x         gy = k scalar_y
```

On a spherical lat/lon grid, the corresponding connection terms include
`-v tan(latitude)/R` in A and `+u tan(latitude)/R` in C. These are why a single
constant dx/dy Cartesian calculation is insufficient over a wide domain.

Scalar, wind and LCC map-factor derivatives use second-order centered
three-point differences inside the domain and second-order one-sided
three-point differences at regional edges. Missing centers or stencil points
propagate NaN; the module does not interpolate across holes. At least three
rows/columns and uniformly spaced axes are required. Rotated lat/lon,
curvilinear, staggered and unstructured grids are rejected rather than treated
as ordinary geographic grids. Destagger winds onto the scalar grid first.

## Precision, plotting and resource behavior

WASM arithmetic and working vectors use Float64. Results use Float32 so small
SI quantities (especially frontogenesis) survive. Float16 inputs are accepted,
but Float64 computation cannot recover information lost in storage. Derivatives
can amplify quantization and small-scale noise; apply a scientifically chosen
smoothing method to the scalar/wind inputs when appropriate. The module does
not smooth implicitly.

`makeDiagnosticPlotField` reuses the original Autumnplot grid and scales before
Float16 conversion for plotting:

- divergence, vorticity and deformation: multiply by 1e5;
- advection: per second to per hour (×3600);
- frontogenesis: per metre/second to per 100 km/3 hours (×1.08e9);
- scalar gradients: per metre to per 100 km (×1e5);
- axis angles: radians to degrees.

It returns `{field, units, scale}` and rejects a display scaling that would
overflow Float16. Raw Float32 SI results remain intact for analysis. The helper
creates a plotting field; contour/fill styles, legend and sampler integration
belong to the product. This change does not add model-specific menu products.

The worker caches metrics for one grid, reuses WASM scratch memory, calculates
only requested output arrays, and returns owned buffers. Geometry recomputes
when grid parameters change. Requests are bounded to two pending calls by
default; await calls rather than queueing a full forecast timeline at once.
Use one client across frames and dispose it with its layer owner. Disposal
terminates the worker and releases its scratch memory.

The default WASM memory budget is 256 MiB, configurable at client creation.
It bounds WASM scratch, not caller-owned inputs/results or renderer allocations.
Request fewer outputs to reduce memory. Worker initialization errors are reported;
there is no silent UI-thread fallback for a large diagnostic calculation.
For tests or server-side use, `createDiagnosticsEngine(bytes)` exposes the same
synchronous calculation API without a browser Worker.

## Build, tests and measured browser check

```bash
cd frontend
npm run build:diagnostics-wasm
npm test -- --maxWorkers=2 --minWorkers=1 \
  src/__tests__/gridDiagnostics.test.js src/__tests__/autumnplotDiagnostics.test.js
```

The WAT source and generated WASM live in `frontend/src/wasm/`. Builds/dev/start
compile the kernel with the existing WABT dependency; no system C compiler is
required. Webpack emits a content-hashed asset when the service is imported by
a product or other entry point. The worker does not import Autumnplot's graphics
runtime or start its rendering workers.

Independent reference fixtures were generated with MetPy and PyProj for
spherical LCC, ellipsoidal LCC, southern-hemisphere LCC, and both wind conventions.
The suite also checks analytic spherical derivatives, deformation/frontogenesis
signs, longitude seams, pole masks, missing values, packed inputs, ownership,
memory budgets, real Autumnplot classes and worker backpressure.
Regenerate the scientific fixtures with:

```bash
python tools/generate_diagnostics_reference.py
```

The browser integration check used actual Autumnplot grids/fields and the real
WASM worker on a 1799 × 1059 grid (1,905,141 cells), calculating advection,
divergence, vorticity, total deformation and frontogenesis together. In the
recorded Firefox 153 run, worker-engine time was **282 ms** for the first grid
(including 153 ms metric preparation), then **74–78 ms** on repeated frames with
cached metrics. WASM scratch occupied 144,834,560 bytes (about 138 MiB), and the
five owned Float32 outputs totaled 38,102,820 bytes. Original buffers remained
attached. These timings exclude worker startup, main-thread serialization,
message delivery and map rendering; they are not an end-to-end loop benchmark.
See `benchmarks/grid-diagnostics-browser.json` for the measurement.

To repeat that browser integration check, build
`scripts/diagnostics-smoke.webpack.cjs`, serve its output with the existing
`tools.zarr.serve_encoding_benchmark` localhost helper, and open the local page.
The entry is `frontend/scripts/diagnostics-smoke.browser.js`.

Definitions and correction conventions were checked against the primary
[MetPy vector-derivative documentation](https://unidata.github.io/MetPy/latest/api/generated/metpy.calc.vector_derivative.html)
and [MetPy frontogenesis documentation](https://unidata.github.io/MetPy/latest/api/generated/metpy.calc.frontogenesis.html).
