import {readFile} from 'node:fs/promises';
import {beforeAll, describe, expect, it, vi} from 'vitest';
import {createDiagnosticsEngine} from '../services/diagnostics/engine.js';
import {createDiagnosticSmoother} from '../services/diagnostics/smoothing.js';

vi.mock('../services/gridDiagnostics.js', () => ({calculateGridDiagnostics: vi.fn()}));
vi.mock('../config/colormaps.js', () => ({default: {webnmap_wind300mb: {name: 'wind'}}}));
vi.mock('autumnplot-gl', () => {
    class RawScalarField {
        constructor(grid, data) {Object.assign(this, {grid, data});}
        sampleField() {return this.data[Math.floor(this.data.length / 2)];}
    }
    return {
        RawScalarField,
        RawVectorField: class {
            constructor(grid, u, v, options) {Object.assign(this, {grid, u, v, ...options});}
            magnitude() {return new RawScalarField(this.grid, Float32Array.from(this.u, (u, i) => Math.hypot(u, this.v[i])));}
        },
        ColorMap: class {constructor(levels, colors, options) {
            if (levels.length !== colors.length + 1) throw new Error('Invalid palette');
            Object.assign(this, {levels, colors, ...options});
        }},
        Contour: class {constructor(field, opts) {Object.assign(this, {field, opts});}},
        ContourLabels: class {constructor(contour, opts) {Object.assign(this, {contour, opts});}},
        ContourFill: class {constructor(field, opts) {Object.assign(this, {field, opts});}},
        Barbs: class {constructor(field, opts) {Object.assign(this, {field, opts});}},
        PlotLayer: class {constructor(id, field) {Object.assign(this, {id, field});}},
        makeColorBar: (cmap, options) => ({cmap, options}),
        makePaintballKey: (colors, labels) => ({colors, labels}),
    };
});
vi.mock('autumnplot-gl-extensions', () => ({
    ContourFill: class {},
    createDeformationAxes: (records, options) => ({records, options}),
}));

import * as apgl from 'autumnplot-gl';
import {calculateGridDiagnostics} from '../services/gridDiagnostics.js';
import products, {INPUT_SIGMA_KM} from '../domain/dataProducts/sfcoaHrrrDiagnostics.js';
const grid = {grid_type: 'lambert', ni: 65, nj: 65,
    proj_params: {lat_0: 38.5, lat_1: 38.5, lat_2: 38.5, lon_0: -97.5, a: 6371229, b: 6371229,
        x_first: -96000, x_last: 96000, y_first: -96000, y_last: 96000},
    getGridCoords: () => ({x: Float64Array.from({length: 65}, (_, i) => (i-32)*3000), y: Float64Array.from({length: 65}, (_, i) => (i-32)*3000)}),
    transform: (x, y) => [-97.5+x/90000, 38.5+y/111000]};
const field = fn => new apgl.RawScalarField(grid, Float32Array.from({length: 65*65}, (_, n) => fn((n%65-32)*3000, (Math.floor(n/65)-32)*3000)));
const data = () => ({hght_850mb: field(() => 1500), tmpk_850mb: field(x => 280 + x*1e-4),
    uwin_850mb: field(() => 10), vwin_850mb: field(() => 0), hght_250mb: field(() => 10500),
    uwin_250mb: field(x => 30 + x*1e-4), vwin_250mb: field((x, y) => y*1e-4)});
let engine;
beforeAll(async () => {
    engine = await createDiagnosticsEngine(await readFile(new URL('../wasm/diagnostics2d.wasm', import.meta.url)));
    calculateGridDiagnostics.mockImplementation(async request => engine.calculate(request));
});

