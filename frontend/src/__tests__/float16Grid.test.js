import {describe, expect, it} from 'vitest';
import {Float16Array} from '../services/decoding/float16.js';
import {decodeFloat16Grid, makeDecodedScalarField, fieldStorageBytes} from '../services/decoding/float16Grid.js';
import {smooth2D} from '../domain/dataProducts/utils.js';

class RawScalarField {
    constructor(grid, data) {Object.assign(this, {grid, data});}
    *iterateCPU() {yield* this.data;}
    multiply(value) {return new Expression(this, x => x * value);}
    add(value) {return new Expression(this, x => x + value);}
}
class Expression {
    constructor(raw, op) {this.raw_fields = [raw]; this.op = op;}
    *iterateCPU() {for (const value of this.raw_fields[0].iterateCPU()) yield this.op(value);}
    multiply(value) {return new Expression(this, x => x * value);}
    add(value) {return new Expression(this, x => x + value);}
}

describe('SPC Float16 pressure backing', () => {
    it('keeps Pa finite through lazy expressions with half-size hPa buffers', () => {
        const source = new Float32Array([100000, 101325, NaN, 95000]);
        const decoded = decodeFloat16Grid(source, {units: 'Pa'}, true);
        expect(decoded.data).toBeInstanceOf(Float16Array);
        expect(decoded.data.byteLength).toBe(source.byteLength / 2);
        expect(decoded.data[0]).toBe(1000);
        expect([...decoded.data].some(v => v === Infinity)).toBe(false);
        const field = makeDecodedScalarField({RawScalarField}, {}, decoded.data, decoded.packing);
        const physical = [...field.iterateCPU()];
        expect(physical[0]).toBe(100000);
        expect(physical[1]).toBeCloseTo(101300);
        expect(Number.isNaN(physical[2])).toBe(true);
        expect(fieldStorageBytes(field)).toBe(decoded.data.byteLength);
        expect(fieldStorageBytes({raw_fields: [field, field]})).toBe(decoded.data.byteLength);
    });
    it('preserves ordinary fields and gives workers an independent transferable buffer', () => {
        const source = new Float16Array([25, -10, NaN]);
        const borrowed = decodeFloat16Grid(source, {units: 'm s-1'}, true);
        const owned = decodeFloat16Grid(source, {units: 'm s-1'}, true, true);
        expect(borrowed.data).toBe(source);
        expect(owned.data.buffer).not.toBe(source.buffer);
        expect([...owned.data]).toEqual([...source]);
        expect(owned.packing).toBeNull();
    });
});

describe('Float16 smoothing', () => {
    // Straightforward reference with per-pass half rounding to validate the
    // optimized bit-buffer path, including subnormals and negative values.
    function reference(input, nx, ny, passes) {
        let current = new Float16Array(input);
        for (let p = 0; p < passes; p++) {
            const next = new Float16Array(current);
            for (let y = 1; y < ny - 1; y++) for (let x = 1; x < nx - 1; x++) {
                const i = y * nx + x;
                if (Number.isNaN(current[i])) continue;
                let sum = 0, weights = 0;
                for (const [offset, weight] of [[0,4],[-1,2],[1,2],[-nx,2],[nx,2],[-nx-1,1],[-nx+1,1],[nx-1,1],[nx+1,1]]) {
                    if (!Number.isNaN(current[i + offset])) {sum += current[i + offset] * weight; weights += weight;}
                }
                next[i] = sum / weights;
            }
            current = next;
        }
        return current;
    }
    it.each([1, 2, 3])('matches half-rounded reference for %i passes and keeps NaNs and boundaries', passes => {
        const values = new Float16Array(7 * 7);
        for (let i = 0; i < values.length; i++) values[i] = Math.sin(i) * 3000;
        values[24] = NaN;
        const result = smooth2D(values, 7, 7, passes, -9999, Float16Array);
        expect(result).toBeInstanceOf(Float16Array);
        expect([...result]).toEqual([...reference(values, 7, 7, passes)]);
        expect(Number.isNaN(result[24])).toBe(true);
        expect(result[0]).toBe(values[0]);
        expect(result.byteLength).toBe(values.length * 2);
    });
    it('handles subnormal values and missing sentinel before rounding', () => {
        const values = [1e-7, -1e-7, 1e-7, 0, -9999, 0, 1e-7, -1e-7, 1e-7];
        const result = smooth2D(values, 3, 3, 3, -9999, Float16Array);
        expect(Number.isNaN(result[4])).toBe(true);
        const tiny = new Float16Array(25).fill(1e-7);
        tiny[12] = -1e-7;
        expect([...smooth2D(tiny, 5, 5, 3, -9999, Float16Array)]).toEqual([...reference(tiny, 5, 5, 3)]);
    });
    it('defaults to Float16 output for Float32 input and does not mutate input', () => {
        const values = new Float32Array([0,0,0,0,16,0,0,0,0]);
        const result = smooth2D(values, 3, 3, 1);
        expect(result).toBeInstanceOf(Float16Array);
        expect(result[4]).toBe(4);
        expect(values[4]).toBe(16);
    });
});
