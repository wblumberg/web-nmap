"""Plot a local SPC SfcOA analysis using the production JavaScript/WASM diagnostics.

Requires scientific Python (xarray, scipy, matplotlib, cartopy, pyproj, metpy),
Node, and the built frontend/src/wasm/diagnostics2d.wasm. Natural Earth outlines
are downloaded by Cartopy on first use. No source dataset is modified.
Run from the repository root: python -m tools.plot_sfcoa_diagnostics
"""
import argparse
import json
import shutil
import subprocess
import tempfile
from pathlib import Path

import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.collections import LineCollection
from matplotlib.lines import Line2D
import cartopy.crs as ccrs
import cartopy.feature as cfeature
import numpy as np
import pyproj
import xarray as xr
from scipy.ndimage import gaussian_filter

ROOT = Path(__file__).resolve().parents[1]
KT = 3600 / 1852


def smooth(values, sigma):
    """Normalize over valid neighbors; preserve the original missing-data mask."""
    valid = np.isfinite(values)
    weights = gaussian_filter(valid.astype(float), sigma, mode='nearest')
    result = gaussian_filter(np.where(valid, values, 0).astype(float), sigma, mode='nearest')
    np.divide(result, weights, out=result, where=weights > 0)
    return np.where(valid & (weights > 0), result, np.nan).astype('<f4')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--store', type=Path, help='Explicit local SfcOA Zarr store; defaults to newest final analysis')
    parser.add_argument('--output', type=Path, default=ROOT / 'docs/plots/sfcoa-diagnostics')
    parser.add_argument('--sigma-km', type=float, default=15, help='Gaussian input smoothing sigma in projected km; 0 disables')
    parser.add_argument('--divergence-display-sigma-km', type=float, default=30, help='Additional smoothing of divergence contours only; 0 disables')
    parser.add_argument('--node', default=shutil.which('node') or '/opt/miniforge3/envs/webnmap/bin/node')
    args = parser.parse_args()
    if not np.isfinite(args.sigma_km) or args.sigma_km < 0:
        parser.error('--sigma-km must be finite and nonnegative')
    if not np.isfinite(args.divergence_display_sigma_km) or args.divergence_display_sigma_km < 0:
        parser.error('--divergence-display-sigma-km must be finite and nonnegative')
    if args.store is None:
        candidates = list(Path('/data/store/grid/spc/sfcoa-hrrr').glob('*final*.zarr'))
        if not candidates:
            parser.error('No local final SfcOA stores; supply --store')
        # Break ties for republished analyses by publication time, not hash order.
        args.store = max(candidates, key=lambda p: (p.name.split('_final_')[0], p.stat().st_mtime))
    ds = xr.open_zarr(args.store, consolidated=False)
    grid = {k: ds.attrs[k] for k in ['grid_type', 'ni', 'nj', 'proj_params']}
    p = grid['proj_params']
    x = np.linspace(p['x_first'], p['x_last'], grid['ni'])
    y = np.linspace(p['y_first'], p['y_last'], grid['nj'])
    dx, dy = x[1] - x[0], y[1] - y[0]
    sigma = (args.sigma_km * 1000 / abs(dy), args.sigma_km * 1000 / abs(dx))
    shape = (len(y), len(x))
    fields = {}
    for level in [850, 250]:
        for short, source in [('u', 'uwin'), ('v', 'vwin'), ('t', 'tmpk'), ('h', 'hght')]:
            key = f'{source}_{level}mb'
            expected = {'u': 'm s-1', 'v': 'm s-1', 't': 'K', 'h': 'm'}[short]
            if ds[key].attrs.get('units') != expected:
                raise ValueError(f'Unexpected units for {key}: {ds[key].attrs.get("units")}')
            fields[f'{short}{level}'] = smooth(ds[key].transpose('y', 'x').values, sigma)
    with tempfile.TemporaryDirectory(prefix='sfcoa-diagnostics-') as tmp:
        work = Path(tmp)
        (work / 'request.json').write_text(json.dumps({'grid': grid}))
        for name, values in fields.items():
            values.tofile(work / f'{name}.f32')
        subprocess.run([args.node, str(ROOT / 'frontend/scripts/sfcoa-diagnostic-fields.mjs'), tmp], check=True)
        diagnostics = {name: np.fromfile(work / f'{name}.f32', dtype='<f4').reshape(shape)
                       for name in ['advection', 'divergence', 'totalDeformation', 'dilatationAxis', 'contractionAxis']}
        wasm_report = json.loads((work / 'wasm-report.json').read_text())

    proj = pyproj.Proj(**{k: v for k, v in p.items() if k not in ['x_first', 'x_last', 'y_first', 'y_last']})
    # Independent, real-data interior-patch check against MetPy and PyProj.
    from metpy.calc import vector_derivative, geospatial_gradient
    from metpy.units import units
    verification = {}
    region = (slice(len(y)//2 - 40, len(y)//2 + 41), slice(len(x)//2 - 40, len(x)//2 + 41))
    xx, yy = np.meshgrid(x[region[1]], y[region[0]])
    lon, lat = proj(xx, yy, inverse=True)
    factors = proj.get_factors(lon, lat)
    gamma = np.deg2rad(factors.meridian_convergence)
    k = (np.asarray(factors.parallel_scale) + factors.meridional_scale) / 2
    interior = (slice(2, -2), slice(2, -2))
    for level in [850, 250]:
        ue, vn = fields[f'u{level}'][region].astype(float), fields[f'v{level}'][region].astype(float)
        u, v = ue*np.cos(gamma) - vn*np.sin(gamma), ue*np.sin(gamma) + vn*np.cos(gamma)
        a, b, c, d = [q.magnitude for q in vector_derivative(u*units('m/s'), v*units('m/s'),
                         dx=dx*units.m, dy=dy*units.m, parallel_scale=k, meridional_scale=k)]
        if level == 850:
            gx, gy = [q.magnitude for q in geospatial_gradient(fields['t850'][region].astype(float)*units.K,
                        dx=dx*units.m, dy=dy*units.m, parallel_scale=k, meridional_scale=k)]
            expected = {'advection': -u*gx-v*gy, 'totalDeformation': np.hypot(a-d, b+c),
                        'dilatationAxis': (0.5*np.arctan2(b+c, a-d)-gamma) % np.pi}
        else:
            expected = {'divergence': a+d}
        for name, reference in expected.items():
            observed = diagnostics[name][region][interior]
            reference = reference[interior]
            error = observed-reference
            if 'Axis' in name:
                error = (error+np.pi/2) % np.pi-np.pi/2
            finite = np.isfinite(error)
            if not finite.any():
                raise ValueError(f'No finite reference samples for {name}')
            maximum = float(np.max(np.abs(error[finite])))
            tolerance = 2e-6 if 'Axis' in name else 2e-9
            if maximum > tolerance:
                raise AssertionError(f'{name}: error {maximum} > {tolerance}')
            verification[name] = {'max_absolute_error': maximum, 'samples': int(finite.sum()), 'tolerance': tolerance}

    args.output.mkdir(parents=True, exist_ok=True)
    globe = ccrs.Globe(semimajor_axis=p['a'], semiminor_axis=p['b'], ellipse=None)
    crs = ccrs.LambertConformal(central_longitude=p['lon_0'], central_latitude=p['lat_0'],
                              standard_parallels=(p['lat_1'], p['lat_2']), globe=globe)
    valid = ds.attrs['valid_time'].replace('T', ' ').replace(':00Z', ' UTC')
    note = (f'Native 3 km grid • Gaussian input smoothing σ={args.sigma_km:g} km • production WASM diagnostics\n'
            'Height / temperature contours: dam / °C • wind barbs: kt • missing source cells masked')

    def base(title, subtitle):
        fig = plt.figure(figsize=(16, 10.5), facecolor='white')
        ax = fig.add_axes([.035, .115, .93, .76], projection=crs)
        ax.set_xlim(x[0], x[-1]); ax.set_ylim(y[0], y[-1])
        ax.set_facecolor('#f5f5f5')
        ax.coastlines('50m', linewidth=.65, color='#555555', zorder=3)
        ax.add_feature(cfeature.BORDERS.with_scale('50m'), linewidth=.55, edgecolor='#666666', zorder=3)
        ax.add_feature(cfeature.STATES.with_scale('50m'), linewidth=.4, edgecolor='#888888', zorder=3)
        fig.text(.045, .96, title, fontsize=19, weight='bold')
        fig.text(.045, .928, f'SPC SfcOA / HRRR • {valid} • {ds.attrs.get("analysis_revision", "unknown")} analysis', fontsize=12)
        fig.text(.045, .899, subtitle, fontsize=10)
        fig.text(.045, .023, note, fontsize=9, color='#555555')
        return fig, ax

    def contours(ax, values, levels, color, width=1, style='solid', labels=True):
        cs = ax.contour(x, y, values, levels=levels, colors=color, linewidths=width, linestyles=style, zorder=4)
        if labels:
            ax.clabel(cs, inline=True, fontsize=7, fmt='%g', inline_spacing=3)
        return cs

    def barbs(ax, level):
        skip = (slice(18, None, 45), slice(18, None, 45))
        bx, by = np.meshgrid(x[skip[1]], y[skip[0]])
        blon, blat = proj(bx, by, inverse=True)
        # PlateCarree vector transform rotates the stored east/north winds to the map.
        ax.barbs(blon, blat, fields[f'u{level}'][skip]*KT, fields[f'v{level}'][skip]*KT,
                 transform=ccrs.PlateCarree(), length=4, linewidth=.45, zorder=5)

    def save(fig, name):
        for extension in ['png', 'pdf']:
            fig.savefig(args.output / f'{name}.{extension}', dpi=170)
        plt.close(fig)

    fig, ax = base('850 mb • temperature advection', 'Black: height every 3 dam • red dashed: temperature every 4°C • barbs: winds')
    fill = ax.pcolormesh(x, y, diagnostics['advection']*3600, cmap='RdBu_r', vmin=-4, vmax=4, shading='auto', rasterized=True)
    contours(ax, fields['h850']/10, np.arange(90, 181, 3), '#202020', 1)
    contours(ax, fields['t850']-273.15, np.arange(-40, 45, 4), '#b2182b', .8, 'dashed')
    barbs(ax, 850)
    fig.colorbar(fill, ax=ax, orientation='horizontal', fraction=.045, pad=.025, extend='both', label='Temperature advection (°C h⁻¹); positive = warming')
    save(fig, '850-temperature-advection')

    fig, ax = base('250 mb • wind speed and divergence', 'Black: height every 12 dam • purple: divergence ±4, 8, 16 × 10⁻⁵ s⁻¹ (negative dashed) • barbs: winds')
    fill = ax.pcolormesh(x, y, np.hypot(fields['u250'], fields['v250'])*KT, cmap='YlGnBu', vmin=20, vmax=180, shading='auto', rasterized=True)
    contours(ax, fields['h250']/10, np.arange(900, 1201, 12), '#202020', 1)
    display_sigma = (args.divergence_display_sigma_km*1000/abs(dy), args.divergence_display_sigma_km*1000/abs(dx))
    display_divergence = smooth(diagnostics['divergence'], display_sigma)
    for levels, style in [([-16, -8, -4], 'dashed'), ([4, 8, 16], 'solid')]:
        contours(ax, display_divergence*1e5, levels, '#9b179e', .8, style)
    barbs(ax, 250)
    fig.text(.045, .075, f'Divergence contours additionally smoothed with Gaussian σ={args.divergence_display_sigma_km:g} km for full-domain readability.', fontsize=9)
    fig.colorbar(fill, ax=ax, orientation='horizontal', fraction=.045, pad=.025, extend='both', label='Wind speed (kt)')
    save(fig, '250-wind-divergence')

    fig, ax = base('850 mb • temperature and deformation axes', 'Red: temperature every 4°C • blue: dilatation axis • amber: contraction axis • perpendicular, unoriented axes')
    contours(ax, fields['t850']-273.15, np.arange(-40, 45, 4), '#b2182b', 1)
    skip = (slice(18, None, 32), slice(18, None, 32))
    bx, by = np.meshgrid(x[skip[1]], y[skip[0]])
    blon, blat = proj(bx, by, inverse=True)
    strength = diagnostics['totalDeformation'][skip]
    geod = pyproj.Geod(a=p['a'], b=p['b'])
    for name, color, linestyle in [('dilatationAxis', '#1267a5', 'solid'), ('contractionAxis', '#cc8800', 'solid')]:
        angle = diagnostics[name][skip]
        mask = np.isfinite(angle) & (strength >= 1e-5)
        azimuth = 90-np.rad2deg(angle[mask])
        # Geodesic endpoints respect earth-relative axis angles at each glyph.
        half_length = np.full(mask.sum(), 26000.)
        lon1, lat1, _ = geod.fwd(blon[mask], blat[mask], azimuth, half_length)
        lon2, lat2, _ = geod.fwd(blon[mask], blat[mask], azimuth+180, half_length)
        x1, y1 = proj(lon1, lat1); x2, y2 = proj(lon2, lat2)
        segments = np.stack([np.stack([x1, y1], axis=-1), np.stack([x2, y2], axis=-1)], axis=1)
        ax.add_collection(LineCollection(segments, colors=color, linewidths=.9, linestyles=linestyle, zorder=5))
    ax.legend(handles=[Line2D([], [], color='#1267a5', label='Dilatation'), Line2D([], [], color='#cc8800', label='Contraction')], loc='lower left', framealpha=.95)
    fig.text(.045, .082, 'Axes sampled every 96 km; fixed 52 km glyphs; shown where total deformation ≥ 1 × 10⁻⁵ s⁻¹. Length does not encode magnitude.', fontsize=10)
    save(fig, '850-deformation-axes')

    report = {'store': str(args.store.resolve()), 'valid_time': ds.attrs['valid_time'], 'revision': ds.attrs.get('analysis_revision'),
              'grid': grid, 'source_sha256': ds.attrs.get('source_sha256'), 'source_coordinate_max_residual_m': ds.attrs.get('coordinate_max_residual_m'),
              'geometry': 'Regular grid between API/Autumnplot endpoints, matching production diagnostic geometry',
              'smoothing': {'sigma_projected_km': args.sigma_km, 'sigma_cells_yx': sigma, 'method': 'Gaussian normalized over valid neighbors; original missing mask retained; applied to physical input fields before differentiation'},
              'divergence_display_smoothing_sigma_km': args.divergence_display_sigma_km,
              'wasm': wasm_report, 'metpy_patch_verification': verification,
              'statistics': {name: {'finite_fraction': float(np.isfinite(a).mean()), 'percentiles_1_50_99': np.nanpercentile(a, [1, 50, 99]).tolist()} for name, a in diagnostics.items()}}
    (args.output / 'provenance.json').write_text(json.dumps(report, indent=2)+'\n')
    print(json.dumps({'output': str(args.output), 'store': str(args.store), 'verification': verification}, indent=2))


if __name__ == '__main__':
    main()
