import {halfValues, createHalfEncoder} from './smoothFloat16.js';

/** Small coefficient vectors, never full-grid high-precision arrays. */
export function gaussianWeights(sigma, radius) {
    const weights = new Float64Array(radius * 2 + 1);
    if (!radius) {weights[0] = 1; return weights;}
    let sum = 0;
    for (let offset = -radius; offset <= radius; offset++) {
        const value = Math.exp(-0.5 * (offset / sigma) ** 2);
        weights[offset + radius] = value; sum += value;
    }
    for (let i = 0; i < weights.length; i++) weights[i] /= sum;
    return weights;
}

/** One separable Gaussian convolution with Float16 row means and coverage.
 * Coverage carries missing-neighbor weights into the vertical normalization.
 */
export function gaussianFloat16(data, nx, ny, settings, missing, ArrayType) {
    const source = new ArrayType(data), sourceBits = new Uint16Array(source.buffer, source.byteOffset, source.length);
    const sentinel = new ArrayType([missing]);
    const missingBits = new Uint16Array(sentinel.buffer, sentinel.byteOffset, 1)[0];
    for (let i = 0; i < sourceBits.length; i++) if (sourceBits[i] === missingBits) sourceBits[i] = 0x7e00;
    if (!settings.radiusX && !settings.radiusY) return source;
    const means = new ArrayType(source.length), coverage = new ArrayType(source.length);
    const meanBits = new Uint16Array(means.buffer, means.byteOffset, means.length);
    const coverageBits = new Uint16Array(coverage.buffer, coverage.byteOffset, coverage.length);
    const output = source.slice(), outputBits = new Uint16Array(output.buffer, output.byteOffset, output.length);
    const lookup = halfValues(), encode = createHalfEncoder();
    const wx = gaussianWeights(settings.sigmaX, settings.radiusX), wy = gaussianWeights(settings.sigmaY, settings.radiusY);
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
        const index = y * nx + x;
        let sum = 0, weight = 0;
        for (let dx = -settings.radiusX; dx <= settings.radiusX; dx++) {
            if (x + dx < 0 || x + dx >= nx) continue;
            const value = lookup[sourceBits[index + dx]], w = wx[dx + settings.radiusX];
            if (!Number.isNaN(value)) {sum += value * w; weight += w;}
        }
        meanBits[index] = encode(weight ? sum / weight : NaN);
        coverageBits[index] = encode(weight);
    }
    for (let y = 1; y < ny - 1; y++) for (let x = 1; x < nx - 1; x++) {
        const index = y * nx + x;
        if (Number.isNaN(lookup[sourceBits[index]])) continue;
        let sum = 0, weight = 0;
        for (let dy = -settings.radiusY; dy <= settings.radiusY; dy++) {
            if (y + dy < 0 || y + dy >= ny) continue;
            const row = index + dy * nx;
            const value = lookup[meanBits[row]], w = wy[dy + settings.radiusY] * lookup[coverageBits[row]];
            if (w > 0 && !Number.isNaN(value)) {sum += value * w; weight += w;}
        }
        outputBits[index] = encode(weight ? sum / weight : NaN);
    }
    return output;
}
