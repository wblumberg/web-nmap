import {describe, expect, it} from 'vitest';
import {Float16Array as Polyfill} from '@petamoriken/float16';
import {decodePackedZarr} from '../services/decoding/packedZarr.js';
import {decodeFloat16Grid} from '../services/decoding/float16Grid.js';

const bits = array => new Uint16Array(array.buffer, array.byteOffset, array.length);
describe('packed forecast physical values', () => {
    it.each([Int8Array, Uint8Array, Int16Array, Uint16Array])(
        'matches reference rounding across the complete %s range', ArrayType => {
            const signed = ArrayType === Int8Array || ArrayType === Int16Array;
            const count = 2 ** (ArrayType.BYTES_PER_ELEMENT * 8);
            const minimum = signed ? -count / 2 : 0;
            const input = ArrayType.from({length: count}, (_, i) => minimum + i);
            const fill = minimum + 3;
            const attrs = {scale_factor: 0.1, add_offset: -0.25};
            const expected = new Polyfill(Float64Array.from(input, value =>
                value === fill ? NaN : value * 0.1 - 0.25));
            const output = decodePackedZarr(input, attrs, fill);
            expect(bits(output)).toEqual(bits(expected));
            expect(input[3]).toBe(fill);
        },
    );
    it('decodes packed forecasts through the default Float16 path and preserves missing values', () => {
        const input = new Int16Array([123, -32768, -25]);
        const output = decodeFloat16Grid(input, {scale_factor: 0.1, add_offset: 2}, false, true, -32768);
        expect([...output.data]).toEqual([...new Polyfill([14.3, NaN, -0.5])]);
        expect(output.packing).toBeNull();
    });
    it('normalizes packed Pa before Float16 conversion to avoid overflow', () => {
        const output = decodeFloat16Grid(new Int16Array([10000, -32768]),
            {scale_factor: 10, units: 'Pa'}, true, false, -32768);
        expect([...output.data]).toEqual([1000, NaN]);
        expect(output.packing).toEqual({scale_factor: 100, add_offset: 0});
    });
    it('handles subarrays, cache policy changes, and generic packing without double rounding', () => {
        const source = new Int16Array([0, 1, 2, 3]).subarray(1, 3);
        expect([...decodePackedZarr(source, {scale_factor: 1}, 2)]).toEqual([1, NaN]);
        expect([...decodePackedZarr(source, {scale_factor: 2, add_offset: 1}, null)]).toEqual([3, 5]);
        const input = new Int32Array([123456, -9999]);
        const output = decodePackedZarr(input, {scale_factor: 0.0001, add_offset: -2}, -9999);
        expect(bits(output)).toEqual(bits(new Polyfill([10.3456, NaN])));
    });
    it('keeps scaled Float16 hPa as the pressure backing and owns worker transfers', () => {
        const source = new Polyfill([1000, 1013, NaN]);
        const attrs = {units: 'Pa', scale_factor: 100, add_offset: 0};
        const borrowed = decodeFloat16Grid(source, attrs, true, false, NaN);
        const owned = decodeFloat16Grid(source, attrs, true, true, NaN);
        expect(borrowed.data).toBe(source);
        expect(owned.data.buffer).not.toBe(source.buffer);
        expect(bits(owned.data)).toEqual(bits(source));
        expect(owned.packing).toEqual({scale_factor: 100, add_offset: 0});
    });
    it('still maps finite fill codes in scaled Float16 pressures to NaN', () => {
        const source = new Polyfill([1000, -9999]);
        const output = decodeFloat16Grid(source, {units: 'Pa', scale_factor: 100}, true, true, source[1]);
        expect(output.data[0]).toBe(1000);
        expect(Number.isNaN(output.data[1])).toBe(true);
    });

    it('recognizes stored hPa backing for any Pa field without a source-specific flag', () => {
        const source = new Polyfill([1000, 1013]);
        const decoded = decodeFloat16Grid(source, {units: 'Pa', scale_factor: 100}, false, true, NaN);
        expect([...decoded.data]).toEqual([1000, 1013]);
        expect(decoded.packing).toEqual({scale_factor: 100, add_offset: 0});
    });

});
