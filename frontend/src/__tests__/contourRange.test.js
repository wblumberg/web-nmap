import {describe, expect, it} from 'vitest';
import {contourRange, filterContourLevels} from '../../external/autumnplot-gl-extensions/src/ContourRange.js';
import {Float16Array} from '../services/decoding/float16.js';

describe('contour range checks for all fields', () => {
    it('handles negative values, missing cells, constants and exact boundary levels', () => {
        const range = contourRange(new Float32Array([NaN, -8, 0, 4, Infinity, -Infinity]));
        expect(range).toEqual({minimum: -8, maximum: 4});
        expect(filterContourLevels([-10,-8,-4,0,4,8], range)).toEqual([-8,-4,0,4]);
        expect(filterContourLevels([1,2,3], contourRange(new Float32Array([2,2])))).toEqual([2]);
        expect(filterContourLevels([0,1], contourRange(new Float32Array([NaN,Infinity])))).toEqual([]);
    });
    it('scans every Float16 representation without staging a full Float32 grid', () => {
        const bits = Uint16Array.from({length: 65536}, (_,i) => i);
        expect(contourRange(bits)).toEqual({minimum: -65504, maximum: 65504});
        for (const values of [[-(2**-24),2**-24],[-20,-5],[-0,0],[NaN,Infinity,-Infinity]]) {
            const half = new Float16Array(values);
            const finite = [...half].filter(Number.isFinite);
            const range = contourRange(new Uint16Array(half.buffer));
            if (finite.length) {
                expect(range.minimum).toBe(Math.min(...finite));expect(range.maximum).toBe(Math.max(...finite));
            } else expect(range).toBeNull();
        }
    });
});
