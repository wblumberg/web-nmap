// One byte per sample when half-hPa pressure values fit exactly in 255 codes.
// CPU fields, bicubic label anchors and extrema retain their original values.
import {float16Lookup} from './Float16Storage.js';
export function packPressureTexture(values) {
    const half = values?.constructor?.name === 'Float16Array';
    const bits = half ? new Uint16Array(values.buffer, values.byteOffset, values.length) : null;
    const lookup = half ? float16Lookup() : null;
    let minimum = Infinity, maximum = -Infinity;
    for (let i=0; i<values.length; i++) {
        const value = half ? lookup[bits[i]] : values[i];
        if (Number.isFinite(value)) {minimum=Math.min(minimum,value);maximum=Math.max(maximum,value);}
    }
    if (maximum-minimum > 127) return null;
    const offset = Number.isFinite(minimum) ? minimum : 0, scale = .5;
    const data = new Uint8Array(values.length);
    for (let i=0; i<values.length; i++) {
        const value = half ? lookup[bits[i]] : values[i];
        if (!Number.isFinite(value)) {data[i]=255;continue;}
        const code = (value-offset)/scale;
        if (!Number.isInteger(code) || code<0 || code>254 || offset+code*scale!==value) return null;
        data[i]=code;
    }
    return {data, offset, scale};
}
