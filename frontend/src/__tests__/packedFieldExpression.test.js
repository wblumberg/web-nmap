import {describe, expect, it} from 'vitest';
import {Float16Array} from '../services/decoding/float16.js';
import {decodePackedZarr} from '../services/decoding/packedZarr.js';

describe('packed Zarr browser decoding', () => {
    it('decodes physical values and missing pixels into iOS-compatible float16', () => {
        const values = decodePackedZarr(new Int16Array([-1, 0, 100, 4095]), {
            scale_factor: 0.05, add_offset: 138,
        }, -1);
        expect(values).toBeInstanceOf(Float16Array);
        expect(Number.isNaN(values[0])).toBe(true);
        expect(values[1]).toBe(138);
        expect(values[2]).toBe(143);
        expect(values[3]).toBeCloseTo(342.75);
    });

    it.each([
        ['visible', 1.5 / 254, 0],
        ['water vapor', (330 - 138) / 254, 138],
        ['infrared', (330 - 138) / 254, 138],
    ])('decodes packed uint8 %s imagery with missing pixels', (_, scale, offset) => {
        const values = decodePackedZarr(new Uint8Array([0, 127, 254, 255]), {
            scale_factor: scale, add_offset: offset,
        }, 255);
        expect(values).toBeInstanceOf(Float16Array);
        expect(values.byteLength).toBe(8);
        // Check half-precision rounding across the physical ingest range.
        for (let i = 0; i < 3; i++) {
            expect(Math.abs(values[i] - ([0, 127, 254][i] * scale + offset)))
                .toBeLessThanOrEqual(offset ? 0.125 : 0.001);
        }
        expect(Number.isNaN(values[3])).toBe(true);
    });

    it('leaves unpacked arrays alone and rejects invalid metadata', () => {
        expect(decodePackedZarr(new Uint16Array([1]), {}, 0)).toBeNull();
        expect(() => decodePackedZarr(new Int16Array([1]), {scale_factor: 'bad'}, -1)).toThrow();
    });
});
