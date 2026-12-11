import {getFloat16, f16round} from '@petamoriken/float16';

let valuesByBits;
export function halfValues() {
    if (!valuesByBits) {
        // A fixed 65k lookup avoids proxy indexed reads in the Float16 polyfill.
        // No full-grid Float32 staging buffers are needed.
        valuesByBits = new Array(65536);
        const bits = new Uint16Array(65536);
        const view = new DataView(bits.buffer);
        for (let i = 0; i < bits.length; i++) {bits[i] = i; valuesByBits[i] = getFloat16(view, i * 2, true);}
    }
    return valuesByBits;
}

export function smoothFloat16(data, nx, ny, passes, missing, ArrayType, passesY = passes) {
    let arr = new ArrayType(data);
    let bits = new Uint16Array(arr.buffer, arr.byteOffset, arr.length);
    const sentinel = new ArrayType([missing]);
    const missingBits = new Uint16Array(sentinel.buffer, sentinel.byteOffset, 1)[0];
    for (let i = 0; i < bits.length; i++) if (bits[i] === missingBits) bits[i] = 0x7e00;
    if (Math.max(passes, passesY) <= 0) return arr;
    let tmp = new ArrayType(arr.length);
    let tmpBits = new Uint16Array(tmp.buffer, tmp.byteOffset, tmp.length);
    const lookup = halfValues();
    const offsets = [0, -1, 1, -nx, nx, -nx - 1, -nx + 1, nx - 1, nx + 1];
    const weights = [4, 2, 2, 2, 2, 1, 1, 1, 1];
    const encode = createHalfEncoder();
    const horizontal = [0, -1, 1], vertical = [0, -nx, nx], axisWeights = [4, 2, 2];
    for (let pass = 0; pass < Math.max(passes, passesY); pass++) {
        const activeOffsets = pass >= passes ? vertical : pass >= passesY ? horizontal : offsets;
        const activeWeights = activeOffsets === offsets ? weights : axisWeights;
        tmpBits.set(bits);
        for (let j = 1; j < ny - 1; j++) {
            for (let i = 1; i < nx - 1; i++) {
                const index = j * nx + i;
                if (Number.isNaN(lookup[bits[index]])) continue;
                let sum = 0, weight = 0;
                for (let n = 0; n < activeOffsets.length; n++) {
                    const value = lookup[bits[index + activeOffsets[n]]];
                    if (!Number.isNaN(value)) {sum += value * activeWeights[n]; weight += activeWeights[n];}
                }
                tmpBits[index] = encode(weight ? sum / weight : NaN);
            }
        }
        [arr, tmp] = [tmp, arr];
        [bits, tmpBits] = [tmpBits, bits];
    }
    return arr;
}

export function createHalfEncoder() {
    // f16round supplies the standard ties-to-even rounding. Convert that exact
    // half value to its bits using a four-byte scratch, avoiding the polyfill's
    // variadic DataView setter allocation in the per-cell loop.
    const scratch = new DataView(new ArrayBuffer(4));
    return value => {
        scratch.setFloat32(0, f16round(value), true);
        const word = scratch.getUint32(0, true);
        const sign = (word >>> 16) & 0x8000;
        const exponent = (word >>> 23) & 255;
        const fraction = word & 0x7fffff;
        if (exponent === 255) return sign | 0x7c00 | (fraction ? 0x200 : 0);
        if (exponent === 0) return sign;
        if (exponent <= 112) return sign | ((fraction | 0x800000) >>> (126 - exponent));
        return sign | ((exponent - 112) << 10) | (fraction >>> 13);
    };
}
