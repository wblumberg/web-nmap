# Float16 smoothing kernel

`smooth2d.wat` implements the same 3×3 binomial kernel as the JavaScript
`smoothFloat16` fallback. `smooth2D` now defaults to Float16 for every caller,
including when its input is Float32. Full-grid working buffers and output are
16-bit. Scalar arithmetic uses registers and each pass rounds to IEEE binary16
with ties to even; there is no Float32 working grid.

NaN centers remain missing, valid neighbors renormalize the weights, the
missing sentinel is masked, and the outer boundary remains unchanged. Zero
passes returns a new masked Float16 copy. Input arrays are never mutated.

The WASM kernel unrolls the eight neighbors around the center and uses a fixed
512 KiB lookup for half values. This lookup is independent of grid size.
The binomial path reuses two Float16 grid buffers; the Gaussian path reuses four (source, horizontal means, valid-weight coverage, output). Memory grows only for larger grids. Results
are copied to owned Float16 arrays so future calls/memory growth cannot change
previous frames. The exported `half_bits` function makes rounding testable.

## Build and run

From `frontend/`:

```sh
npm run build:smoothing-wasm
npm run benchmark:smoothing
npm run benchmark:smoothing -- 1799 1059 3 5
```

WABT is a development dependency; no system C compiler is needed. The source
and generated `smooth2d.wasm` are kept together. `npm run build`, `dev`, and
`start` rebuild the WASM binary automatically. Webpack emits a content-hashed
asset so browsers do not reuse an older kernel after a frontend update.

`main.js` awaits `initializeSmoothing()` before initializing the app. The public
`smooth2D` API stays synchronous; WASM reduces its CPU time but does not move it
to another thread. If WebAssembly is disabled, blocked by CSP, or cannot be
loaded, calls use the JavaScript Float16 fallback. Calls made before
initialization also use that fallback.

The tests execute the actual checked-in WASM binary, check all 65,536 half bit
patterns and rounding edge cases, compare multiple smoothing passes with the
JavaScript reference, and cover boundaries, missing values, buffer ownership,
memory growth, and load failure. Benchmark timings include input/output copies
and exclude one JIT warm-up call.

Pressure in Pa must be converted before materializing a Float16 grid, because
normal sea-level pressure exceeds binary16's maximum. The SPC path already
uses hPa backing arrays and lazy physical-unit expressions for this reason.


## Physical smoothing width

A fixed pass count does not represent a fixed distance across resolutions.
For the binomial kernel, each pass adds 0.5 cell² of variance per axis:
`FWHM_km = 2 * sqrt(ln(2) * passes) * spacing_km`.
The API can resolve the nearest integer pass counts automatically:

```js
// Square 3 km grid; approximately 20 km FWHM (16 passes per axis).
const smoothed = smooth2D(data, ni, nj, {fwhmKm: 20, gridSpacingKm: 3});

// Rectangular 3 km × 6 km grid: 16 x-passes and 4 y-passes.
const rectangular = smooth2D(data, ni, nj, {fwhmKm: 20, dxKm: 3, dyKm: 6});

// Derive projected spacing from an Autumnplot LambertGrid or API grid descriptor.
const inferred = smooth2D(data, grid.ni, grid.nj, {fwhmKm: 30, grid});

// The existing API still specifies a pass count directly.
const threePasses = smooth2D(data, ni, nj, 3);
```

The actual widths are available through `resolveSmoothingOptions(options)` in
`domain/smoothingOptions.js`. Small widths can resolve to zero passes when the
grid is too coarse to represent the requested scale. Physical widths are
Gaussian-equivalent approximations in a valid, interior region; missing data
renormalization, boundaries, and Float16 rounding can change the local response.
Lat/lon grid spacing varies with latitude, so provide explicit physical x/y
spacings for that case. Degrees are never interpreted as metres.

Separate x/y pass counts use the 2D kernel while both axes remain active and
the 1D `[1,2,1]` kernel for remaining passes on one axis. WASM and JS implement
the same behavior, preserving masks and rounding each pass to Float16.

