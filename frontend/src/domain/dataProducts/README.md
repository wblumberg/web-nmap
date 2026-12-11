These files know about autumnplot-gl and colormaps, and NOTHING ELSE.

The dataset selector displays each product's label, group, and data keys. Product
definitions may also specify a plain-text `description` string to explain the
displayed fields and overlays, and a `metadata` object of display labels and
plain-text or numeric values for additional details. Descriptions and metadata
are optional; add them only when their scientific and rendering details have
been verified against the product.
For example, see `dynamical_suite_upper_air_500hpa_grid` in
`dynamicalUpperAir.js`.

The selector's palette previews come from the existing plotting options and
legends; product definitions do not need separate preview color lists. Webpack
generates `config/productPreviews.generated.json` before compilation and watches
the generator's product and palette dependencies. To regenerate it separately,
run `npm run build:product-previews` from `frontend`.

The generator inspects plotting recipes with placeholder fields and inert plot
components, without fetching data or preparing/rendering layers. The selector
loads the generated metadata on demand and shows stacked swatches for compound
products, line samples for contours, and expanded legends on hover or keyboard
focus. Products whose colors require actual data show a neutral indicator;
normal map rendering can supply their preview metadata afterward.


SPC SfcOA-HRRR products use native analysis field names and analysis valid times:

- `sfcoaHrrr.js`: scalar diagnostic fills and the existing MLCAPE/MLCIN product.
- `sfcoaHrrrComposite.js`: MLCAPE/effective bulk wind difference, SCP/Bunkers
  right-moving storm motion/red MLCIN hatching, and effective STP/blue MLCIN
  hatching. These follow `composite.js` contour palettes and line weights.
- `sfcoaHrrrMesoanalysis.js`: 18 native-field adaptations of the mesoanalysis
  upper-air, shear, crossover, CAPE, dewpoint, MSLP, and height-contour recipes.
- `sfcoaHrrrStyles.js`: common contour/label colors, missing-data handling,
  m/s-to-knots conversion, legends, and procedural hatching settings.

SCP MLCIN hatching uses light-to-dark red bands at ≤−40, ≤−80, ≤−120, and
≤−160 J/kg. Exact thresholds belong to the stronger band. Zero, positive,
missing, nonfinite, and sentinel CIN values are masked; no hatching layer is
created when no qualifying CIN exists. The SCP and storm-motion overlays
remain visible when CIN is absent. Storm motion uses native
`supercell_right_mover_u/v`, light brown barbs, knots, and earth-relative winds.

STP uses `stp_eff` and the existing CAPE/CIN cyan (−100 to <−50 J/kg) and blue
(<−100 J/kg) hatching. CIN remains unsmoothed to keep missing and zero cells
masked. CAPE, SCP, STP, and magnitude contours use the existing binomial
smoothing. Contour labels use the same explicit color as their line.

Upper-air recipes use native geopotential height in meters, temperature in °C,
and earth-relative wind barbs in knots. MSLP overlays convert Pa to hPa.
Standalone shear products retain the legacy minimum barb speeds and palettes.
The existing filled MLCAPE and dewpoint products already cover those legacy
recipes. QG omega recipes are not registered for SPC: their vorticity/temperature
forcing inputs are absent from the native ingest. Forecast/ensemble products
remain tied to their original forecast sources.


SPC working grids use the shared Float16 constructor, including smoothing,
wind conversion, CIN masks, and upper-air/pressure contour preparation. The
smoother retains two half-precision buffers across passes. Native pressure
arrays are backed in hPa and exposed in Pa through lazy expressions; convert
these with field arithmetic or `scalarField(..., {scale: 0.01})` before
materializing an hPa grid. Avoid `renderCPU()` on a physical Pa expression,
because Pa can exceed the Float16 maximum before display conversion.


The shared `smooth2D` now returns Float16 by default for all data sources. It
uses the initialized WebAssembly kernel and otherwise falls back to the same
JavaScript half-precision algorithm. See `../wasm/README.md` for build commands,
benchmarks, and numerical/memory behavior. `ArrayType=Float32Array` is no longer
supported; callers should convert to suitable display units before smoothing.


The shared smoother supports a configurable physical width. Use
`smooth2D(data, ni, nj, {fwhmKm: 20, gridSpacingKm: 3})` for binomial smoothing
on a square grid, or supply `dxKm` and `dyKm` separately. Passing
`{fwhmKm: 20, grid}` infers spacing for projected Lambert grids. The original
numeric fourth argument continues to mean a binomial pass count. See the WASM
README for Gaussian alternatives and full examples.

SPC now uses Gaussian contour smoothing, with the current 40 km width preserved.
Set `SPC_CONTOUR_SMOOTHING_METHOD` and `SPC_CONTOUR_FWHM_KM` in
`sfcoaHrrrStyles.js`. For fixed 25/49-point neighborhoods use
`{method: 'gaussian', kernelSize: 5}` or `kernelSize: 7` in `smooth2D`, or
`{smooth: {kernelSize: 7}}` in `scalarField`. For resolution-independent strength,
prefer the physical-width option. Fixed 5×5/7×7 kernels on a 3 km grid provide
much less smoothing than a 40 km filter. See the WASM README for numerical,
masking, memory, and benchmark details.

`surface_obs_weather_only` in `point.js` is the METAR/SAO present-weather-only
station model: `wnum` supplies a centered magenta weather symbol at font size
16, with no wind, sky cover, temperature, pressure, or station identifier.
Observations without a drawable present-weather symbol are omitted.

`pressure_centers_grey_forecast`, `pressure_centers_grey_ensemble`, and
`pressure_centers_grey_sfcoa` in `pressureCenters.js` provide a separate dark
grey MSLP overlay. Isobars, H/L, and values use #454545; center symbols use size
16 and pressure values size 11. The Basic pressure-center products retain their
existing styling. All variants share the existing hPa conversion and extrema
preparation, including the GPU bicubic contour renderer and its worker fallback.

`griddedGuidance.js` defines sample products for:

- NOHRSC 6/24/48/72-hour analyzed snowfall, in inches (Winter Weather).
- NCEP Stage IV 1/6/24-hour precipitation, in inches (Precipitation).
- GTG column maximum EDR and native levels near 18,000/30,000 ft MSL
  (Aviation Guidance). Colors represent numeric EDR, not aircraft-specific
  turbulence severity categories.

The matching backend catalog reads completed native stores under
`WEBNMAP_GUIDANCE_ROOT` (default `/data/store/grid/guidance`). It maps semantic
product keys to the ingest's parameter/altitude identities. Unavailable fields
are excluded from the selector; incomplete stores are ignored and later analysis
revisions replace earlier ones in the inventory. GTG requests retain exact
cycle/lead identity and may be filtered by the product's required fields.

Stage IV uses `PolarStereographicGrid` in autumnplot-gl-extensions. The native
sphere/ellipsoid, standard parallel, orientation and projected extents are
preserved; data are not resampled onto a geographic rectangle. Forward and
inverse coordinates are checked against independent pyproj fixtures.
