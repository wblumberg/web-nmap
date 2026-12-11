import {describe, expect, it, vi} from 'vitest';

vi.mock('../config/colormaps.js', () => ({default: {webnmap_wind300mb: 'wind', webnmap_moisture_mid: 'rh'}}));
vi.mock('autumnplot-gl', () => {
    class Plot {constructor(field, opts) {this.field = field; this.opts = opts;}}
    return {
        ColorMap: class {constructor(levels, colors, options) {Object.assign(this, {levels, colors, options});}},
        Contour: Plot, ContourLabels: Plot, Barbs: Plot, ContourFill: Plot,
        PlotLayer: class {constructor(id, field) {this.id = id; this.field = field;}},
        ComputedVectorField: class {
            constructor(u, v, opts) {Object.assign(this, {u, v, opts});}
            magnitude() {return {sampleField: () => Math.hypot(this.u.value, this.v.value)};}
        },
        makeColorBar: (cmap, opts) => ({cmap, opts}),
    };
});
import products from '../domain/dataProducts/spcRefs.js';
import rrfsProducts from '../domain/dataProducts/dynamicalUpperAir.js';
import {configureRrfsContourExperiment} from '../domain/dataProducts/rrfsContourExperiment.js';
import {forecastPreparationOptions} from '../services/framePreparation.js';

function field(value) {
    return {value, sampleField: () => value, renderCPU: vi.fn(function () {return this;}),
        multiply: vi.fn(scale => field(value * scale))};
}

it('shares RRFS contour intervals/labels and barb settings while honoring native SPC knot winds', () => {
    const product = products.spc_refs_upper_air_500hpa_grid;
    const data = {geopotential_height_500hpa: field(5400), temperature_500hpa: field(-20),
        wind_u_500hpa: field(30), wind_v_500hpa: field(40), relative_humidity_500hpa: field(80)};
    const spc = product.make_layers(data, {ni: 1799});
    const rrfs = rrfsProducts.dynamical_suite_upper_air_500hpa_grid.make_layers(data, {ni: 1799});
    expect(product.available_for).toEqual(['SPC_REFS']);
    expect(product.data_keys).toHaveLength(4);
    expect(product.data_keys).not.toContain('relative_humidity_500hpa');
    expect(spc.layers).toHaveLength(6);
    for (let i = 1; i < spc.layers.length; i++) {
        const {label_formatter: spcFormatter, ...spcOptions} = spc.layers[i].field.opts;
        const {label_formatter: rrfsFormatter, ...rrfsOptions} = rrfs.layers[i].field.opts;
        expect(spcOptions).toEqual(rrfsOptions);
        if (spcFormatter) expect(spcFormatter(-20)).toEqual(rrfsFormatter(-20));
    }
    expect(spc.layers[1].field.opts.interval).toBe(60);
    expect(spc.layers[3].field.opts.interval).toBe(2);
    expect(spc.layers[5].field.field.opts.relative_to).toBe('grid');
    expect(spc.layers[5].field.field.u).toBe(data.wind_u_500hpa);
    expect(spc.sampler(0, 0)).toMatchObject({wind_u_500hpa: 30, wind_v_500hpa: 40, wind_speed_500hpa: 50});
    expect(rrfs.sampler(0, 0).wind_u_500hpa).toBeCloseTo(30 * 3600 / 1852);
    expect(rrfs.sampler(0, 0).relative_humidity_500hpa).toBe(80);
    expect(spc.colorbar[0].opts.label).toBe('500-mb Wind Speed (kt)');
});

it('uses bounded lookahead independently of RRFS settings, with no RRFS smoothing', () => {
    const product = products.spc_refs_upper_air_500hpa_grid;
    expect(configureRrfsContourExperiment(product, 'SPC_REFS', 'spc_refs_upper_air_500hpa_grid',
        {getItem: () => '12'})).toBe(product);
    const getItem = vi.fn(() => null);
    expect(forecastPreparationOptions('SPC_REFS', {getItem})).toEqual({preparationConcurrency: 2, maxBufferedItems: 3});
    expect(getItem).toHaveBeenCalledWith('webnmap.spcRefsPrepareAhead');
});

it('builds independent contour groups and shares wind dependencies with SPC shading', () => {
    const grid = {ni: 1799};
    const spc = products.spc_refs_upper_air_500hpa_grid.make_components(grid);
    const rrfs = rrfsProducts.dynamical_suite_upper_air_500hpa_grid.make_components(grid);
    expect(spc.components.find(c => c.id === 'shading').dataKeys).toEqual(['wind_u_500hpa', 'wind_v_500hpa']);
    expect(rrfs.components.find(c => c.id === 'shading').dataKeys).toEqual(['relative_humidity_500hpa']);
    const height = field(5400);
    const layers = rrfs.components.find(c => c.id === 'height').make_layers({geopotential_height_500hpa: height});
    expect(layers.map(layer => layer.id)).toEqual(rrfs.layerIds.slice(1, 3));
    expect(layers[1].field.field).toBe(layers[0].field);
    expect(height.renderCPU).toHaveBeenCalledTimes(1);
    const temperature = rrfs.components.find(c => c.id === 'temperature').make_layers({temperature_500hpa: field(-20)});
    expect(temperature[1].field.field).toBe(temperature[0].field);
    expect(temperature[0].field.opts.interval).toBe(2);
});
