import { describe, expect, it, vi } from 'vitest';
vi.mock('autumnplot-gl', () => ({
    colormaps: {},
    UnstructuredGrid: class { constructor(coords) { this.coords = coords; this.ni = coords.length; this.nj = 1; } },
    RawObsField: class { constructor(grid, data) { Object.assign(this, {grid, data}); } },
    PlotLayer: class { constructor(id, field) { Object.assign(this, {id, field}); } },
    makeColorBar: (_cmap, options) => ({options}),
    PlotComponent: class {},
    StationPlot: class { constructor(field, options) { Object.assign(this, {field, options}); } },
    RawVectorField: class { constructor(grid, u_ary, v_ary, options) {
        Object.assign(this, {grid, u_ary, v_ary, ...options});
    } },
    Barbs: class {
        constructor(fields, opts) { Object.assign(this, {fields, opts}); }
        async onAdd() {} render() {}
    },
}));
vi.mock('../../external/autumnplot-gl-extensions/src/Geometry.js', () => ({
    GeometryComponent: class { constructor(features, options) { Object.assign(this, {features, options}); } },
}));
vi.mock('../config/colormaps.js', () => ({default: {pw_t2m: {
    getColor: v => v < 32 ? '#0000ff' : '#ff0000',
}}}));
vi.mock('autumnplot-gl-extensions', async () => ({
    ...await import('../../external/autumnplot-gl-extensions/src/ScalarColoredBarbs.js'),
    GeometryComponent: class {},
}));
import * as apgl from 'autumnplot-gl';
import pointProducts from '../domain/dataProducts/point.js';
import { ScalarColoredBarbs, ScalarColoredStationPlot } from '../../external/autumnplot-gl-extensions/src/ScalarColoredBarbs.js';
import { createVectorArrows, createDeformationAxes } from '../../external/autumnplot-gl-extensions/src/VectorGeometry.js';

const coord = { lon: 0, lat: 0 };
const cmap = {getColor: vi.fn(v => v < 32 ? '#0000ff' : '#ff0000')};
const grid = {ni: 5, nj: 1};
function station(rows) {
    return new ScalarColoredStationPlot({grid, data: rows}, {
        thin_fac: 25, config: {wind: {type: 'barb', cmap, color_by: 'temperature', missing_color: '#808080'}},
    });
}

describe('independent scalar barb colors', () => {
    it('colors equal wind speeds differently and retains full-grid thinning/missing values', () => {
        const plot = station([
            {wind: [50, 180], temperature: 20}, {wind: [50, 180], temperature: 80},
            {wind: [50, 90], temperature: null}, {wind: [null, 90], temperature: 80},
        ]);
        const batches = plot.components[0].components;
        expect(batches.map(b => b.opts.color)).toEqual(['#0000ff', '#ff0000', '#808080']);
        expect(batches.every(b => b.fields.grid === grid && b.opts.thin_fac === 25 && b.opts.cmap === null)).toBe(true);
        expect(batches[0].fields.v_ary[0]).toBeCloseTo(50);
        expect(batches[1].fields.v_ary[1]).toBeCloseTo(50);
        expect(Number.isNaN(batches[0].fields.v_ary[1])).toBe(true);
        expect(Number.isNaN(batches[1].fields.v_ary[3])).toBe(true);
        expect(Number.isNaN(batches[0].fields.v_ary[4])).toBe(true);
    });
    it('rebuilds colors when observations change', async () => {
        const plot = station([{wind: [20, 90], temperature: 0}]);
        const map = {triggerRepaint: vi.fn()};
        await plot.onAdd(map, {});
        await plot.updateField({grid, data: [{wind: [30, 270], temperature: 80}]});
        expect(plot.components[0].components[0].opts.color).toBe('#ff0000');
        expect(plot.components[0].components[0].fields.u_ary[0]).toBeCloseTo(30);
        expect(map.triggerRepaint).toHaveBeenCalled();
    });
    it('rejects incompatible scalar lengths', () => {
        expect(() => new ScalarColoredBarbs({u_ary: [1]}, [1, 2], {cmap})).toThrow('lengths');
    });
});

