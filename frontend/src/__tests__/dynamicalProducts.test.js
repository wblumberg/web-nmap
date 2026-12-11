import {describe, expect, it, vi} from 'vitest';
vi.mock('../config/colormaps.js', () => ({default: {pw_t2m: {}, webnmap_probability: {}}}));
vi.mock('autumnplot-gl', () => ({
    ColorMap: class {}, ContourFill: class {}, PlotLayer: class {constructor(id, plot) {this.plot = plot;}}, makeColorBar: vi.fn(() => ({})),
}));
import products from '../domain/dataProducts/dynamical.js';
import * as apgl from 'autumnplot-gl';

function render(id, value) {
    const field = {
        value,
        multiply: vi.fn(function (scale) { this.value *= scale; return this; }),
        add: vi.fn(function (offset) { this.value += offset; return this; }),
        sampleField: vi.fn(function () { return this.value; }),
    };
    const product = products[id];
    const output = product.make_layers({[product.data_keys[0]]: field});
    return {field, output, value: output.sampler(0, 0)[product.data_keys[0]]};
}

describe('dynamical forecast products', () => {
    it('offers ensemble and deterministic sources separately', () => {
        expect(products.dynamical_t2m_mean.available_for).toEqual([
            'DYNAMICAL_GEFS025','DYNAMICAL_GEFS050','DYNAMICAL_IFS_ENS','DYNAMICAL_AIFS_ENS',
        ]);
        expect(products.dynamical_t2m_deterministic.available_for).toEqual(['DYNAMICAL_GFS']);
    });
    it('renders all temperature preview products as filled contours', () => {
        for (const key of Object.keys(products)) {
            expect(render(key, 10).output.layers[0].plot).toBeInstanceOf(apgl.ContourFill);
        }
    });
    it('converts Celsius temperatures to Fahrenheit', () => {
        expect(render('dynamical_t2m_mean', 0).value).toBe(32);
    });
    it('converts spread without an absolute-temperature offset', () => {
        const result = render('dynamical_t2m_spread', 10);
        expect(result.value).toBe(18);
        expect(result.field.add).not.toHaveBeenCalled();
    });
    it('uses sparse readable colorbar ticks', () => {
        render('dynamical_t2m_mean', 0);
        expect(apgl.makeColorBar).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({
            ticks: [-40, -20, 0, 20, 40, 60, 80, 100, 120],
        }));
    });
    it('uses probability ticks from 10 through 100 in steps of 10', () => {
        render('dynamical_t2m_hot_probability', 60);
        expect(apgl.makeColorBar).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({
            ticks: [10,20,30,40,50,60,70,80,90,100],
        }));
    });
    it('keeps probabilities as percentages', () => {
        const result = render('dynamical_t2m_hot_probability', 60);
        expect(result.value).toBe(60);
        expect(result.field.multiply).not.toHaveBeenCalled();
    });
});
