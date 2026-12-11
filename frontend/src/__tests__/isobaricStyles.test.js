import {describe, expect, it, vi} from 'vitest';

vi.mock('autumnplot-gl', () => ({
    ColorMap: class {constructor(levels, colors, options) {Object.assign(this, {levels, colors, options});}},
    Contour: class {
        constructor(field, opts) {Object.assign(this, {field, opts});}
        async getContours() {return this.field;}
    },
    ContourLabels: class {
        constructor(contours, opts) {
            Object.assign(this, {contours, opts});
            this.onAdd = vi.fn(async () => {this.geometry = await contours.getContours();});
            this.updateField = vi.fn(async () => {this.geometry = await contours.getContours();});
            this.render = vi.fn();
            this.dispose = vi.fn();
        }
    },
}));

import {ISOBARIC_COLORS, isobaricBarbThinFactor, makeIsobaricTemperatureContour, makeIsobaricTemperatureLabels} from '../domain/dataProducts/isobaricStyles.js';

describe('isobaric map colors', () => {
    it('isolates the freezing contour between the cold and warm colors', () => {
        const contour = makeIsobaricTemperatureContour({}, {interval: 4, line_style: '--'});
        expect(contour.opts.interval).toBe(2);
        expect(contour.opts.cmap.levels[0]).toBeLessThan(0);
        expect(contour.opts.cmap.levels[1]).toBeGreaterThan(0);
        expect(contour.opts.cmap.colors).toEqual(['#7B219F']);
        expect(contour.opts.cmap.options).toEqual({underflow_color: '#60A5FA', overflow_color: '#F87171'});
        expect(ISOBARIC_COLORS).toMatchObject({height: '#FFFBB9', wind: '#929292'});
    });

    it.each([[141, 71, 32], [281, 141, 64], [1799, 1059, 512], [2, 2, 1]])(
        'scales thinning for a %i×%i grid while keeping a nested power-of-two lattice', (ni, nj, expected) => {
            expect(isobaricBarbThinFactor({ni, nj})).toBe(expected);
            expect(Number.isInteger(Math.log2(expected))).toBe(true);
        });

    it('matches labels to contour signs, shares geometry, and disposes every color group', async () => {
        const geometry = {'-8': [[]], '-4': [[]], '0': [[]], '4': [[]], '8': [[]]};
        const contour = makeIsobaricTemperatureContour(geometry, {interval: 4});
        const formatter = value => `${value}°C`;
        const labels = makeIsobaricTemperatureLabels(contour, {label_formatter: formatter, halo: true});
        const map = {}, gl = {};
        await labels.onAdd(map, gl);
        expect(labels.colorGroups.map(group => Object.keys(group.geometry).map(Number).sort((a, b) => a - b)))
            .toEqual([[-8, -4], [0], [4, 8]]);
        expect(labels.colorGroups.map(group => group.opts.text_color)).toEqual(['#60A5FA', '#7B219F', '#F87171']);
        for (const group of labels.colorGroups) {
            expect(group.opts.label_formatter).toBe(formatter);
            for (const [level, lines] of Object.entries(group.geometry)) expect(lines).toBe(geometry[level]);
        }
        await labels.updateField();
        labels.render(gl, {zoom: 4});
        labels.dispose(gl);
        for (const group of labels.colorGroups) {
            expect(group.updateField).toHaveBeenCalledOnce();
            expect(group.render).toHaveBeenCalledOnce();
            expect(group.dispose).toHaveBeenCalledWith(gl);
        }
        expect(labels.gl_elems).toBeNull();
    });
});
