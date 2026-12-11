import {describe, expect, it} from 'vitest';
import {prepareShearArrays} from '../services/prepareShearArrays.js';
import {serializeDiagnosticInput} from '../services/diagnostics/inputs.js';
import {Float16Array} from '../services/decoding/float16.js';

describe('worker shear preparation', () => {
    it.each([['float32', Float32Array], ['float16', Float16Array]])('retains weak magnitudes for contours, masks barbs, and preserves missing pairs (%s)', (_, ArrayType) => {
        const u = new ArrayType([3, -20, NaN, -9999, 20]);
        const v = new ArrayType([4, 0, 10, 20, Infinity]);
        const result = prepareShearArrays({u: serializeDiagnosticInput(u), v: serializeDiagnosticInput(v), minimumKnots: 30});
        const knots = new Float16Array(result.u), north = new Float16Array(result.v), speed = new Float16Array(result.magnitude);
        expect(knots[0]).toBeNaN();
        expect(speed[0]).toBeCloseTo(5 * 1.94384, 1);
        expect(knots[1]).toBeCloseTo(-20 * 1.94384, 1);
        expect(north[1]).toBe(0);
        for (const index of [2, 3, 4]) {
            expect(knots[index]).toBeNaN();
            expect(north[index]).toBeNaN();
            expect(speed[index]).toBeNaN();
        }
        expect(u[0]).toBe(3);
        expect(u.buffer.byteLength).toBeGreaterThan(0);
    });

    it('rejects mismatched input shapes', () => {
        expect(() => prepareShearArrays({u: serializeDiagnosticInput(new Float32Array(2)),
            v: serializeDiagnosticInput(new Float32Array(3)), minimumKnots: 30})).toThrow('dimensions');
    });
});
