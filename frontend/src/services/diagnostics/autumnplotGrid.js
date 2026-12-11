/** Serialize public Autumnplot grid properties without copying its GL caches. */
export function describeDiagnosticGrid(grid, overrides = {}) {
    if (!grid) throw new Error('A diagnostic grid is required');
    if (grid.grid_type) return {...grid, ...overrides};
    if (grid.type === 'latlon') return {
        grid_type: 'plate_carree', ni: grid.ni, nj: grid.nj,
        lon_min: grid.ll_lon, lon_max: grid.ur_lon,
        lat_min: grid.ll_lat, lat_max: grid.ur_lat, ...overrides,
    };
    if (grid.type === 'lcc') return {
        grid_type: 'lambert', ni: grid.ni, nj: grid.nj,
        proj_params: {lon_0: grid.lon_0, lat_0: grid.lat_0,
            lat_1: grid.lat_std[0], lat_2: grid.lat_std[1], a: grid.a, b: grid.b,
            x_first: grid.ll_x, x_last: grid.ur_x, y_first: grid.ll_y, y_last: grid.ur_y},
        ...overrides,
    };
    throw new Error(`Autumnplot grid ${grid.type} is not supported for diagnostics`);
}
