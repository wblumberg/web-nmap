import {readFile} from 'node:fs/promises';
import {beforeAll, describe, expect, it} from 'vitest';
import {Float16Array} from '../services/decoding/float16.js';
import {initializeSmoothing} from '../services/smoothingWasm.js';
import {resolveSmoothingOptions} from '../domain/smoothingOptions.js';
import {smooth2D} from '../domain/dataProducts/utils.js';
import {smoothFloat16} from '../domain/dataProducts/smoothFloat16.js';

beforeAll(async () => {
    expect(await initializeSmoothing(await readFile(new URL('../wasm/smooth2d.wasm', import.meta.url)))).toBe(true);
});
const bits = data => new Uint16Array(data.buffer, data.byteOffset, data.length);

describe('configurable physical smoothing', () => {
    it.each([[3,16], [6,4], [12,1]])('uses comparable 20 km widths at %i km spacing (%i passes)', (spacing, passes) => {
        const result = resolveSmoothingOptions({fwhmKm: 20, gridSpacingKm: spacing});
        expect(result.passesX).toBe(passes);
        expect(result.passesY).toBe(passes);
        expect(Math.abs(result.actualFwhmXKm - 20)).toBeLessThan(0.1);
    });
    it('infers native projected spacing and honors explicit custom settings', () => {
        const grid = {type: 'lcc', ni: 11, nj: 11, ll_x: 0, ur_x: 30000, ll_y: 0, ur_y: 60000};
        const result = resolveSmoothingOptions({fwhmKm: 20, grid});
        expect(result.dxKm).toBe(3);
        expect(result.dyKm).toBe(6);
        expect([result.passesX, result.passesY]).toEqual([16,4]);
        expect(resolveSmoothingOptions({fwhmKm: 30, gridSpacingKm: 3}).passesX).toBe(36);
        expect(resolveSmoothingOptions({fwhmKm: 15, gridSpacingKm: 3}).passesX).toBe(9);
        expect(resolveSmoothingOptions({fwhmKm: 20, grid, dxKm: 6, dyKm: 6}).passesX).toBe(4);
    });
    it('accepts API grid metadata and does not treat lat/lon degrees as metres', () => {
        const grid = {grid_type: 'lambert', ni: 11, nj: 11, proj_params: {x_first: 0, x_last: 30000, y_first: 0, y_last: 30000}};
        expect(resolveSmoothingOptions({fwhmKm: 20, grid}).passesX).toBe(16);
        expect(() => resolveSmoothingOptions({fwhmKm: 20, grid: {type: 'latlon', ni: 11, nj: 11, ll_x: -100, ur_x: -90}})).toThrow('dxKm');
    });
    it.each([[0,3], [3,0], [3,5], [5,2], [0,0]])('matches Float16 JS with x=%i/y=%i passes', (x,y) => {
        const nx = 31, ny = 31;
        const input = new Float16Array(nx * ny);
        for (let i = 0; i < input.length; i++) input[i] = i % 23 ? Math.sin(i) * 2000 : NaN;
        // The physical widths below resolve exactly to the chosen pass counts.
        const fwhmKm = 2 * Math.sqrt(Math.LN2 * Math.max(x,y));
        const options = Math.max(x,y) ? {
            fwhmKm,
            dxKm: x ? Math.sqrt(Math.max(x,y) / x) : 1e6,
            dyKm: y ? Math.sqrt(Math.max(x,y) / y) : 1e6,
        } : {fwhmKm: 0};
        const actual = smooth2D(input, nx, ny, options);
        const expected = smoothFloat16(input, nx, ny, x, -9999, Float16Array, y);
        expect(bits(actual)).toEqual(bits(expected));
    });
    it('gives a physically circular response on rectangular cells', () => {
        const nx = 81, ny = 81, center = 40;
        const input = new Float16Array(nx * ny);
        input[center * nx + center] = 10000;
        const output = smooth2D(input, nx, ny, {fwhmKm: 20, dxKm: 3, dyKm: 6});
        let mass = 0, xMoment = 0, yMoment = 0;
        for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
            const value = output[y * nx + x];
            mass += value;
            xMoment += value * ((x - center) * 3) ** 2;
            yMoment += value * ((y - center) * 6) ** 2;
        }
        expect(Math.abs(xMoment / mass - 72)).toBeLessThan(1);
        expect(Math.abs(yMoment / mass - 72)).toBeLessThan(1);
    });
    it('suppresses small wiggles more strongly than three passes while retaining a broad gradient', () => {
        const nx = 129, ny = 129;
        const input = new Float16Array(nx * ny);
        const baseline = (x,y) => 1000 + x * 4 + y * 2;
        for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
            input[y * nx + x] = baseline(x,y) + 80 * Math.sin(x * Math.PI / 4) * Math.sin(y * Math.PI / 4);
        }
        const previous = smooth2D(input, nx, ny, 3);
        const updated = smooth2D(input, nx, ny, {fwhmKm: 20, gridSpacingKm: 3});
        function residual(field) {
            let sum = 0, count = 0;
            for (let y = 25; y < ny - 25; y++) for (let x = 25; x < nx - 25; x++) {
                sum += (field[y * nx + x] - baseline(x,y)) ** 2;
                count++;
            }
            return Math.sqrt(sum / count);
        }
        expect(residual(updated)).toBeLessThan(residual(previous) * 0.2);
    });
    it('supports zero width and explicit pass counts and rejects ambiguous or invalid options', () => {
        expect(resolveSmoothingOptions({fwhmKm: 0})).toEqual({passesX: 0, passesY: 0});
        expect(resolveSmoothingOptions({passes: 5})).toEqual({passesX: 5, passesY: 5});
        for (const options of [{fwhmKm: -1}, {fwhmKm: NaN}, {fwhmKm: 20}, {fwhmKm: 20, gridSpacingKm: 0}, {fwhmKm: 20, passes: 2}]) {
            expect(() => resolveSmoothingOptions(options)).toThrow();
        }
    });
});
