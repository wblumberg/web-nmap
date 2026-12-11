import {Float16Array} from './decoding/float16.js';
import {initializeSmoothing, smoothFloat16Wasm, gaussianFloat16Wasm} from './smoothingWasm.js';
import {gaussianFloat16} from '../domain/dataProducts/gaussianFloat16.js';
import {smoothFloat16} from '../domain/dataProducts/smoothFloat16.js';

/** Worker-only smoothing, shared by every level group of one immutable field. */
export async function smoothContourInput(data, coordinates, settings) {
    const nx = coordinates.x.length, ny = coordinates.y.length;
    const gaussian = settings.method === 'gaussian';
    const valid = gaussian
        ? [settings.radiusX, settings.radiusY].every(r => Number.isInteger(r) && r >= 0 && r <= 4096) &&
            [settings.sigmaX, settings.sigmaY].every(s => Number.isFinite(s) && s >= 0) &&
            (!settings.radiusX || settings.sigmaX > 0) && (!settings.radiusY || settings.sigmaY > 0)
        : [settings.passesX, settings.passesY].every(p => Number.isInteger(p) && p >= 0 && p <= 64);
    if (data.length !== nx * ny || !valid ||
        (settings.method != null && !['gaussian', 'binomial'].includes(settings.method))) {
        throw new Error('Invalid contour smoothing dimensions or passes');
    }
    const wasm = await initializeSmoothing();
    const values = data instanceof Uint16Array ? new Float16Array(data.buffer, data.byteOffset, data.length) : data;
    const result = gaussian
        ? (wasm ? gaussianFloat16Wasm(values, nx, ny, settings, -9999, Float16Array) : gaussianFloat16(values, nx, ny, settings, -9999, Float16Array))
        : (wasm ? smoothFloat16Wasm(values, nx, ny, settings.passesX, -9999, Float16Array, settings.passesY)
            : smoothFloat16(values, nx, ny, settings.passesX, -9999, Float16Array, settings.passesY));
    return {data: new Uint16Array(result.buffer, result.byteOffset, result.length), backend: wasm ? 'wasm' : 'javascript'};
}

export async function warmupContourSmoothing() {
    if (!await initializeSmoothing()) return;
    const axis = new Float32Array(64), values = new Float16Array(64 * 64).fill(1);
    await smoothContourInput(new Uint16Array(values.buffer), {x: axis, y: axis},
        {method: 'gaussian', radiusX: 17, radiusY: 17, sigmaX: 5.66, sigmaY: 5.66});
    await smoothContourInput(new Uint16Array(values.buffer), {x: axis, y: axis}, {passesX: 1, passesY: 1});
}
