import {gaussianWeights} from '../domain/dataProducts/gaussianFloat16.js';

let kernel = null;
let initialization = null;
// The first 512 KiB hold the fixed lookup for all 65536 half values.
const INPUT_OFFSET = 65536 * 8 + 1024;
const PAGE_BYTES = 65536;

/** Initialize once before plotting; JS Float16 remains available on failure. */
export function initializeSmoothing(source = new URL('../wasm/smooth2d.wasm', import.meta.url)) {
    if (initialization) return initialization;
    initialization = (async () => {
        try {
            if (typeof WebAssembly === 'undefined') return false;
            let bytes = source;
            if (source instanceof URL || typeof source === 'string') {
                const response = await fetch(source);
                if (!response.ok) throw new Error(`Smoothing WASM HTTP ${response.status}`);
                bytes = await response.arrayBuffer();
            }
            const {instance} = await WebAssembly.instantiate(bytes, {});
            kernel = instance.exports;
            return true;
        } catch (error) {
            console.warn('[NMAP] WASM smoothing unavailable; using Float16 JavaScript:', error.message);
            return false;
        }
    })();
    return initialization;
}

export function smoothingBackend() {return kernel ? 'wasm' : 'javascript';}

/** Return an owned Float16 array; WASM scratch memory is reused across calls. */
export function smoothFloat16Wasm(data, nx, ny, passes, missing, ArrayType, passesY = passes) {
    if (!kernel) return null;
    const count = nx * ny;
    const bytes = count * 2;
    const required = INPUT_OFFSET + bytes * 2;
    if (required > kernel.memory.buffer.byteLength) {
        kernel.memory.grow(Math.ceil((required - kernel.memory.buffer.byteLength) / PAGE_BYTES));
    }
    const input = data instanceof ArrayType ? data : new ArrayType(data);
    new Uint16Array(kernel.memory.buffer, INPUT_OFFSET, count).set(new Uint16Array(input.buffer, input.byteOffset, count));
    const sentinel = new ArrayType([missing]);
    const missingBits = new Uint16Array(sentinel.buffer, sentinel.byteOffset, 1)[0];
    const outputOffset = kernel.smooth(INPUT_OFFSET, INPUT_OFFSET + bytes, nx, ny, passes, passesY, missingBits);
    // Never expose a view into scratch memory: the next call overwrites it,
    // and memory.grow detaches previous views.
    const output = new ArrayType(count);
    new Uint16Array(output.buffer, output.byteOffset, count).set(new Uint16Array(kernel.memory.buffer, outputOffset, count));
    return output;
}


/** One wide separable convolution; row means/coverage/output remain Float16. */
export function gaussianFloat16Wasm(data, nx, ny, settings, missing, ArrayType) {
    if (!kernel) return null;
    if (!settings.radiusX && !settings.radiusY) return smoothFloat16Wasm(data, nx, ny, 0, missing, ArrayType);
    const count = nx * ny, bytes = count * 2;
    const wx = gaussianWeights(settings.sigmaX, settings.radiusX), wy = gaussianWeights(settings.sigmaY, settings.radiusY);
    const wxOffset = INPUT_OFFSET + bytes * 4, wyOffset = wxOffset + wx.byteLength;
    const required = wyOffset + wy.byteLength;
    if (required > kernel.memory.buffer.byteLength) kernel.memory.grow(Math.ceil((required - kernel.memory.buffer.byteLength) / PAGE_BYTES));
    const input = data instanceof ArrayType ? data : new ArrayType(data);
    new Uint16Array(kernel.memory.buffer, INPUT_OFFSET, count).set(new Uint16Array(input.buffer, input.byteOffset, count));
    new Float64Array(kernel.memory.buffer, wxOffset, wx.length).set(wx);
    new Float64Array(kernel.memory.buffer, wyOffset, wy.length).set(wy);
    const sentinel = new ArrayType([missing]);
    const missingBits = new Uint16Array(sentinel.buffer, sentinel.byteOffset, 1)[0];
    const result = kernel.gaussian(INPUT_OFFSET, INPUT_OFFSET + bytes, INPUT_OFFSET + bytes * 2, INPUT_OFFSET + bytes * 3,
        nx, ny, wxOffset, settings.radiusX, wyOffset, settings.radiusY, missingBits);
    const output = new ArrayType(count);
    new Uint16Array(output.buffer, output.byteOffset, count).set(new Uint16Array(kernel.memory.buffer, result, count));
    return output;
}
