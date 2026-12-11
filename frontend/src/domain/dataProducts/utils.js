import {smoothFloat16} from './smoothFloat16.js';
import {Float16Array} from '../../services/decoding/float16.js';
import {resolveSmoothingOptions} from '../smoothingOptions.js';
import {gaussianFloat16} from './gaussianFloat16.js';
import {gaussianFloat16Wasm, smoothFloat16Wasm} from '../../services/smoothingWasm.js';
import {fieldTimingContext, tagFieldTiming} from '../../services/fieldTimingContext.js';
import {recordDiagnostic} from '../../services/mapDiagnostics.js';

let smoothingSequence = 0;

// Shared utility functions for dataProducts

/**
 * Smooth a flat row-major field with the binomial or wide Gaussian kernel.
 * Per-axis standard deviation is sqrt(passes/2) grid cells.
 * A physical-width options object adjusts x/y passes for the grid spacing.
 * The boundary rows/columns are left unchanged (no wrap-around assumed).
 *
 * @param {Float32Array|Float16Array} data   - source array, length nx*ny
 * @param {number} nx      - number of columns (fast dimension)
 * @param {number} ny      - number of rows
 * @param {number|object} passes - binomial count (default 3),
 *   {method: 'gaussian', kernelSize: 7}, or {fwhmKm, gridSpacingKm},
 *   {fwhmKm, dxKm, dyKm}, or {fwhmKm, grid} for a projected Lambert grid
 * @param {number} missing - sentinel value treated as missing data (default -9999)
 * @param {Function} ArrayType - Float16 output constructor (native or polyfill)
 * @returns {Float16Array} smoothed copy
 */
export function smooth2D(data, nx, ny, passes = 3, missing = -9999, ArrayType = Float16Array) {
    if (!Number.isInteger(nx) || !Number.isInteger(ny) || nx < 1 || ny < 1 || data?.length !== nx * ny) {
        throw new Error('smooth2D requires positive grid dimensions matching the input length');
    }
    const settings = resolveSmoothingOptions(passes);
    const {passesX, passesY} = settings;
    if (ArrayType.name !== 'Float16Array') throw new Error('smooth2D requires Float16 working arrays');
    const started = performance.now();
    const wasm = settings.method === 'gaussian'
        ? gaussianFloat16Wasm(data, nx, ny, settings, missing, ArrayType)
        : smoothFloat16Wasm(data, nx, ny, passesX, missing, ArrayType, passesY);
    const output = wasm ?? (settings.method === 'gaussian'
        ? gaussianFloat16(data, nx, ny, settings, missing, ArrayType)
        : smoothFloat16(data, nx, ny, passesX, missing, ArrayType, passesY));
    const context = {...fieldTimingContext(data), smoothingId: `smooth-${++smoothingSequence}`};
    tagFieldTiming(output, context);
    recordDiagnostic('smoothing-complete', {...context, levelGroup: null,
        durationMs: performance.now() - started, smoothingBackend: wasm == null ? 'javascript' : 'wasm',
        executionThread: 'main', method: settings.method ?? 'binomial', ni: nx, nj: ny, settings});
    return output;
}

/**
 * Return true as soon as a typed/regular array contains a usable number.
 * The early exit keeps valid fields cheap; an entirely missing field is scanned
 * once so expensive downstream contour construction can be avoided.
 */
export function hasFiniteValues(data) {
    if (!data || typeof data.length !== 'number') return false;
    for (let i = 0; i < data.length; i++) {
        if (Number.isFinite(data[i])) return true;
    }
    return false;
}
