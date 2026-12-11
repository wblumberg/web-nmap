import {describe, expect, it, vi} from 'vitest';

vi.mock('../config/colormaps.js', () => ({default: new Proxy({}, {
    get: (target, key) => target[key] ??= {name: key},
})}));
vi.mock('autumnplot-gl', () => ({
    ColorMap: class {constructor(levels, colors) {
        if (levels.length !== colors.length + 1) throw Error('Invalid color map');
    }},
    Raster: class {constructor(field, options) {this.field = field; this.options = options;}},
    ContourFill: class {constructor(field, options) {this.field = field; this.options = options;}},
    Paintball: class {constructor(field, options) {this.field = field; this.options = options;}},
    Contour: class {constructor(field, options) {this.field = field; this.options = options;}},
    ContourLabels: class {constructor(contour, options) {this.contour = contour; this.options = options;}},
    PlotLayer: class {constructor(id, plot) {this.id = id; this.plot = plot;}},
    makeColorBar: () => ({}), makePaintballKey: (colors, names) => ({colors, names}),
}));

import * as apgl from 'autumnplot-gl';
import COLORMAPS from '../config/colormaps.js';
import products, {refsField} from '../domain/dataProducts/spcRefs.js';
import {productAvailableForSource} from '../domain/productAvailability.js';
import {groupOrderedProducts} from '../domain/productOrdering.js';
import {groupProductSubcategories} from '../domain/productCategories.js';

function field(value = 0.25) {
    return {
        data: new Uint8Array([0, 1, 2, 3]),
        multiply(scale) {return field(value * scale);},
        sampleField() {return value;},
    };
}

