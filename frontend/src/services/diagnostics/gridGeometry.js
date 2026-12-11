/** Physical metrics for regular geographic and conformal Lambert grids.
 * Row-major axes may increase or decrease. All projected coordinates are metres.
 */
const RAD = Math.PI / 180;
const DEFAULT_RADIUS = 6371229;
const finite = value => typeof value === 'number' && Number.isFinite(value);

function axis(values, first, last, count, name, unwrap = false) {
    if (values != null) {
        if (values.length !== count) throw new Error(`${name} axis length does not match grid`);
        const result = Float64Array.from(values);
        if (unwrap) for (let i = 1; i < count; i++) {
            while (result[i] - result[i - 1] > 180) result[i] -= 360;
            while (result[i] - result[i - 1] < -180) result[i] += 360;
        }
        first = result[0]; last = result[count - 1];
        const step = (last - first) / (count - 1);
        for (let i = 0; i < count; i++) {
            if (!finite(result[i]) || Math.abs(result[i] - first - i * step) > Math.max(1e-8, Math.abs(step) * 1e-5)) {
                throw new Error(`${name} axis must be finite and uniformly spaced`);
            }
        }
    }
    if (!finite(first) || !finite(last) || first === last) throw new Error(`${name} axis needs distinct finite endpoints`);
    return {first, last, step: (last - first) / (count - 1)};
}

function ellipsoid(grid) {
    const p = grid.proj_params ?? {};
    const a = p.a ?? grid.earthRadius ?? DEFAULT_RADIUS;
    const b = p.b ?? a;
    if (!finite(a) || !finite(b) || b <= 0 || a < b) throw new Error('Invalid spherical/oblate Earth axes');
    return {a, b, e2: 1 - b * b / (a * a), e: Math.sqrt(1 - b * b / (a * a))};
}

function projectedDerivative(array, i, stride, position, length, step) {
    if (position === 0) return (-3 * array[i] + 4 * array[i + stride] - array[i + 2 * stride]) / (2 * step);
    if (position === length - 1) return (3 * array[i] - 4 * array[i - stride] + array[i - 2 * stride]) / (2 * step);
    return (array[i + stride] - array[i - stride]) / (2 * step);
}

