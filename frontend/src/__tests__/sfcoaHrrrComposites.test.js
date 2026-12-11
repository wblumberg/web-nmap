import {readFileSync} from 'node:fs';
import {parse} from 'yaml';
import {describe, expect, it, vi} from 'vitest';

vi.mock('../config/colormaps.js', () => ({default: new Proxy({}, {get: (_, key) => ({name: key, getColor: () => '#56aa88'})})}));
vi.mock('autumnplot-gl', () => {
    class RawScalarField {
        constructor(grid, data) {Object.assign(this, {grid, data});}
        renderCPU() {return this;}
        sampleField() {return this.data[0];}
    }
    return {
        RawScalarField,
        RawVectorField: class {
            constructor(grid, u_ary, v_ary, options) {Object.assign(this, {grid, u_ary, v_ary, ...options});}
            magnitude() {return new RawScalarField(this.grid, this.u_ary.map((u, i) => Math.hypot(u, this.v_ary[i])));}
        },
        ColorMap: class {
            constructor(levels, colors, options = {}) {
                if (colors.length !== levels.length - 1) throw new Error('Invalid palette');
                Object.assign(this, {levels, colors, ...options});
            }
        },
        Contour: class {constructor(field, opts) {Object.assign(this, {field, opts});}},
        ContourLabels: class {constructor(contour, opts) {Object.assign(this, {contour, opts});}},
        Barbs: class {constructor(fields, opts) {Object.assign(this, {fields, opts});}},
        PlotLayer: class {constructor(id, field) {Object.assign(this, {id, field});}},
        makeColorBar: (cmap, options) => ({cmap, options}),
        makePaintballKey: (colors, labels, options) => ({colors, labels, options}),
    };
});
vi.mock('autumnplot-gl-extensions', () => ({
    ContourFill: class {constructor(field, opts) {Object.assign(this, {field, opts});}},
}));

import {Float16Array} from '../services/decoding/float16.js';
import * as apgl from 'autumnplot-gl';
import {ContourFill} from 'autumnplot-gl-extensions';
import composites from '../domain/dataProducts/sfcoaHrrrComposite.js';
import adaptations from '../domain/dataProducts/sfcoaHrrrMesoanalysis.js';
import {KNOTS_PER_MS, RED_CIN_COLORS, STORM_MOTION_COLOR} from '../domain/dataProducts/sfcoaHrrrStyles.js';
const surface = parse(readFileSync(new URL('../../../backend/weather_definitions/sfcoa_hrrr_fields.yaml', import.meta.url), 'utf8'));
const winds = parse(readFileSync(new URL('../../../backend/weather_definitions/sfcoa_hrrr_winds.yaml', import.meta.url), 'utf8'));
const diagnostics = parse(readFileSync(new URL('../../../backend/weather_definitions/sfcoa_hrrr_diagnostics.yaml', import.meta.url), 'utf8'));

const grid = {ni: 4, nj: 3};
const field = (values, g = grid) => new apgl.RawScalarField(g,
    typeof values === 'number' ? new Float32Array(g.ni * g.nj).fill(values) : Float32Array.from(values));
const cinValues = [NaN, 0, -39, -40, -79, -80, -119, -120, -159, -160, -200, -9999];
const scpData = () => ({scp: field(4), ml_cinh: field(cinValues),
    supercell_right_mover_u: field(10), supercell_right_mover_v: field(-5)});
const hatch = output => output.layers.find(l => l.field instanceof ContourFill)?.field;
const barbs = output => output.layers.filter(l => l.field instanceof apgl.Barbs).map(l => l.field);
const contours = output => output.layers.filter(l => l.field instanceof apgl.Contour).map(l => l.field);

function bandColors(fill) {
    return [...fill.field.data].map(value => Number.isFinite(value)
        ? fill.opts.patterns.find(p => value >= p.range[0] && value < p.range[1])?.color ?? null : null);
}

