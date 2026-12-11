# Weather layers stop rendering after product replacement

## Reproduced failure

After rendering and removing wind products, subsequent scalar weather products
can produce no pixels while the MapLibre basemap remains usable. The problem
is shared WebGL vertex state, independent of the component-loading prototype.

Autumnplot's shader programs enable the vertex attributes needed by each draw.
They do not disable other attributes enabled by the previous plot. Deleting a
plot's buffer can therefore leave an enabled vertex attribute without a valid
buffer on the default vertex array object (VAO). A later plot using fewer
attributes inherits that state. Firefox reports, for example:

```text
drawArraysInstanced: Vertex attrib array 2 is enabled but has no buffer bound.
```

This is a WebGL validation warning rather than a thrown JavaScript error.
MapLibre's own vertex arrays can remain usable while custom weather draws fail.
Reloading the page recreates the GL context and its state.

## Fix

- Each weather MultiPlotLayer and scatterometer layer owns a private VAO.
- Each render disables leftover vertex attributes and resets instancing
  divisors before Autumnplot binds the current plot's data.
- The caller's VAO is restored in a `finally` block, including on rendering
  errors. Removing a layer deletes its private VAO exactly once.
- WebGL2 uses its native vertex-array API. WebGL1 can use the OES vertex-array
  and ANGLE instancing extensions.
- Raster now receives the same owned image/mask/colormap/shader cleanup as
  ContourFill. Previously disposal was installed only on ContourFill, which
  does not cover its sibling Raster class.
- Cached domain buffers remain owned by their grid. Existing wind cleanup is
  retained: upstream creates temporary thinned grids for billboard setup, whose
  buffers and rotation texture belong to that setup. They must still be freed.

Implementation: [vertex-state guard](../frontend/external/autumnplot-gl-extensions/src/RendererState.js),
[MultiPlotLayer](../frontend/external/autumnplot-gl-extensions/src/MultiPlotLayer.js),
[scatterometer layers](../frontend/external/autumnplot-gl-extensions/src/index.js), and
[raster disposal](../frontend/external/autumnplot-gl-extensions/src/RendererLifecycle.js).

## Validation

The real Firefox WebGL2 regression repeats raster, filled-contour and wind
products on one context and grid, checking nonzero rendered pixels, GL errors,
and live buffers/textures/programs/shaders after removal.

Both barb-sharing modes pass 20 cycles (60 product loads each). The only
remaining allocations are the two reusable domain buffers. No frame textures,
programs or shaders accumulate. A control that bypasses vertex isolation on
the same build fails on the next raster after the first wind removal. This
isolates the state leak from data delivery and worker scheduling.

Unit coverage checks caller-state preservation, instancing resets, error
restoration, WebGL1 extension dispatch, repeated VAO creation/removal and
repeated raster disposal without deleting cached domain buffers.

The production build passes with the existing asset-size warnings. The full
frontend test run has 400 passing tests and the same six unrelated failing
suites: three stale imports, a missing Worker mock in the satellite-colormap
suite, and existing forecast-suite/MRMS catalog expectation mismatches.

Browser results: [renderer-lifecycle-20261119.json](benchmarks/renderer-lifecycle-20261119.json).

Build the browser regression bundle from `frontend` with:

```bash
node node_modules/webpack-cli/bin/cli.js --config scripts/renderer-lifecycle-smoke.webpack.cjs
```

Serve `/tmp/webnmap-renderer-lifecycle` with a page containing a 256×256 canvas
and `/smoke.js`. Results are exposed as `window.rendererLifecycleReport`.
`?sharing=off` exercises ordinary barbs; `?vertexIsolation=off` intentionally
reproduces the old unguarded draw path. This switch exists only in the smoke
harness and does not change application settings.

Reload the app once after updating the frontend to pick up the fix. No backend
restart or data conversion is required. The synthetic regression establishes
this failure mechanism; other session failures would still need a diagnostic
capture from the failing session.
