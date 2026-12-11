import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

// Exercise the installed library's real grids and field sampling without starting
// browser workers. No grid, scalar field or vector field methods are mocked.
vi.mock('autumnplot-gl/lib/PlotComponent.js', () => ({layer_worker: {}}));
import {StructuredGrid} from 'autumnplot-gl/lib/grids/StructuredGrid.js';
import {PlateCarreeGrid} from 'autumnplot-gl/lib/grids/PlateCarreeGrid.js';
import {LambertGrid} from 'autumnplot-gl/lib/grids/LambertGrid.js';
import {RawVectorField} from 'autumnplot-gl/lib/RawField.js';
import {installStructuredGridThinning} from '../../external/autumnplot-gl-extensions/src/StructuredGridThinning.js';

let restore;
beforeEach(() => {restore = installStructuredGridThinning(StructuredGrid);});
afterEach(() => restore());

function referenceZoom(i, j, factor) {
    let zoom = 1;
    for (let step = factor; step > 1; step /= 2, zoom++) {
        if (i % step === 0 && j % step === 0) return zoom;
    }
    return zoom;
}

const factories = {
    latlon: () => new PlateCarreeGrid(129, 65, -120, 20, -80, 50),
    lambert: () => new LambertGrid(129, 65, -97.5, 38.5, [38.5, 38.5], -192000, -96000, 192000, 96000),
};

describe.each(Object.entries(factories))('%s structured barb thinning', (_name, makeGrid) => {
    it.each([1, 8, 64, 128, 256, 512, 4096])('preserves the original zoom lattice and wind samples for factor %i', factor => {
        const grid = makeGrid(), thin = grid.getThinnedGrid(factor, 7);
        const zooms = thin.getMinVisibleZoom(factor);
        const expected = [], visibleOriginal = [];
        for (let j = 0; j < grid.nj; j++) for (let i = 0; i < grid.ni; i++) {
            if (referenceZoom(i, j, factor) <= 7) visibleOriginal.push(i + j * grid.ni);
        }
        for (let j = 0; j < thin.nj; j++) for (let i = 0; i < thin.ni; i++) {
            expected.push(referenceZoom(i * thin.thin_x, j * thin.thin_y, factor));
        }
        expect([...zooms]).toEqual(expected);
        expect(zooms.every(zoom => zoom >= 1 && zoom <= 7)).toBe(true);

        const u = Float32Array.from({length: grid.ni * grid.nj}, (_, i) => i);
        const v = new Float32Array(u).map(value => -value);
        const wind = new RawVectorField(grid, u, v, {relative_to: 'earth'}).multiply(1.94384);
        const sampled = wind.getThinnedField(factor, 7);
        expect(sampled.relative_to).toBe('earth');
        expect([...sampled.u.iterateCPU()]).toEqual(visibleOriginal.map(i => u[i] * 1.94384));
        expect([...sampled.v.iterateCPU()]).toEqual(visibleOriginal.map(i => v[i] * 1.94384));
        expect(wind.grid).toBe(grid);
        expect(wind.u.raw_fields[0].data).toBe(u);
    });

    it.each([10, 12, 25, 100, 200, 255, 257])('handles non-power-of-two factor %i consistently in geometry and data', factor => {
        const grid = makeGrid(), normalized = 2 ** Math.ceil(Math.log2(factor));
        const actual = grid.getThinnedGrid(factor, 7), expected = grid.getThinnedGrid(normalized, 7);
        expect([actual.ni, actual.nj, actual.thin_x, actual.thin_y])
            .toEqual([expected.ni, expected.nj, expected.thin_x, expected.thin_y]);
        expect(actual.getMinVisibleZoom(factor)).toEqual(expected.getMinVisibleZoom(normalized));
        expect(actual.thinDataArray(grid, Float32Array.from({length: grid.ni * grid.nj}, (_, i) => i)))
            .toEqual(expected.thinDataArray(grid, Float32Array.from({length: grid.ni * grid.nj}, (_, i) => i)));
    });

    it('uses integer strides with a fractional map maximum zoom', () => {
        const grid = makeGrid();
        const actual = grid.getThinnedGrid(200, 7.5), expected = grid.getThinnedGrid(256, 7);
        expect([actual.thin_x, actual.thin_y]).toEqual([4, 4]);
        expect(actual.getMinVisibleZoom(200)).toEqual(expected.getMinVisibleZoom(256));
    });
});

it('assigns each retained row its own visibility levels', () => {
    const thin = new PlateCarreeGrid(9, 5, 0, 0, 8, 4).getThinnedGrid(256, 7);
    expect([thin.ni, thin.nj]).toEqual([3, 2]);
    expect([...thin.getMinVisibleZoom(256)]).toEqual([1, 7, 6, 7, 7, 7]);
});

it.each([0, -1, NaN, Infinity, '16', undefined, Number.MAX_VALUE])('rejects invalid factor %s before grid allocation or visibility work', factor => {
    const grid = factories.latlon();
    expect(() => grid.getThinnedGrid(factor, 7)).toThrow(RangeError);
    expect(() => grid.getMinVisibleZoom(factor)).toThrow(RangeError);
});

it('can restore the pinned upstream methods', () => {
    restore();
    const originalThin = StructuredGrid.prototype.xyThinFromMaxZoom;
    const originalZoom = StructuredGrid.prototype.getMinVisibleZoom;
    const undo = installStructuredGridThinning(StructuredGrid);
    undo();
    expect(StructuredGrid.prototype.xyThinFromMaxZoom).toBe(originalThin);
    expect(StructuredGrid.prototype.getMinVisibleZoom).toBe(originalZoom);
});