describe('SPC severe-weather composites', () => {
    it('uses the four requested CIN thresholds, including exact boundaries, and masks zero/missing values', () => {
        const result = composites.sfcoa_hrrr_scp_storm_motion_cin.make_layers(scpData(), grid);
        const fill = hatch(result);
        const [light, medium, strong, dark] = RED_CIN_COLORS;
        expect(bandColors(fill)).toEqual([null, null, null, light, light, medium, medium, strong, strong, dark, dark, null]);
        expect(fill.opts.patterns.every(p => p.type === 'hatch')).toBe(true);
        expect(fill.opts.cmap.colors).toEqual(['#00000000']);
        // Original CIN is not modified or smoothed.
        expect([...scpData().ml_cinh.data]).toEqual(cinValues);
    });
    it.each([undefined, field(0), field(NaN)])('keeps SCP and storm motion when CIN has no hatching (%s)', cin => {
        const data = scpData(); data.ml_cinh = cin;
        const result = composites.sfcoa_hrrr_scp_storm_motion_cin.make_layers(data, grid);
        expect(hatch(result)).toBeUndefined();
        expect(contours(result).length).toBeGreaterThan(0);
        expect(barbs(result)).toHaveLength(1);
    });
    it('uses native Bunkers right-mover components, knots, earth-relative winds, and light brown barbs', () => {
        const data = scpData();
        const result = composites.sfcoa_hrrr_scp_storm_motion_cin.make_layers(data, grid);
        const [barb] = barbs(result);
        expect(barb.opts.color).toBe(STORM_MOTION_COLOR);
        expect(barb.fields.u_ary[0]).toBeCloseTo(10 * KNOTS_PER_MS);
        expect(barb.fields.v_ary[0]).toBeCloseTo(-5 * KNOTS_PER_MS);
        expect(barb.fields.relative_to).toBe('earth');
        expect(result.sampler(0, 0).scp).toBe(4);
    });
    it('masks weak/missing effective shear, preserves signs, and uses magnitude coloring', () => {
        const data = {ml_cape: field(1500),
            effective_shear_u: field([5, 15, -15, NaN, -9999, 15, 15, 15, 15, 15, 15, 15]),
            effective_shear_v: field([0, 0, 0, 15, 15, NaN, 0, 0, 0, 0, 0, 0])};
        const result = composites.sfcoa_hrrr_eff_shear_and_mlcape.make_layers(data, grid);
        const [barb] = barbs(result);
        expect(Number.isNaN(barb.fields.u_ary[0])).toBe(true);
        expect(barb.fields.u_ary[1]).toBeCloseTo(15 * KNOTS_PER_MS);
        expect(barb.fields.u_ary[2]).toBeCloseTo(-15 * KNOTS_PER_MS);
        for (const i of [3, 4, 5]) {
            expect(Number.isNaN(barb.fields.u_ary[i])).toBe(true);
            expect(Number.isNaN(barb.fields.v_ary[i])).toBe(true);
        }
        expect(barb.opts.cmap.levels).toEqual([20, 30, 40, 50, 60]);
        const colors = new Map(contours(result).flatMap(c => c.opts.levels.map(level => [level, c.opts.color])));
        expect(colors.get(2500)).toBe('#9c222e');
        expect(colors.get(4000)).toBe('#b83c8f');
    });
    it('plots effective STP with the existing CAPE/CIN cyan and blue hatching', () => {
        const data = {stp_eff: field(2), ml_cinh: field([-25, -50, -75, -100, -150, -200, NaN, 0, -1, -9999, 0, -120])};
        const result = composites.sfcoa_hrrr_stp_cin.make_layers(data, grid);
        expect(bandColors(hatch(result))).toEqual([null, null, '#43bddc', '#43bddc', '#4380dc', '#4380dc', null, null, null, null, null, '#4380dc']);
        expect(contours(result).flatMap(c => c.opts.levels)).toContain(0.5);
        for (const layer of result.layers.filter(l => l.field instanceof apgl.ContourLabels)) {
            expect(layer.field.opts.text_color).toBe(layer.field.contour.opts.color);
        }
    });
});

