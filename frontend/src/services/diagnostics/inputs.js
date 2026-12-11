import {Float16Array} from '../decoding/float16.js';

const TYPES = {Float32Array, Float64Array, Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array};
let halfValues;
function halfLookup() {
    if (!halfValues) halfValues = Float64Array.from(new Float16Array(Uint16Array.from({length: 65536}, (_, i) => i).buffer));
    return halfValues;
}

/** Copy a field/typed array into a small transferable envelope. Never detach inputs. */
export function serializeDiagnosticInput(input, expectedLength) {
    if (input == null) return null;
    let values = (typeof input.values === 'function' ? undefined : input.values) ?? input.data ?? input;
    // Computed Autumnplot expressions expose physical values through iterateCPU.
    // Prefer raw fields/packed descriptors to avoid evaluating a large expression
    // on the UI thread; plain raw fields take the buffer-copy path below.
    if (!values.buffer && typeof input.iterateCPU === 'function') values = Float64Array.from(input.iterateCPU());
    const type = values.constructor?.name;
    if (!(type === 'Float16Array' || TYPES[type]) || !values.buffer || !Number.isInteger(values.length)) {
        throw new Error('Diagnostic inputs must be typed arrays, scalar fields, or packed {values, scale, offset, missingValue} descriptors');
    }
    if (expectedLength != null && values.length !== expectedLength) throw new Error('Diagnostic input length does not match grid dimensions');
    const scale = input.scale ?? input.scale_factor ?? 1, offset = input.offset ?? input.add_offset ?? 0;
    const missingValue = input.missingValue ?? input.fillValue ?? null;
    if (!Number.isFinite(scale) || !Number.isFinite(offset) || (missingValue !== null && typeof missingValue !== 'number')) {
        throw new Error('Invalid diagnostic input scale, offset or missing value');
    }
    const bytes = new Uint8Array(values.byteLength);
    bytes.set(new Uint8Array(values.buffer, values.byteOffset, values.byteLength));
    return {type, buffer: bytes.buffer, length: values.length, scale, offset, missingValue};
}

export function writeDiagnosticInput(input, destination, multiplier = 1) {
    if (!input || input.length !== destination.length) throw new Error('Diagnostic input length does not match grid dimensions');
    if (input.type === 'Float16Array') {
        const bits = new Uint16Array(input.buffer), lookup = halfLookup();
        if (bits.length !== input.length) throw new Error('Invalid Float16 input buffer');
        for (let i = 0; i < bits.length; i++) {
            const value = lookup[bits[i]];
            const physical = (value * input.scale + input.offset) * multiplier;
            destination[i] = !Number.isFinite(value) || value === input.missingValue || !Number.isFinite(physical) ? NaN : physical;
        }
        return;
    }
    const ArrayType = TYPES[input.type];
    if (!ArrayType) throw new Error(`Unsupported diagnostic array type: ${input.type}`);
    const values = new ArrayType(input.buffer);
    if (values.length !== input.length) throw new Error('Invalid diagnostic input buffer');
    for (let i = 0; i < values.length; i++) {
        const value = values[i];
        const physical = (value * input.scale + input.offset) * multiplier;
        destination[i] = !Number.isFinite(value) || value === input.missingValue || !Number.isFinite(physical) ? NaN : physical;
    }
}