The SPC physical width is configured once by
`SPC_CONTOUR_FWHM_KM` in `dataProducts/sfcoaHrrrStyles.js`. The current SPC setting is 40 km with Gaussian smoothing. On the native 3 km
HRRR grid this uses a 35×35 effective neighborhood; the comparable binomial
setting would require 64 passes. The projected grid supplies its spacing; the SPC helper
uses 3 km only when metadata is absent. Per-call customization is supported:

```js
scalarField(field, grid, {smooth: {fwhmKm: 30}});
smoothSpcContours(values, grid, {fwhmKm: 15});
```

This setting covers SPC CAPE/SCP/STP, shear magnitude, temperature, dewpoint,
height, and pressure contours. CIN hatch masks and wind barbs retain their
native values. Stronger binomial smoothing performs more passes using two Float16 buffers.
Gaussian smoothing uses four Float16 buffers and two wider sweeps.


## Wider Gaussian stencils

The binomial API remains available and unchanged. `method: 'gaussian'` adds a
wide weighted convolution, computed in two separable sweeps rather than many
small-kernel iterations:

```js
// Fixed 25-point or 49-point neighborhoods.
smooth2D(data, ni, nj, {method: 'gaussian', kernelSize: 5});
smooth2D(data, ni, nj, {method: 'gaussian', kernelSize: 7});

// Choose the physical strength and let the kernel cover it adequately.
smooth2D(data, ni, nj, {method: 'gaussian', fwhmKm: 40, gridSpacingKm: 3});
smooth2D(data, ni, nj, {method: 'gaussian', fwhmKm: 40, dxKm: 3, dyKm: 6});
```

Fixed sizes default to sigma=(size−1)/4 cells: sigma=1 for 5×5 and 1.5 for
7×7. `sigmaCells` customizes that shape. Physical-width mode sets sigma from
FWHM and uses support out to `truncate` standard deviations (default 3;
allowed 1–6). A 40 km FWHM on 3 km cells therefore uses 35×35, while 20 km
uses 19×19. `resolveSmoothingOptions()` reports the selected dimensions.
Choose `kernelSize` or `fwhmKm`, not both; Gaussian mode does not take passes.

Point count alone does not determine smoothing strength. The fixed 5×5 and
7×7 defaults have nominal Gaussian widths of about 7 and 11 km on a 3 km
grid—substantially less smoothing than a 40 km filter. Repeated small
binomial kernels already accumulate a wide influence. Larger binomial
stencils at matched physical width give very similar results.

The Gaussian horizontal sweep stores normalized row means and valid-weight
coverage as Float16. The vertical sweep carries coverage into its weighted
normalization, so missing neighbors do not act as zeros. Original missing
centers stay missing and the outer grid boundary is unchanged. Interior
stencils are clipped and renormalized at the domain edge. The intermediate
and final grids are rounded to Float16; there are no Float32 grid buffers.
Only the small coefficient vectors and scalar accumulators use higher
precision. This avoids the repeated full-grid quantization of many binomial
passes. Mask-aware separability is tested against a direct 2D convolution.

SPC defaults to `SPC_CONTOUR_SMOOTHING_METHOD = 'gaussian'`, while preserving
the current `SPC_CONTOUR_FWHM_KM = 40` setting. Both are in
`dataProducts/sfcoaHrrrStyles.js`. Per-product overrides include:

```js
scalarField(field, grid, {smooth: {kernelSize: 7}});
scalarField(field, grid, {smooth: {fwhmKm: 60}});
scalarField(field, grid, {smooth: {method: 'binomial', fwhmKm: 40}});
```

Run `npm run benchmark:gaussian` to compare the two WASM methods at the same
physical width (default: native SPC dimensions, 40 km FWHM, 3 km spacing).

## Map diagnostics

`diagnostics2d.wat` / `diagnostics2d.wasm` implement the physical derivative
and fused diagnostic kernels used by the bounded grid-diagnostics worker.
The adapter accepts existing Autumnplot PlateCarreeGrid/LambertGrid objects.
See [map diagnostic documentation](../../../docs/grid-diagnostics-wasm.md)
for formulas, coordinate/wind conventions, plotting scales, memory behavior,
and independent numerical validation. Build with `npm run build:diagnostics-wasm`.
