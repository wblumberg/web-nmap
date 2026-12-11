import {readFileSync} from 'node:fs';
import {parse} from 'yaml';
import {describe, expect, it, vi} from 'vitest';
vi.mock('../config/colormaps.js', () => ({default: new Proxy({}, {get: (_, key) => ({name:key})})}));
vi.mock('autumnplot-gl', () => ({
    ColorMap: class {constructor(levels,colors) {if(colors.length !== levels.length-1) throw new Error('Invalid palette');}},
    RawScalarField: class {constructor(grid, data) {this.grid=grid;this.data=data;}},
    ContourFill: class {},
    Contour: class {constructor(field, options) {this.field=field;this.options=options;}},
    ContourLabels: class {constructor(contour, options) {this.contour=contour;this.options=options;}},
    PlotLayer: class {constructor(id, plot) {this.id=id;this.field=plot;}},
    makeColorBar: () => ({}),
}));
vi.mock('autumnplot-gl-extensions', () => ({
    ContourFill: class {constructor(field, options) {this.field=field;this.opts=options;}},
    StyledContour: class {
        constructor(field, options) {this.field=field;this.options=options;}
        styleAt(level) {return {color:this.options.color(level),line_width:this.options.line_width(level)};}
    },
    StyledContourLabels: class {constructor(contour, options) {this.contours=contour;this.options=options;}},
}));
import {ContourFill as PatternedContourFill} from 'autumnplot-gl-extensions';
import products from '../domain/dataProducts/sfcoaHrrr.js';
const definitions = parse(readFileSync(new URL('../../../backend/weather_definitions/sfcoa_hrrr_fields.yaml', import.meta.url), 'utf8'));
import {analysisRevisionFrame} from '../domain/analysisRevision.js';
function field(value) {
    return {add: x => field(value+x), multiply: x => field(value*x),
        sampleField: () => value, renderCPU() {return this;}};
}

describe('SPC analysis display', () => {
    it('renders every registered diagnostic with an analysis valid-time title', () => {
        expect(Object.keys(products).sort()).toEqual([...Object.keys(definitions).map(name => `sfcoa_hrrr_${name}`), 'sfcoa_hrrr_mlcape_contour'].sort());
        for (const [name] of Object.entries(definitions)) {
            const product=products[`sfcoa_hrrr_${name}`];
            expect(product.available_for).toEqual(['SPC_SFCOA_HRRR']);
            expect(product.title).toContain('{valid_HH}');
            expect(product.title).not.toContain('{fhr');
            expect(product.make_layers({[name]: field(1)}).layers.length).toBeGreaterThan(0);
        }
    });
    it('builds the SPC CAPE/CIN composite without relying on helpers from other product modules', () => {
        const product = Object.values(products).find(p => p.label === 'MLCAPE and MLCIN');
        const grid = {ni: 3, nj: 3};
        const cin = {grid, data: new Float32Array([-25,-50,-75,-100,-150,-200,NaN,0,-1])};
        const cape = {grid, data: new Float32Array(9).fill(1500)};
        const output = product.make_layers({ml_cape: cape, ml_cinh: cin}, grid);
        expect(products.sfcoa_hrrr_mlcape_contour).toBe(product);
        expect(products).not.toHaveProperty('mlcape_contour');
        expect(product.data_keys).toEqual(['ml_cape', 'ml_cinh']);
        expect(output.layers).toHaveLength(3);
        expect(output.layers.slice(0, 2).map(layer => layer.id)).toEqual([
            'sfcoa_hrrr_mlcin_fill', 'sfcoa_hrrr_mlcape_contour',
        ]);
        for (const layer of output.layers.slice(0, 1)) {
            expect(layer.field).toBeInstanceOf(PatternedContourFill);
            expect(layer.field.field).toBe(cin);
        }
        expect(output.layers[0].field.opts.patterns.map(pattern => pattern.range))
            .toEqual([[-100,-50],[-Infinity,-100]]);
        const contour = output.layers[1].field;
        expect([...contour.field.data]).toEqual(new Array(9).fill(1500));
        const contours = output.layers.filter(layer => layer.field.options?.levels);
        const labels = output.layers.filter(layer => layer.field.contours);
        expect(labels).toHaveLength(1);
        expect(labels.flatMap(layer => layer.field.contours.options.levels))
            .toEqual(contours.flatMap(layer => layer.field.options.levels));
        expect(labels[0].id).toBe('sfcoa_hrrr_mlcape_labels');
    });
    it('uses the same explicit color for each CAPE contour and its labels, including color transitions', () => {
        const grid = {ni: 3, nj: 3};
        const data = {ml_cape: {data: new Float32Array(9).fill(1500)}, ml_cinh: {}};
        const {layers} = products.sfcoa_hrrr_mlcape_contour.make_layers(data, grid);
        const labels = layers.filter(layer => layer.field.contours);
        const colorsByLevel = new Map();
        for (const layer of labels) {
            const label = layer.field;
            const contour = label.contours;
            expect(layers.some(line => line.field === contour)).toBe(true);
            expect(label.options.text_color).toBeUndefined(); // Inherits each level's line color.
            expect(contour.options).not.toHaveProperty('cmap');
            for (const level of contour.options.levels) colorsByLevel.set(level, contour.styleAt(level).color);
        }
        expect(colorsByLevel.get(100)).toBe('#FFB6C1');
        expect(colorsByLevel.get(250)).toBe('#FFB6C1');
        expect(colorsByLevel.get(500)).toBe('#e83a4b');
        expect(colorsByLevel.get(2500)).toBe('#9c222e');
        expect(colorsByLevel.get(4000)).toBe('#b83c8f');
        expect(layers[1].field.styleAt(500).line_width).toBe(1);
        expect(layers[1].field.styleAt(1000).line_width).toBe(2.5);
    });
    it('converts absolute temperature, pressure and PW while preserving CIN sign', () => {
        function sample(name, value) {
            return products[`sfcoa_hrrr_${name}`].make_layers({[name]: field(value)}).sampler(0, 0)[name];
        }
        expect(sample('tmpk_2m', 273.15)).toBeCloseTo(32);
        expect(sample('pres_msl', 100000)).toBe(1000);
        expect(sample('pwat', 25.4)).toBeCloseTo(1);
        expect(sample('ml_cinh', -100)).toBe(-100);
        expect(sample('ml_li', -5)).toBe(-5);
    });
    it('replaces the same hourly slot and rejects duplicate or downgraded revisions', () => {
        const times=[new Date('2026-11-14T12:00Z'),new Date('2026-11-14T13:00Z')];
        const keys=['20261114_1200','20261114_1300'];
        const first='20261114_1300_firstguess_0123456789abcdef';
        const final='20261114_1300_final_0123456789abcdef';
        const apiKeys=new Map([[keys[1],first]]);
        expect(analysisRevisionFrame('SPC_SFCOA_HRRR',times,keys,apiKeys,final,times[1])).toEqual({index:1,skip:false});
        expect(analysisRevisionFrame('SPC_SFCOA_HRRR',times,keys,apiKeys,first,times[1]).skip).toBe(true);
        apiKeys.set(keys[1],final);
        expect(analysisRevisionFrame('SPC_SFCOA_HRRR',times,keys,apiKeys,first,times[1]).skip).toBe(true);
        expect(analysisRevisionFrame('MRMS',times,keys,apiKeys,final,times[1])).toEqual({index:-1,skip:false});
    });
});
