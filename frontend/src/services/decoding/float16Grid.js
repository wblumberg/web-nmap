import {Float16Array} from './float16.js';
import {decodePackedZarr} from './packedZarr.js';

/** SPC pressure is exposed in Pa but backed by Float16 hPa to avoid overflow. */
export function decodeFloat16Grid(source, attrs, normalizePressure = false, copy = false, fillValue = null) {
    if (attrs?.units === 'Pa' && (normalizePressure || (source instanceof Float16Array && Number(attrs.scale_factor) === 100))) {
        // A pressure field stored as Float16 hPa already has the required
        // backing representation. Keep physical Pa through the lazy multiplier
        // and copy only when the worker needs an independently owned buffer.
        if (source instanceof Float16Array && Number(attrs.scale_factor) === 100 &&
            Number(attrs.add_offset ?? 0) === 0) {
            let data = copy ? source.slice() : source;
            if (fillValue != null && Number.isFinite(fillValue)) {
                // CF readers need a finite fill code to promote before scaling.
                // Remap it through half bits without per-cell Proxy conversion.
                data = copy ? data : source.slice();
                const bits = new Uint16Array(data.buffer, data.byteOffset, data.length);
                const fill = new Float16Array([fillValue]);
                const fillBits = new Uint16Array(fill.buffer, fill.byteOffset, 1)[0];
                for (let i = 0; i < bits.length; i++) if (bits[i] === fillBits) bits[i] = 0x7e00;
            }
            return {data, packing: {scale_factor: 100, add_offset: 0}};
        }
        if (attrs.scale_factor != null) {
            const data = decodePackedZarr(source, {...attrs,
                scale_factor: Number(attrs.scale_factor) / 100,
                add_offset: Number(attrs.add_offset ?? 0) / 100}, fillValue);
            return {data, packing: {scale_factor: 100, add_offset: 0}};
        }
        const data = new Float16Array(source.length);
        for (let i = 0; i < source.length; i++) data[i] = source[i] / 100;
        return {data, packing: {scale_factor: 100, add_offset: 0}};
    }
    const unpacked = decodePackedZarr(source, attrs, fillValue);
    if (unpacked) return {data: unpacked, packing: null};
    return {data: source instanceof Float16Array ? (copy ? source.slice() : source) : new Float16Array(source), packing: null};
}

export function makeDecodedScalarField(apgl, grid, data, packing) {
    const raw = new apgl.RawScalarField(grid, data);
    if (!packing) return raw;
    const scaled = raw.multiply(packing.scale_factor);
    return packing.add_offset ? scaled.add(packing.add_offset) : scaled;
}

/** Count retained buffers, including the Float16 backing of computed fields. */
export function fieldStorageBytes(field, seen = new Set()) {
    if (!field) return 0;
    if (field.data?.buffer && !seen.has(field.data.buffer)) {
        seen.add(field.data.buffer);
        return field.data.byteLength;
    }
    return (field.raw_fields ?? []).reduce((sum, child) => sum + fieldStorageBytes(child, seen), 0);
}
