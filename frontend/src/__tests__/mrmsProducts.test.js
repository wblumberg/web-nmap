import {describe, expect, it, vi} from 'vitest';
vi.mock('../config/colormaps.js', () => ({default: {nws_reflectivity: {}}}));
vi.mock('autumnplot-gl', () => ({
    ColorMap: class {
        constructor(levels, colors, options = {}) {
            if (colors.length !== levels.length - 1) throw new Error('invalid palette');
            Object.assign(this, {levels, colors, options});
        }
    },
    Raster: class {constructor(field, options) {Object.assign(this, {field, options});}},
    PlotLayer: class {constructor(id, plot) {Object.assign(this, {id, plot});}},
    makeColorBar: vi.fn((cmap, options) => ({cmap, ...options})),
    makePaintballKey: vi.fn((colors, labels) => ({colors, labels})),
}));
import products from '../domain/dataProducts/mrms.js';
import catalog from '../config/mrmsProducts.generated.json';

const field = value => ({value, multiply: scale => field(value * scale)});
const key = name => name === 'MergedBaseReflectivityQC' ? 'mrms_base_refl_qc' : `mrms_${name}`;
function render(name, value) {
    return products[key(name)].make_layers({[name]: field(value)});
}

describe('MRMS mosaic products', () => {
    it('renders every supported product with exactly its registered source and field', () => {
        for (const definition of catalog.products) {
            const product = products[key(definition.name)];
            expect(product.available_for).toEqual([`MRMS_CONUS_${definition.name}`]);
            expect(product.data_keys).toEqual([definition.name]);
            expect(product.group).toBe(definition.group);
            const result = render(definition.name, 1);
            expect(result.layers).toHaveLength(1);
            expect(result.layers[0].plot.options.release_cpu_after_upload).toBe(true);
            expect(result.colorbar).toHaveLength(1);
        }
    });
    it('includes all nine requested products across meaningful groups', () => {
        for (const name of ['RotationTrackML60min','RotationTrack60min','EchoTop_30','MESH','POSH',
            'ReflectivityAtLowestAltitude','MultiSensor_QPE_24H_Pass1','MergedBaseReflectivityQC','PrecipFlag']) {
            expect(products[key(name)]).toBeTruthy();
        }
        expect(new Set(Object.values(products).map(p => p.group)).size).toBe(6);
    });
    it('converts hail and QPE millimeters to inches, and echo-top km to kft MSL', () => {
        expect(render('MESH', 25.4).layers[0].plot.field.value).toBeCloseTo(1);
        expect(render('MultiSensor_QPE_24H_Pass1', 25.4).layers[0].plot.field.value).toBeCloseTo(1);
        expect(render('EchoTop_30', 3.048).layers[0].plot.field.value).toBeCloseTo(10);
        expect(render('EchoTop_30', 3.048).colorbar[0].label).toContain('kft MSL');
    });
    it('keeps rotation in encoded thousandths per second and POSH as a percentage', () => {
        expect(render('RotationTrack60min', 15).layers[0].plot.field.value).toBe(15);
        expect(render('RotationTrack60min', 15).colorbar[0].label).toContain('10⁻³ s⁻¹');
        expect(render('POSH', 60).layers[0].plot.field.value).toBe(60);
    });
    it('identifies peak-preserving rotation overviews and leaves other grids native', () => {
        for (const definition of catalog.products) {
            expect(definition.spatial_reduction).toBe(definition.style === 'rotation' ? 2 : 1);
            if (definition.style === 'rotation') {
                expect(products[key(definition.name)].label).toContain('2×2 Maximum');
            }
        }
    });
    it('shows native precipitation categories with categorical legends', () => {
        const result = render('PrecipFlag', 96);
        const map = result.layers[0].plot.options.cmap;
        expect(result.layers[0].plot.field.value).toBe(96);
        expect(map.colors[map.levels.findIndex((v, i) => v <= 96 && map.levels[i+1] > 96)]).toBe('#bd6fe8');
        expect(result.colorbar[0].labels).toContain('Snow');
        expect(result.colorbar[0].labels).toContain('Rain mixed with hail');
        expect(Object.keys(catalog.precip_flags).map(Number)).toEqual([0,1,3,6,7,10,91,96]);
    });
    it('hides low signal bands while preserving missing values and accumulation identities', () => {
        for (const definition of catalog.products.filter(d => !['reflectivity', 'quality', 'precip_flag'].includes(d.style))) {
            const result = render(definition.name, NaN);
            expect(result.layers[0].plot.options.cmap.colors[0]).toBe('#00000000');
            expect(result.layers[0].plot.field.value).toBeNaN();
        }
        expect(products.mrms_MultiSensor_QPE_24H_Pass1.data_keys).not.toEqual(products.mrms_MultiSensor_QPE_24H_Pass2.data_keys);
        expect(products.mrms_RadarOnly_QPE_01H.data_keys).not.toEqual(products.mrms_RadarOnly_QPE_24H.data_keys);
    });
});
