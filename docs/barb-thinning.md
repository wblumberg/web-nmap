# Slow rendering when changing barb thinning

The shared structured-grid path in autumnplot-gl 4.1.1 has two defects that
make product render time sensitive to `thin_fac`.

1. `getMinZoom` repeatedly halves the factor until both grid indices divide
   evenly. This assumes a power of two. Other factors can require over a
   thousand iterations per point, continuing into floating-point subnormal
   values. Zero and NaN never terminate. A direct Node reproduction using the
   installed function took 7,296 ms for factor 10 versus 2.1 ms for factor 16
   over 256 × 128 points. This measures visibility computation, not total
   product loading.
2. `StructuredGrid.getMinVisibleZoom` allocates a retained-grid-sized array but
   loops over `ni * thin_x` and `nj * thin_y`, indexing rows with `ni`.
   Coarse thinning still visits discarded points, overwrites following rows,
   and performs out-of-bounds writes. For example, thinning a 9 × 5 grid with
   factor 256 and maximum zoom 7 retains 3 × 2 points; their correct minimum
   zooms are `[1, 7, 6, 7, 7, 7]`.

The fix in
[`StructuredGridThinning.js`](../frontend/external/autumnplot-gl-extensions/src/StructuredGridThinning.js)
replaces the two affected base-class methods during renderer startup. It
normalizes positive factors upward to powers of two, uses integer strides
when the map maximum zoom is fractional, and calculates visibility from small
per-axis tables over only the retained points. Invalid factors fail early.

The installation runs even with `webnmap.rendererOptimizations=off`. Plain
`apgl.Barbs`, `createSharedBarbs`, and structured station plots receive the same
fix. Unstructured station grids retain their separate thinning implementation.
Product definitions, full-resolution wind fields, lazy knot conversion, and
wind orientation flags retain their existing behavior. In particular, the
settings in `dynamicalUpperAir.js` need no individual workaround.

Smaller factors still request more geometry and texture storage. At the app's
maximum zoom of 7, factors 64, 128 and 256 retain roughly all, one quarter and
one sixteenth of a structured grid, respectively. The fix removes pathological
calculations; it does not impose a density cap or eliminate the cost of drawing
more barbs.

## Validation

The focused Vitest run passed 65 tests across seven suites, including 39 new
regressions using the installed library's actual Lambert/latitude-longitude
grids and vector fields. Coverage compares retained points against the original
full-grid zoom lattice; verifies lazy converted wind samples and earth-relative
flags; and exercises arbitrary factors, fractional maximum zoom, row indexing,
invalid inputs, shared resources and renderer disposal.

The production build passed with the existing webpack asset-size warnings.

The final headless Firefox run on a synthetic 256 × 128 grid measured visibility
preparation as follows (single runs, millisecond timer resolution):

| Requested factor | Upstream | Fixed |
| --- | ---: | ---: |
| 10 | 6,975 ms | 1 ms |
| 64 | 2 ms | <1 ms |
| 200 | 4,706 ms | 1 ms |
| 256 | 3 ms | <1 ms |
| 1024 | 8 ms | <1 ms |

All ten WebGL2 setup/render/disposal checks passed: five factors with both
ordinary and shared barbs. A cleared-frame control verified transparent black
readback; each rendered case produced visible glyph pixels and no WebGL errors.
Matching ordinary/shared cases produced equal pixel counts, as did normalized
factors 200 and 256. These are synthetic renderer checks, not measurements of
end-to-end forecast download time. The initial cold small-grid render took
78 ms; remaining setup/render checks took 37–50 ms.
Results: [barb-thinning-20261125.json](benchmarks/barb-thinning-20261125.json).

The browser regression is reproducible from `frontend`:

```bash
node node_modules/webpack-cli/bin/cli.js --config scripts/barb-thinning-smoke.webpack.cjs
```

Serve `/tmp/webnmap-barb-thinning` with a page containing a 256 × 256 canvas
and `/smoke.js`. The script publishes `window.barbThinningReport`, compares
upstream and fixed visibility work, and checks rendered pixels and WebGL errors
for factors 10, 64, 200, 256 and 1024 with both ordinary and shared barbs.
It exercises the actual renderer startup path with optional optimizations off.

Reload the frontend after updating it. No backend restart or data conversion
is required.
