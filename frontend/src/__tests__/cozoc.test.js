import {describe, expect, it, vi} from 'vitest';
vi.mock('autumnplot-gl', () => ({
    ColorMap: class {constructor(levels, colors, options) {
        if (colors.length !== levels.length-1) throw new Error('Invalid palette');
        Object.assign(this, {levels, colors, options});
    }},
    ContourFill: class {constructor(field, options) {Object.assign(this, {field, options});}},
    PlotLayer: class {constructor(id, plot) {Object.assign(this, {id, plot});}},
    makeColorBar: (cmap, options) => ({cmap, options}),
}));
import catalog from '../../../backend/weather_definitions/cozoc.json';
import products from '../domain/dataProducts/cozoc.js';
import {productAvailableForSource} from '../domain/productAvailability.js';

describe('COZOC merged SPC display fields', () => {
    it('registers pressure and layer products using the flattened field contract', () => {
        expect(Object.keys(products)).toHaveLength(
            Object.keys(catalog.omega_fields).length*(catalog.display_pressure_levels_hpa.length+catalog.display_layers_hpa.length)
            +Object.keys(catalog.qvector_fields).length*catalog.display_pressure_levels_hpa.length);
        expect(products.cozoc_omega_total_500mb.data_keys).toEqual(['cozoc_omega_total_500mb']);
        expect(products.cozoc_omega_total_850_700mb_mean.label).toContain('850–700');
        for (const [key, product] of Object.entries(products)) {
            expect(product.data_keys).toEqual([key]);
            expect(product.available_for).toEqual(['SPC_SFCOA_HRRR']);
            expect(product.title).toContain('{valid_HH}');
        }
    });
    it('preserves the signed physical values and uses one fetched 2D field', () => {
        for (const key of ['cozoc_omega_total_500mb', 'cozoc_omega_total_850_700mb_mean', 'cozoc_q_n_850mb']) {
            const values = new Float32Array([-.1, 0, .1, NaN]);
            const field = {data: values, sampleField: () => -.1};
            const output = products[key].make_layers({[key]: field});
            expect(output.layers).toHaveLength(1);
            expect(output.layers[0].plot.field).toBe(field);
            expect(output.sampler(0, 0)[key]).toBe(-.1);
            expect([...values]).toEqual([expect.closeTo(-.1), 0, expect.closeTo(.1), NaN]);
            expect(output.colorbar[0].options.label).toContain(key.includes('omega') ? 'Pa s⁻¹' : 'm² kg⁻¹ s⁻¹');
        }
    });
    it('hides unavailable COZOC fields while retaining native SPC products', () => {
        const product = products.cozoc_omega_total_500mb;
        const source = {source_id:'SPC_SFCOA_HRRR', variable_map:{ml_cape:'ml_cape'}};
        expect(productAvailableForSource(product, source)).toBe(false);
        source.variable_map.cozoc_omega_total_500mb = 'cozoc_omega_total_500mb';
        expect(productAvailableForSource(product, source)).toBe(true);
        expect(productAvailableForSource({available_for:['SPC_SFCOA_HRRR'], data_keys:['ml_cape']}, source)).toBe(true);
    });
});