describe('SPC REFS products', () => {
    it('places every storm product in its type and preserves related product ordering', () => {
        const entries = Object.entries(products).filter(([, product]) => product.group === 'storm_attributes');
        expect(entries.every(([, product]) => product.subgroup)).toBe(true);
        const ordered = groupOrderedProducts(entries, {})[0][1];
        const grouped = groupProductSubcategories('storm_attributes', ordered);
        expect(grouped.map(([key]) => key)).toEqual(['reflectivity', 'updraft_helicity', 'updraft_speed', 'surface_winds', 'probabilistic_guidance']);
        for (const [subgroup, entries] of grouped) {
            expect(entries).toEqual(ordered.filter(([, product]) => product.subgroup === subgroup));
        }
    });

    it('orders related UH products by window, display type, and threshold independently of registry order', () => {
        const ids = ['spc_refs_uh_24h_pb_9985', 'spc_refs_uh_4h_pb_9995', 'spc_refs_uh_4h_nmep_9995',
            'spc_refs_4h_uh_max_nmep_9985', 'spc_refs_uh_4h_max', 'spc_refs_uh_4h_pb_9985',
            'spc_refs_uh_4h_nmep_9985', 'spc_refs_uh_1h_max', 'spc_refs_uh_24h_max'];
        const entries = ids.map(id => [id, products[id]]);
        const ordered = groupOrderedProducts(entries, {storm_attributes: 'Storm Attributes'})[0][1].map(([id]) => id);
        expect(ordered).toEqual(['spc_refs_uh_1h_max', 'spc_refs_uh_4h_max', 'spc_refs_4h_uh_max_nmep_9985',
            'spc_refs_uh_4h_nmep_9985', 'spc_refs_uh_4h_nmep_9995', 'spc_refs_uh_4h_pb_9985',
            'spc_refs_uh_4h_pb_9995', 'spc_refs_uh_24h_max', 'spc_refs_uh_24h_pb_9985']);
        expect(groupOrderedProducts(entries.reverse(), {})[0][1].map(([id]) => id)).toEqual(ordered);
    });

    it('groups fire products together and sorts decimal probability thresholds numerically', () => {
        for (const [id, product] of Object.entries(products)) {
            if (/^spc_refs_(fire|fosberg)_/.test(id)) expect(product.group).toBe('fire_weather');
        }
        const ids = ['spc_refs_qpf_6h_prob_3', 'spc_refs_qpf_6h_prob_001', 'spc_refs_qpf_6h_prob_1', 'spc_refs_qpf_6h_prob_2'];
        const ordered = groupOrderedProducts(ids.map(id => [id, products[id]]), {})[0][1].map(([id]) => id);
        expect(ordered).toEqual(['spc_refs_qpf_6h_prob_001', 'spc_refs_qpf_6h_prob_1', 'spc_refs_qpf_6h_prob_2', 'spc_refs_qpf_6h_prob_3']);
    });

    it('maps special field names to safe, distinct API keys', () => {
        expect(refsField('qpf_03h_acc_nmep_r013_t>001')).toBe('refs_qpf_5f_03h_5f_acc_5f_nmep_5f_r013_5f_t_3e_001');
        expect(refsField('x>1')).not.toBe(refsField('x_3e_1'));
    });

    it('constructs each native display and exposes its fields individually', () => {
        for (const [id, product] of Object.entries(products)) {
            if (id === 'spc_refs_upper_air_500hpa_grid') continue;
            expect(product.data_keys, id).not.toHaveLength(0);
            expect(product.data_keys.every(key => /^refs_[a-z0-9_]+$/i.test(key)), id).toBe(true);
            const data = Object.fromEntries(product.data_keys.map(key => [key, field()]));
            const result = product.make_layers(data, {ni: 2, nj: 2});
            expect(result.layers.length, id).toBeGreaterThan(0);
            expect(Array.isArray(result.colorbar), id).toBe(true);
        }
    });

    it('converts fractional probabilities to percent, and keeps paintball member order', () => {
        const probability = products.spc_refs_fosberg_prob_50;
        const output = probability.make_layers({[probability.data_keys[0]]: field(0.25)});
        expect(output.sampler(0, 0)[probability.label]).toBe(25);
        const paintball = products.spc_refs_cref_paintball;
        const plotted = paintball.make_layers({[paintball.data_keys[0]]: field()});
        expect(plotted.layers[0].plot).toBeInstanceOf(apgl.Paintball);
        expect(plotted.colorbar[0].names).toEqual([
            'HRRR', 'RRFS', 'REFS M01', 'REFS M02', 'REFS M03',
            'REFS M05', 'HRRR -6h', 'RRFS -6h', 'HRRR -12h', 'RRFS -12h',
        ]);
    });

    it('uses native probability fractions for neighborhood contours and percent labels', () => {
        const product = products.spc_refs_4h_wind_max_nmep_30;
        const data = Object.fromEntries(product.data_keys.map(key => [key, field(0.3)]));
        const result = product.make_layers(data);
        expect(result.layers[1].plot.options.levels).toEqual([0.1, 0.3, 0.5, 0.7, 0.9]);
        const {levels, line_width} = result.layers[1].plot.options;
        expect(levels.map(level => line_width(level))).toEqual([2, 3, 4, 5, 6]);
        expect(result.layers[2].plot.options.label_formatter(0.3)).toBe('30');
        expect(result.sampler(0, 0)['Neighborhood probability (%)']).toBe(30);
    });

    it('does not advertise a product before its native fields are published', () => {
        const product = products.spc_refs_snow_12h_mean;
        expect(productAvailableForSource(product, {source_id: 'SPC_REFS', variable_map: {}})).toBe(false);
        expect(productAvailableForSource(product, {
            source_id: 'SPC_REFS', variable_map: {[product.data_keys[0]]: product.data_keys[0]},
        })).toBe(true);
    });

    it.each([
        [4, '04h_min_overlap', 35], [4, '04h_min_overlap', 70],
        [24, '24h_min_overlap12h', 35], [24, '24h_min_overlap12h', 70],
    ])('renders %i-h minimum UH tracks (%s) with the native probability below −%i', (hours, period, threshold) => {
        const product = products[`spc_refs_${hours}h_uh_min_nmep_${threshold}`];
        const minKey = refsField(`uh25min_${period}_min`);
        const probKey = refsField(`uh25min_${period}_nmep_r013_t<-${threshold}`);
        expect(product.data_keys).toEqual([minKey, probKey]);
        expect(product.ensemble_tags).toEqual(['MI', 'NP']);
        const minimum = field(-150), probability = field(0.7);
        const result = product.make_layers({[minKey]: minimum, [probKey]: probability});
        expect(result.layers[0].plot.field).toBe(minimum);
        expect(result.layers[0].plot.options.cmap).toBe(COLORMAPS.href_minuh);
        expect(result.layers[1].plot.field).toBe(probability);
        expect(result.layers[2].plot.contour).toBe(result.layers[1].plot);
        expect(result.layers[2].plot.options.label_formatter(0.7)).toBe('70');
        expect(result.sampler(0, 0)).toEqual({[product.label]: -150, 'Neighborhood probability (%)': 70});
        expect(productAvailableForSource(product, {source_id: 'SPC_REFS', variable_map: {[minKey]: minKey}})).toBe(false);
        expect(productAvailableForSource(product, {source_id: 'SPC_REFS', variable_map: {[minKey]: minKey, [probKey]: probKey}})).toBe(true);
    });

    it.each([[4, '04h', 'overlap'], [24, '24h', 'overlap12h']])(
        'renders %i-h positive and negative UH tracks with separate scales', (hours, period, overlap) => {
            const product = products[`spc_refs_uh_${hours}h_min_max`];
            const maxKey = refsField(`uh25_${period}_max_${overlap}_max`);
            const minKey = refsField(`uh25min_${period}_min_${overlap}_min`);
            expect(product.data_keys).toEqual([maxKey, minKey]);
            expect(product.ensemble_tags).toEqual(['MI', 'MX']);
            const maximum = field(300), minimum = field(-150);
            const result = product.make_layers({[maxKey]: maximum, [minKey]: minimum});
            expect(result.layers.map(layer => layer.plot.field)).toEqual([minimum, maximum]);
            expect(result.layers.map(layer => layer.plot.options.cmap)).toEqual([COLORMAPS.href_minuh, COLORMAPS.href_maxuh]);
            expect(result.colorbar).toHaveLength(2);
            expect(result.sampler(0, 0)).toEqual({
                'Maximum 2–5 km UH (m²/s²)': 300, 'Minimum 2–5 km UH (m²/s²)': -150,
            });
            expect(productAvailableForSource(product, {source_id: 'SPC_REFS', variable_map: {[maxKey]: maxKey}})).toBe(false);
        });
});