describe('vector and deformation geometry', () => {
    it('points arrows east/north and scales shaft length with magnitude', () => {
        const result = createVectorArrows([{coord, u: 10, v: 0}, {coord, u: 20, v: 0},
            {coord, u: 0, v: 10}, {coord, u: 0, v: 0}, {coord, u: null, v: 5}]);
        expect(result.features).toHaveLength(3);
        const tips = result.features.map(f => f.geometry.coordinates[0][1]);
        expect(tips[0][0]).toBeGreaterThan(0);
        expect(tips[0][1]).toBeCloseTo(0);
        expect(tips[1][0]).toBeCloseTo(2 * tips[0][0]);
        expect(tips[2][0]).toBeCloseTo(0);
        expect(tips[2][1]).toBeGreaterThan(0);
        const head = result.features[0].geometry.coordinates[1];
        expect(head[0][0]).toBeLessThan(tips[0][0]);
        expect(head[0][1] * head[2][1]).toBeLessThan(0);
    });
    it('centers axes with correct eigenvector orientation and no arrowheads', () => {
        const result = createDeformationAxes([
            {coord, stretching: 1, shearing: 0}, {coord, stretching: -1, shearing: 0},
            {coord, stretching: 0, shearing: 1}, {coord, angle_deg: 225},
            {coord, stretching: 0, shearing: 0}, {coord, stretching: null, shearing: 1},
        ]);
        expect(result.features).toHaveLength(4);
        const lines = result.features.map(f => f.geometry.coordinates);
        expect(result.features.every(f => f.geometry.type === 'LineString')).toBe(true);
        expect(lines[0][1]).toEqual([0, 0]);
        expect(lines[0][0][0]).toBeCloseTo(-lines[0][2][0]);
        expect(lines[0][2][1]).toBeCloseTo(0);
        expect(lines[1][2][0]).toBeCloseTo(0);
        expect(lines[1][2][1]).toBeGreaterThan(0);
        expect(lines[2][2][0]).toBeCloseTo(lines[2][2][1], 4);
        expect(lines[3][0][0]).toBeCloseTo(lines[2][2][0]);
    });
    it('validates sizes and keeps dateline endpoints continuous', () => {
        expect(() => createVectorArrows([], {km_per_unit: -1})).toThrow();
        expect(() => createDeformationAxes([], {length_km: 0})).toThrow();
        const [start, end] = createVectorArrows([{coord: {lon: 179.9, lat: 0}, u: 100, v: 0}])
            .features[0].geometry.coordinates[0];
        expect(end[0] - start[0]).toBeLessThan(1);
        expect(end[0]).toBeGreaterThan(180);
    });
});


describe('RECON product integration', () => {
    it('converts temperatures to Fahrenheit and builds independently colored barbs', () => {
        vi.stubGlobal('apgl', apgl);
        const log = vi.spyOn(console, 'log').mockImplementation(() => {});
        try {
            const result = pointProducts.recon_winds.make_layers({obs_json: [
                {coord, data: {wind_speed_kt: 50, wind_dir_deg: 180, flight_level_temp_c: -10}},
                {coord, data: {wind_speed_kt: 50, wind_dir_deg: 180, flight_level_temp_c: 10}},
                {coord, data: {wind_speed_kt: 50, wind_dir_deg: 90}},
            ]});
            const plot = result.layers[0].field;
            expect(plot).toBeInstanceOf(ScalarColoredStationPlot);
            expect(plot.field.data.map(d => d.flight_level_temp_f)).toEqual([14, 50, null]);
            expect(plot.field.data[0].wind).toEqual([50, 180]);
            expect(plot.components[0].components.map(b => b.opts.color)).toEqual(['#0000ff', '#ff0000', '#808080']);
            expect(result.colorbar[0].options.label).toContain('Temperature (°F)');
        } finally { log.mockRestore(); vi.unstubAllGlobals(); }
    });
});