describe('adapted SPC mesoanalysis products', () => {
    const all = {...composites, ...adaptations};
    const knownKeys = new Set([...Object.keys(surface), ...Object.keys(winds), ...Object.keys(diagnostics),
        ...[925,850,700,500,250].flatMap(level => ['uwin','vwin','tmpk','mixr','hght'].map(name => `${name}_${level}mb`))]);
    it('builds every adaptation from ingestible native fields with unique layer IDs and analysis titles', () => {
        expect(Object.keys(all)).toHaveLength(21);
        const globalIds = new Set();
        for (const [id, product] of Object.entries(all)) {
            expect(product.available_for).toEqual(['SPC_SFCOA_HRRR']);
            expect(product.title).toContain('{valid_HH}');
            expect(product.title).not.toContain('{fhr');
            expect(product.data_keys.every(key => knownKeys.has(key))).toBe(true);
            const data = Object.fromEntries(product.data_keys.map(key => [key, field(key === 'ml_cinh' ? -120 : 10)]));
            const result = product.make_layers(data, grid);
            expect(result.layers.length, id).toBeGreaterThan(0);
            for (const layer of result.layers) {
                const component = layer.field;
                const scalar = component.contour?.field ?? component.field;
                if (scalar?.data) expect(scalar.data, id).toBeInstanceOf(Float16Array);
                if (component.fields?.u_ary) {
                    expect(component.fields.u_ary, id).toBeInstanceOf(Float16Array);
                    expect(component.fields.v_ary, id).toBeInstanceOf(Float16Array);
                }
            }
            for (const layer of result.layers) {
                expect(globalIds.has(layer.id), layer.id).toBe(false);
                globalIds.add(layer.id);
            }
            expect(typeof result.sampler).toBe('function');
        }
    });
    it('converts upper-air temperature to Celsius and wind to knots, leaving height in meters', () => {
        for (const level of [500, 700, 850]) {
            const product = adaptations[`sfcoa_hrrr_${level}mb_map`];
            const data = {[`hght_${level}mb`]: field(5500), [`tmpk_${level}mb`]: field(273.15),
                [`uwin_${level}mb`]: field(10), [`vwin_${level}mb`]: field(-10)};
            const result = product.make_layers(data, grid);
            const c = contours(result);
            expect(c.find(c => c.opts.line_style === '--').field.data[0]).toBeCloseTo(0, 3);
            expect(c.find(c => c.opts.interval === 60).field.data[0]).toBe(5500);
            expect(barbs(result)[0].fields.u_ary[0]).toBeCloseTo(10 * KNOTS_PER_MS);
            expect(barbs(result)[0].fields.relative_to).toBe('earth');
        }
    });
    it('converts lazily backed Pa before allocating Float16 display grids', () => {
        const pressure = {
            *iterateCPU() {for (let i = 0; i < grid.ni * grid.nj; i++) yield 100000;},
            renderCPU() {throw new Error('Pa must not be materialized into Float16 before conversion');},
        };
        const result = adaptations.sfcoa_hrrr_mslp_yellow.make_layers({pres_msl: pressure}, grid);
        const data = contours(result)[0].field.data;
        expect(data).toBeInstanceOf(Float16Array);
        expect([...data]).toEqual(new Array(grid.ni * grid.nj).fill(1000));
    });
    it('converts MSLP Pa to hPa and retains the requested contour interval', () => {
        for (const [id, interval] of [['sfcoa_hrrr_mslp_yellow', 4], ['sfcoa_hrrr_mslp_pink_2mb', 2]]) {
            const result = adaptations[id].make_layers({pres_msl: field(100000)}, grid);
            expect(contours(result)[0].field.data[0]).toBe(1000);
            expect(contours(result)[0].opts.interval).toBe(interval);
        }
    });
    it('converts dewpoint K to Fahrenheit and crossovers to knots', () => {
        const dewpoint = adaptations.sfcoa_hrrr_sfc_dwpt_contour.make_layers({dwpk_2m: field(273.15)}, grid);
        expect(contours(dewpoint)[0].field.data[0]).toBeCloseTo(32, 3);
        const product = adaptations.sfcoa_hrrr_wind_crossover;
        const data = Object.fromEntries(product.data_keys.map(key => [key, field(10)]));
        const result = product.make_layers(data, grid);
        expect(barbs(result)).toHaveLength(2);
        expect(barbs(result).every(b => Math.abs(b.fields.u_ary[0] - 10 * KNOTS_PER_MS) < 0.001)).toBe(true);
    });
});
