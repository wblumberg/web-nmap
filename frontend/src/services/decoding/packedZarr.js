import {setFloat16} from '@petamoriken/float16';
import {Float16Array} from './float16.js';

// Cache conversion tables for small integer types. Writing half bits directly
// avoids a Proxy setter for every grid cell on browsers using the polyfill.
const halfTables = new Map();
const integerRanges = new Map([[Int8Array, [-128, 127]], [Uint8Array, [0, 255]],
    [Int16Array, [-32768, 32767]], [Uint16Array, [0, 65535]]]);
const littleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

/** Decode CF-packed integers to physical Float16 values for GPU display. */
export function decodePackedZarr(data, attrs, fillValue) {
    const rawScale = attrs?.scale_factor;
    if (rawScale === undefined || rawScale === null) return null;
    const scale = Number(rawScale);
    const offset = Number(attrs?.add_offset ?? 0);
    if (!Number.isFinite(scale) || !Number.isFinite(offset)) {
        throw new Error('Invalid Zarr scale_factor or add_offset');
    }
    const length = data.length;
    const output = new Float16Array(length);
    const range = integerRanges.get(data.constructor);
    if (range) {
        const [minimum, maximum] = range;
        const key = JSON.stringify([data.constructor.name, scale, offset, fillValue ?? null]);
        let table = halfTables.get(key);
        if (!table) {
            const values = Float64Array.from({length: maximum - minimum + 1}, (_, i) => {
                const value = i + minimum;
                return fillValue != null && value === fillValue ? NaN : value * scale + offset;
            });
            const halves = new Float16Array(values);
            table = new Uint16Array(halves.buffer, halves.byteOffset, halves.length);
            halfTables.set(key, table);
            if (halfTables.size > 16) halfTables.delete(halfTables.keys().next().value);
        }
        const bits = new Uint16Array(output.buffer, output.byteOffset, length);
        for (let i = 0; i < length; i++) bits[i] = table[data[i] - minimum];
    } else {
        // Generic packed arrays retain double-precision scaling before one
        // Float16 rounding, without an intermediate Float32 grid.
        const view = new DataView(output.buffer, output.byteOffset, output.byteLength);
        for (let i = 0; i < length; i++) {
            const value = data[i];
            setFloat16(view, i * 2,
                fillValue != null && value === fillValue ? NaN : value * scale + offset, littleEndian);
        }
    }
    return output;
}
