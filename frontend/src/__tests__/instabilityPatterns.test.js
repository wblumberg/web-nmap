import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../config/colormaps.js', () => ({ default: {} }));
const {contourFillCalls} = vi.hoisted(() => ({contourFillCalls: []}));
vi.mock('autumnplot-gl-extensions', () => ({
    ContourFill: class {
        constructor(field, options) {
            this.field = field;
            this.opts = options;
            contourFillCalls.push({field, options});
        }
    },
}));
import instability from '../domain/dataProducts/instability.js';

describe('patterned instability products', () => {
    beforeEach(() => {
        contourFillCalls.length = 0;
        class RawScalarField {
            constructor(grid, data) {this.grid=grid;this.data=data;}
            sampleField() {return -75;}
        }
        class ColorMap {
            constructor(levels, colors, options) {this.levels=levels;this.colors=colors;this.options=options;}
        }
        class PlotLayer {
            constructor(id, field) {this.id=id;this.field=field;}
        }
        globalThis.apgl = {RawScalarField, ColorMap, PlotLayer, Contour: class {}, ContourLabels: class {}};
    });

    function expectCinBands() {
        expect(contourFillCalls).toHaveLength(2);
        expect(contourFillCalls.map(({options})=>options.patterns[0])).toEqual([
            {range:[-100,-50],type:'hatch',color:'#43bddc',opacity:.9,spacing:9,width:1.5,angle:45},
            {range:[-Infinity,-100],type:'hatch',color:'#4380dc',opacity:.9,spacing:9,width:1.5,angle:45},
        ]);
        expect(contourFillCalls[0].options.cmap.colors).toEqual(['#00000000']);
    }

    it('uses the extended fill for both CIN intervals and preserves sampling', () => {
        const product=instability.mlcin_lt50_hatched;
        const result=product.make_layers({mlcin:{data:new Float32Array([-25,-50,-51,-100])}}, {ni:2,nj:2});
        expect(result.layers.map(layer=>layer.id)).toEqual(['mlcin_lt50_hatched','mlcin_lt100_hatched']);
        expectCinBands();
        expect(result.sampler(0,0)).toEqual({mlcin:-75});
    });

    it('uses the same extended CIN patterns in the CAPE/CIN composite', () => {
        instability.mlcape_contour.make_layers({mlcape:{data:new Float32Array(4)},mlcin:{}}, {ni:2,nj:2});
        expectCinBands();
    });
});