export function createGridGeometry(grid) {
    const nx = grid.ni, ny = grid.nj;
    if (!Number.isInteger(nx) || !Number.isInteger(ny) || nx < 3 || ny < 3 || nx * ny > 2 ** 26) {
        throw new Error('Diagnostics require grid dimensions >=3 and at most 2^26 cells');
    }
    const earth = ellipsoid(grid);
    if (['plate_carree', 'latlon'].includes(grid.grid_type)) {
        const lon = axis(grid.longitudes, grid.lon_min, grid.lon_max, nx, 'Longitude', true);
        const lat = axis(grid.latitudes, grid.lat_min, grid.lat_max, ny, 'Latitude');
        if (Math.min(lat.first, lat.last) < -90 || Math.max(lat.first, lat.last) > 90) throw new Error('Latitude outside -90..90');
        let wrap = 0;
        if (grid.periodicLongitude !== false) {
            if (Math.abs(Math.abs(lon.step) * nx - 360) < 1e-6) wrap = 1;
            else if (Math.abs(Math.abs(lon.step) * (nx - 1) - 360) < 1e-6) wrap = 2;
            else if (grid.periodicLongitude === true) throw new Error('Periodic longitude requires a complete 360-degree axis');
        }
        if (wrap === 2 && nx < 4) throw new Error('A duplicate global seam needs at least three unique longitudes');
        const metrics = new Float64Array(ny * 3);
        for (let y = 0; y < ny; y++) {
            const phi = (lat.first + y * lat.step) * RAD;
            const cos = Math.cos(phi), sin = Math.sin(phi);
            const w = Math.sqrt(1 - earth.e2 * sin * sin);
            const N = earth.a / w, M = earth.a * (1 - earth.e2) / (w * w * w);
            // d(log(N cos(phi)))/d(phi), divided by meridional radius M.
            const connection = (earth.e2 * sin * cos / (1 - earth.e2 * sin * sin) - sin / cos) / M;
            metrics.set(Math.abs(cos) < 1e-12 ? [NaN, NaN, NaN] : [1 / (N * cos), 1 / M, connection], y * 3);
        }
        return {nx, ny, mode: 0, dx: lon.step * RAD, dy: lat.step * RAD, wrap, metrics,
            earth, axes: {longitude: lon, latitude: lat}, axisConvention: 'counterclockwise from east, modulo pi'};
    }
    if (!['lambert', 'lcc'].includes(grid.grid_type)) throw new Error(`Unsupported diagnostic grid: ${grid.grid_type}`);
    const p = grid.proj_params ?? {};
    for (const key of ['lat_0','lon_0','lat_1']) if (!finite(p[key])) throw new Error(`LCC requires ${key}`);
    const phi0 = p.lat_0 * RAD, phi1 = p.lat_1 * RAD, phi2 = (p.lat_2 ?? p.lat_1) * RAD;
    if ([phi0,phi1,phi2].some(v => Math.abs(v) >= Math.PI / 2)) throw new Error('LCC reference latitudes must be strictly between poles');
    const {a, e, e2} = earth;
    const t = phi => Math.tan(Math.PI / 4 - phi / 2) / Math.pow((1 - e * Math.sin(phi)) / (1 + e * Math.sin(phi)), e / 2);
    const m = phi => Math.cos(phi) / Math.sqrt(1 - e2 * Math.sin(phi) ** 2);
    const n = Math.abs(phi1 - phi2) < 1e-12 ? Math.sin(phi1) : Math.log(m(phi1) / m(phi2)) / Math.log(t(phi1) / t(phi2));
    if (!finite(n) || Math.abs(n) < 1e-10) throw new Error('LCC cone is degenerate');
    const F = m(phi1) / (n * Math.pow(t(phi1), n));
    const rho0 = a * F * Math.pow(t(phi0), n);
    const xs = axis(grid.xCoordinates, p.x_first, p.x_last, nx, 'Projected x (metres)');
    const ys = axis(grid.yCoordinates, p.y_first, p.y_last, ny, 'Projected y (metres)');
    const falseEasting = p.x_0 ?? 0, falseNorthing = p.y_0 ?? 0;
    if (!finite(falseEasting) || !finite(falseNorthing)) throw new Error('Invalid LCC false origin');
    const scale = new Float64Array(nx * ny);
    // LCC metrics: k, dk/dx, dk/dy, grid-x angle relative to true east.
    const metrics = new Float64Array(nx * ny * 4);
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
        const i = y * nx + x;
        const px = xs.first + x * xs.step - falseEasting;
        const py = rho0 - (ys.first + y * ys.step - falseNorthing);
        const rho = Math.sign(n) * Math.hypot(px, py);
        if (Math.abs(rho) < 1e-8) {scale[i] = NaN; metrics[i * 4 + 3] = NaN; continue;}
        const theta = Math.atan2(Math.sign(n) * px, Math.sign(n) * py);
        const tp = Math.pow(rho / (a * F), 1 / n);
        let phi = Math.PI / 2 - 2 * Math.atan(tp);
        let converged = false;
        for (let iteration = 0; iteration < 20; iteration++) {
            const next = Math.PI / 2 - 2 * Math.atan(tp * Math.pow((1 - e * Math.sin(phi)) / (1 + e * Math.sin(phi)), e / 2));
            if (Math.abs(next - phi) < 1e-13) {phi = next; converged = true; break;}
            phi = next;
        }
        scale[i] = converged ? n * rho / (a * m(phi)) : NaN;
        if (!finite(scale[i]) || scale[i] <= 0) scale[i] = NaN;
        metrics[i * 4 + 3] = -theta;
    }
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
        const i = y * nx + x;
        metrics[i * 4] = scale[i];
        metrics[i * 4 + 1] = projectedDerivative(scale, i, 1, x, nx, xs.step);
        metrics[i * 4 + 2] = projectedDerivative(scale, i, nx, y, ny, ys.step);
    }
    return {nx, ny, mode: 1, dx: xs.step, dy: ys.step, wrap: 0, metrics, earth,
        axes: {x: xs, y: ys}, axisConvention: 'counterclockwise from east, modulo pi'};
}
