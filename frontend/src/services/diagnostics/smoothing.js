/** Float64 separable Gaussian input filter. Never round physical temperature
 * back to Float16 before differentiation. Original missing cells stay missing.
 * Scratch is shared across inputs in one calculation, then released.
 */
export function createDiagnosticSmoother(nx, ny, dx, dy, sigmaKm) {
    if (!Number.isFinite(sigmaKm) || sigmaKm < 0) throw new Error('Diagnostic smoothing sigmaKm must be finite and nonnegative');
    if (!sigmaKm) return () => {};
    const kernel = spacing => {
        const sigma = sigmaKm * 1000 / Math.abs(spacing), radius = Math.ceil(3 * sigma);
        if (!Number.isFinite(radius) || radius > 128) throw new Error('Diagnostic smoothing radius exceeds 128 cells');
        return {radius, weights: Float64Array.from({length: 2 * radius + 1}, (_, i) => Math.exp(-.5 * ((i - radius) / sigma) ** 2))};
    };
    const kx = kernel(dx), ky = kernel(dy);
    const means = new Float64Array(nx * ny), coverage = new Float64Array(nx * ny);
    return values => {
        for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
            const i = y * nx + x;
            let sum = 0, weight = 0;
            for (let o = -kx.radius; o <= kx.radius; o++) {
                const value = values[y * nx + Math.max(0, Math.min(nx - 1, x + o))], w = kx.weights[o + kx.radius];
                if (Number.isFinite(value)) {sum += value * w; weight += w;}
            }
            means[i] = sum; coverage[i] = weight;
        }
        for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
            const i = y * nx + x;
            if (!Number.isFinite(values[i])) continue;
            let sum = 0, weight = 0;
            for (let o = -ky.radius; o <= ky.radius; o++) {
                const j = Math.max(0, Math.min(ny - 1, y + o)) * nx + x, w = ky.weights[o + ky.radius];
                sum += means[j] * w; weight += coverage[j] * w;
            }
            values[i] = weight ? sum / weight : NaN;
        }
    };
}