describe('SfcOA diagnostic dataProducts using real WASM', () => {
    it('defines exactly the requested three native-field products and scales advection before plotting', async () => {
        expect(Object.keys(products)).toHaveLength(3);
        const product = products.sfcoa_hrrr_850mb_temperature_advection, original = data();
        const prepared = await product.prepare_data(original, grid);
        const output = product.make_layers(prepared, grid);
        const fill = output.layers.find(l => l.field instanceof apgl.ContourFill).field;
        expect(fill.field.data[2112]).toBeCloseTo(-3.6, 2);
        expect(original.tmpk_850mb.data[2112]).toBe(280);
        expect(output.sampler(0, 0).temperature_advection_c_per_hour).toBeCloseTo(-3.6, 2);
        const contours = output.layers.filter(l => l.field instanceof apgl.Contour).map(l => l.field);
        expect(contours.find(c => c.opts.interval === 3).field.data[2112]).toBe(150);
        expect(contours.find(c => c.opts.line_style === '--').field.data[2112]).toBeCloseTo(6.85, 2);
        expect(contours.find(c => c.opts.line_style === '--').opts.levels).toEqual([-2, 0, 2, 4, 6, 8, 10, 12, 14, 16]);
        expect(contours.find(c => c.opts.interval === 3).opts.levels).toEqual([150]);
        const barb = output.layers.find(l => l.field instanceof apgl.Barbs).field;
        expect(barb.field.relative_to).toBe('earth');
        expect(barb.field.u[2112]).toBeCloseTo(19.4375, 2);
    });
    it('plots scaled signed divergence in purple alongside knots-based speed and barbs', async () => {
        const product = products.sfcoa_hrrr_250mb_wind_divergence;
        const output = product.make_layers(await product.prepare_data(data(), grid), grid);
        const contours = output.layers.filter(l => l.field instanceof apgl.Contour).map(l => l.field);
        const negative = contours.find(c => c.opts.levels?.[0] === -16), positive = contours.find(c => c.opts.levels?.[0] === 4);
        expect(negative.opts.color).toBe('#cf70ee');
        expect(positive.opts.color).toBe('#cf70ee');
        expect(negative.opts.line_style).toBe('--');
        expect(positive.field.data[2112]).toBeCloseTo(20, 0);
        const fill = output.layers.find(l => l.field instanceof apgl.ContourFill).field;
        expect(fill.field.data[2112]).toBeCloseTo(30 * 1.94384, 1);
    });
    it('uses only earth-relative dilatation axes, masks weak strain, and avoids full coordinate caches', async () => {
        const product = products.sfcoa_hrrr_850mb_deformation_axes, input = data();
        input.uwin_850mb = field(x => x*1e-4); input.vwin_850mb = field((x, y) => -y*1e-4);
        const output = product.make_layers(await product.prepare_data(input, grid), grid);
        const axisLayers = output.layers.filter(l => l.field.records);
        expect(axisLayers).toHaveLength(1);
        const dilation = axisLayers[0].field;
        expect(dilation.records).toHaveLength(4);
        expect(dilation.options.length_km).toBe(52);
        dilation.records.forEach(r => {
            expect(Math.min(r.angle_deg, 180-r.angle_deg)).toBeLessThan(1.5);
        });
        expect(output.colorbar[0].labels).toEqual(['Dilatation axis']);
        input.uwin_850mb = field(() => 0); input.vwin_850mb = field(() => 0);
        const calm = product.make_layers(await product.prepare_data(input, grid), grid);
        expect(calm.layers.filter(l => l.field.records).every(l => !l.field.records.length)).toBe(true);
        expect(calm.layers.map(l => l.id)).toEqual(output.layers.map(l => l.id));
    });
    it('queues simultaneous products and preserves input buffers and unique layer IDs', async () => {
        const input = data(), ids = new Set();
        for (const [product, prepared] of await Promise.all(Object.values(products).map(async product => [product, await product.prepare_data(input, grid)]))) {
            expect(product.available_for).toEqual(['SPC_SFCOA_HRRR']);
            expect(product.title).toContain(`σ${INPUT_SIGMA_KM} km`);
            expect(product.data_keys.every(k => input[k])).toBe(true);
            for (const layer of product.make_layers(prepared, grid).layers) {
                expect(ids.has(layer.id)).toBe(false); ids.add(layer.id);
            }
        }
        expect(input.uwin_850mb.data.byteLength).toBe(65*65*4);
        expect(calculateGridDiagnostics.mock.calls.every(([r]) => r.windReference === 'earth' && r.smoothing.sigmaKm === INPUT_SIGMA_KM)).toBe(true);
    });
});

describe('high precision diagnostic smoothing', () => {
    it('matches a direct 2D Gaussian with missing neighbors, retaining the original hole', () => {
        const n = 7, original = Float64Array.from({length: n*n}, (_, i) => 300 + (i%7)*.01);
        original[24] = NaN;
        const values = original.slice();
        createDiagnosticSmoother(n, n, 1000, 1000, .5)(values);
        let sum = 0, weight = 0;
        for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) {
            const v = original[(2+y)*n+2+x], w = Math.exp(-.5*(x*x+y*y)/.25);
            if (Number.isFinite(v)) {sum += v*w; weight += w;}
        }
        expect(values[16]).toBeCloseTo(sum/weight, 11);
        expect(values[24]).toBeNaN();
        expect(values[16]).not.toBe(300); // Sub-Float16 temperature information survives.
        expect(() => createDiagnosticSmoother(7, 7, 1000, 1000, -1)).toThrow('sigmaKm');
    });
});
