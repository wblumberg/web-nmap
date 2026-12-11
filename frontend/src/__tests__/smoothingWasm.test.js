import {readFile} from 'node:fs/promises';
import {beforeAll, describe, expect, it} from 'vitest';
import {Float16Array} from '../services/decoding/float16.js';
import {initializeSmoothing, smoothingBackend} from '../services/smoothingWasm.js';
import {smooth2D} from '../domain/dataProducts/utils.js';
import {smoothFloat16} from '../domain/dataProducts/smoothFloat16.js';

const bytes = await readFile(new URL('../wasm/smooth2d.wasm', import.meta.url));
let exports;
beforeAll(async () => {
    expect(await initializeSmoothing(bytes)).toBe(true);
    exports = (await WebAssembly.instantiate(bytes, {})).instance.exports;
});

const bits = data => new Uint16Array(data.buffer, data.byteOffset, data.length);

describe('real Float16 WebAssembly smoothing', () => {
    it('round-trips every half value, including signs, infinities and subnormals', () => {
        const values = new Float16Array(65536);
        const encoded = bits(values);
        for (let i = 0; i < encoded.length; i++) encoded[i] = i;
        for (let i = 0; i < encoded.length; i++) {
            const actual = exports.half_bits(values[i]);
            if ((i & 0x7fff) > 0x7c00) expect(actual & 0x7fff).toBeGreaterThan(0x7c00);
            else expect(actual, `half bits ${i}`).toBe(i);
        }
    });
    it('matches IEEE half rounding at ties, underflow and overflow and across random values', () => {
        const values = [0, -0, Infinity, -Infinity, NaN, 65504, 65519, 65520,
            2 ** -25, 2 ** -25 + 2 ** -50, 3 * 2 ** -25, 1 + 2 ** -11, 1 + 3 * 2 ** -11];
        let seed = 12345;
        for (let i = 0; i < 5000; i++) {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            values.push((seed / 2 ** 32 - 0.5) * 2 ** (i % 45 - 24));
        }
        const expected = bits(new Float16Array(values));
        values.forEach((value, i) => expect(exports.half_bits(value), `${value}`).toBe(expected[i]));
    });
    it.each([0, 1, 2, 3, 5])('matches the JS reference bit-for-bit for %i passes with holes and sentinels', passes => {
        const nx = 31, ny = 23;
        const input = new Float16Array(nx * ny);
        for (let i = 0; i < input.length; i++) input[i] = i % 41 === 0 ? NaN : Math.sin(i) * 6000;
        input[100] = -9999;
        input[101] = 1e-7;
        const original = bits(input).slice();
        const actual = smooth2D(input, nx, ny, passes);
        const expected = smoothFloat16(input, nx, ny, passes, -9999, Float16Array);
        expect(smoothingBackend()).toBe('wasm');
        expect(actual).toBeInstanceOf(Float16Array);
        expect(bits(actual)).toEqual(bits(expected));
        expect(bits(input)).toEqual(original);
    });
    it.each([[1,1], [1,7], [7,1], [2,2]])('leaves narrow %ix%i grids unchanged except missing sentinels', (nx, ny) => {
        const input = new Float16Array(nx * ny).fill(10);
        input[0] = -9999;
        const result = smooth2D(input, nx, ny);
        expect(Number.isNaN(result[0])).toBe(true);
        expect([...result].slice(1)).toEqual(new Array(input.length - 1).fill(10));
    });
    it('does not overwrite earlier results when scratch memory grows or is reused', () => {
        const first = smooth2D(new Float16Array(9).fill(1200), 3, 3);
        smooth2D(new Float16Array(400 * 400).fill(2500), 400, 400);
        expect([...first]).toEqual(new Array(9).fill(1200));
        expect(first.buffer.byteLength).toBe(18);
    });
    it('returns Float16 for Float32 input and validates grid dimensions and passes', () => {
        const result = smooth2D(new Float32Array([0,0,0,0,16,0,0,0,0]), 3, 3, 1);
        expect(result).toBeInstanceOf(Float16Array);
        expect(result[4]).toBe(4);
        expect(() => smooth2D([1,2], 3, 3)).toThrow('dimensions');
        expect(() => smooth2D([1], 1, 1, -1)).toThrow('passes');
        expect(() => smooth2D([1], 1, 1, 1, -9999, Float32Array)).toThrow('Float16');
    });
});
