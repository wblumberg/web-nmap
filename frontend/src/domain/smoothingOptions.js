/** Resolve binomial passes or a Gaussian stencil from grid/physical settings. */
function passCount(value) {
    if (!Number.isInteger(value) || value < 0 || value > 2147483647) {
        throw new Error('Smoothing passes must be a nonnegative 32-bit integer');
    }
    return value;
}

function projectedSpacing(grid) {
    if (grid?.type !== 'lcc' && grid?.grid_type !== 'lambert') return {};
    const projection = grid.proj_params ?? {};
    const dx = Math.abs((grid.ur_x ?? projection.x_last) - (grid.ll_x ?? projection.x_first)) / (grid.ni - 1) / 1000;
    const dy = Math.abs((grid.ur_y ?? projection.y_last) - (grid.ll_y ?? projection.y_first)) / (grid.nj - 1) / 1000;
    return {dxKm: Number.isFinite(dx) && dx > 0 ? dx : grid.dx,
        dyKm: Number.isFinite(dy) && dy > 0 ? dy : grid.dy};
}


function physicalSpacing(options) {
    const projected = projectedSpacing(options.grid);
    const dxKm = options.dxKm ?? options.gridSpacingKm ?? projected.dxKm ?? options.fallbackSpacingKm;
    const dyKm = options.dyKm ?? options.gridSpacingKm ?? projected.dyKm ?? options.dxKm ?? options.fallbackSpacingKm;
    if (![dxKm, dyKm].every(spacing => Number.isFinite(spacing) && spacing > 0)) {
        throw new Error('Physical smoothing requires positive dxKm/dyKm, gridSpacingKm, or projected grid metadata');
    }
    return {dxKm, dyKm};
}

function gaussianOptions(options) {
    if (options.passes !== undefined) throw new Error('Gaussian smoothing uses one convolution; omit passes');
    if (options.kernelSize !== undefined) {
        if (options.fwhmKm !== undefined) throw new Error('Choose a physical fwhmKm or a fixed kernelSize');
        const size = options.kernelSize;
        if (!Number.isInteger(size) || size < 3 || size > 255 || size % 2 !== 1) throw new Error('kernelSize must be odd, from 3 to 255');
        const radius = (size - 1) / 2;
        const sigma = options.sigmaCells ?? radius / 2;
        if (!Number.isFinite(sigma) || sigma <= 0) throw new Error('sigmaCells must be positive and finite');
        return {method: 'gaussian', radiusX: radius, radiusY: radius, sigmaX: sigma, sigmaY: sigma,
            kernelWidth: size, kernelHeight: size};
    }
    const width = options.fwhmKm;
    if (!Number.isFinite(width) || width < 0) throw new Error('Gaussian fwhmKm must be nonnegative and finite');
    if (width === 0) return {method: 'gaussian', radiusX: 0, radiusY: 0, sigmaX: 0, sigmaY: 0, kernelWidth: 1, kernelHeight: 1};
    const {dxKm, dyKm} = physicalSpacing(options);
    const truncate = options.truncate ?? 3;
    if (!Number.isFinite(truncate) || truncate < 1 || truncate > 6) throw new Error('Gaussian truncate must be from 1 to 6 sigma');
    const sigmaX = width / (2 * Math.sqrt(2 * Math.LN2)) / dxKm;
    const sigmaY = width / (2 * Math.sqrt(2 * Math.LN2)) / dyKm;
    const radiusX = Math.ceil(truncate * sigmaX), radiusY = Math.ceil(truncate * sigmaY);
    if (radiusX > 4096 || radiusY > 4096) throw new Error('Gaussian radius exceeds 4096 cells');
    return {method: 'gaussian', sigmaX, sigmaY, radiusX, radiusY, dxKm, dyKm,
        kernelWidth: radiusX * 2 + 1, kernelHeight: radiusY * 2 + 1};
}

export function resolveSmoothingOptions(options = 3) {
    if (typeof options === 'number') return {passesX: passCount(options), passesY: passCount(options)};
    if (!options || typeof options !== 'object') throw new Error('Invalid smoothing options');
    if (options.method === 'gaussian') return gaussianOptions(options);
    if (options.method !== undefined && options.method !== 'binomial') throw new Error('Unknown smoothing method');
    if (options.kernelSize !== undefined) throw new Error('kernelSize requires method: gaussian');
    if (options.fwhmKm === undefined) {
        const passes = options.passes ?? 3;
        return {passesX: passCount(passes), passesY: passCount(passes)};
    }
    if (options.passes !== undefined) throw new Error('Choose fwhmKm or passes, not both');
    const width = options.fwhmKm;
    if (!Number.isFinite(width) || width < 0) throw new Error('fwhmKm must be nonnegative and finite');
    if (width === 0) return {passesX: 0, passesY: 0};
    const {dxKm, dyKm} = physicalSpacing(options);
    // [1,2,1]/4 has variance 1/2 cell² per pass per axis.
    // FWHM = 2*sqrt(ln(2)*passes)*spacing; choose the nearest integer count.
    const passesFor = spacing => passCount(Math.round(width * width / (4 * Math.LN2 * spacing * spacing)));
    const passesX = passesFor(dxKm), passesY = passesFor(dyKm);
    return {passesX, passesY, dxKm, dyKm,
        actualFwhmXKm: 2 * Math.sqrt(Math.LN2 * passesX) * dxKm,
        actualFwhmYKm: 2 * Math.sqrt(Math.LN2 * passesY) * dyKm};
}
