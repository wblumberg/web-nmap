# SfcOA diagnostic test plots

Final SPC SfcOA/HRRR analysis valid **2026-11-16 21:00 UTC**, on the native
1799 × 1059 Lambert conformal grid. Diagnostics run through the production
`diagnostics2d.wasm` engine; Cartopy/Matplotlib render the figures.

| Figure | PNG | PDF |
|---|---|---|
| 850 mb height, temperature, winds, temperature advection | [PNG](850-temperature-advection.png) | [PDF](850-temperature-advection.pdf) |
| 250 mb height, wind barbs, speed, purple divergence contours | [PNG](250-wind-divergence.png) | [PDF](250-wind-divergence.pdf) |
| 850 mb temperature and deformation axes | [PNG](850-deformation-axes.png) | [PDF](850-deformation-axes.pdf) |

Temperature advection is °C/hour; positive means warming. Heights are labeled in
dam, temperatures in °C, barbs and speed in knots. Purple divergence contours
are ±4, 8, 16 × 10⁻⁵ s⁻¹, with negative values dashed. Deformation axes are
earth-relative: blue is dilatation, amber is contraction. They are unoriented
lines, sampled every 32 grid cells (96 km in projected coordinates), drawn with
fixed 52 km geodesic lengths where total deformation is at least 10⁻⁵ s⁻¹.
Glyph length does not represent strength.

Physical input fields receive Gaussian smoothing with σ=15 projected km before
differentiation, to limit float16 quantization noise and small-scale clutter.
The divergence contours receive an additional σ=30 projected km display filter.
These are smoothed diagnostics; no grid decimation is used for the calculations
or scalar fills. Original source missing cells remain masked. Source-provided
850 mb values are used as supplied, without an additional below-ground mask.
Geometry uses the regular API/Autumnplot endpoints; source coordinate residuals
and the original source checksum are recorded in [provenance.json](provenance.json).
No source data is modified.

The script independently checks 5,929 interior grid points per diagnostic
against MetPy/PyProj, including the earth-to-grid wind rotation and deformation
axis reference. Errors, calculation timings, units, and input metadata are in
the provenance file. This validates the numerical path, not the meteorological
accuracy of the source analysis.

From the repository root, reproduce these figures with:

```bash
/opt/miniforge3/envs/webnmap/bin/python -m tools.plot_sfcoa_diagnostics \
  --store /data/store/grid/spc/sfcoa-hrrr/sfcoa_hrrr_20261116_2100_final_90ffaef868ba9b52.zarr
```

Omit `--store` to use the newest local final analysis. Use `--output PATH` to
preserve separate runs. Both smoothing steps can be disabled with
`--sigma-km 0 --divergence-display-sigma-km 0`. Run as a module so the repository's
`tools/zarr` directory does not shadow the installed Zarr package.

The Python environment needs NumPy, SciPy, Xarray/Zarr, Matplotlib, Cartopy,
PyProj, and MetPy; Node runs the WASM bridge. Cartopy downloads Natural Earth
50 m outlines on first use. Here “50 m” denotes the 1:50-million map scale.
