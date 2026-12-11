import {describe, expect, it, vi} from 'vitest';
vi.mock('../config/colormaps.js', () => ({default: new Proxy({}, {get: (target, key) => target[key] ??= {name:key}})}));
vi.mock('autumnplot-gl', () => ({
    ColorMap: class {constructor(levels,colors,options) {this.levels=levels; this.colors=colors; this.options=options; if(colors.length !== levels.length - 1) throw new Error('invalid palette');}},
    Raster: class {}, ContourFill: class {constructor(field, options) {this.cmap = options.cmap; this.field = field;}}, PlotLayer: class {constructor(id, plot) {this.plot = plot;}}, Contour: class {constructor(field, options) {this.field=field;this.options=options;}}, ContourLabels: class {constructor(contour, options) {this.options=options;}},
    ComputedVectorField: class {constructor(u,v,options) {this.u=u;this.v=v;this.options=options;}
        magnitude() {return {sampleField: () => Math.hypot(this.u.sampleField(),this.v.sampleField())};}},
    Barbs: class {constructor(wind,options) {this.wind=wind;this.options=options;}}, makePaintballKey: () => ({}), makeColorBar: vi.fn(() => ({})),
}));
import * as apgl from 'autumnplot-gl';
import COLORMAPS from '../config/colormaps.js';
import products from '../domain/dataProducts/dynamicalRequested.js';
import definitions from '../../../backend/weather_definitions/dynamical_products.generated.json';
import {productAvailableForSource} from '../domain/productAvailability.js';

function field(value=1) {
    return {data:new Float32Array([value,value,value,value]),
        multiply(scale) {return field(value*scale);}, add(offset) {return field(value+offset);},
        renderCPU() {return this;}, sampleField() {return value;}};
}

describe('requested dynamical products', () => {
    it('keeps storm subcategories consistent with the model catalog across all six types', () => {
        const stormProducts = definitions.filter(definition => definition.group === 'storm_attributes');
        expect(new Set(stormProducts.map(definition => definition.subgroup))).toEqual(new Set([
            'reflectivity', 'updraft_helicity', 'updraft_speed', 'downdraft_speed', 'surface_winds', 'hail',
        ]));
        for (const definition of stormProducts) {
            expect(products[definition.key], definition.key).toMatchObject({
                group: definition.group, subgroup: definition.subgroup,
                available_for: definition.available_for, data_keys: definition.fields,
            });
        }
    });

    it('covers the backend inventory with matching fields, source availability and badges', () => {
        expect(Object.keys(products).sort()).toEqual(definitions.map(d => d.key).sort());
        for (const definition of definitions) {
            expect(products[definition.key]).toMatchObject({
                data_keys: definition.fields, available_for: definition.available_for,
                group: definition.group, ensemble_tags: definition.ensemble_tags,
            });
            expect(products[definition.key].subgroup).toBe(definition.subgroup);
        }
    });
    it('constructs every scalar, vector, contour and mean/spread drawing product', () => {
        for (const definition of definitions) {
            const product=products[definition.key];
            const data=Object.fromEntries(product.data_keys.map(key=>[key,field()]));
            const output=product.make_layers(data,{ni:2,nj:2});
            expect(output.layers.length,definition.key).toBeGreaterThan(0);
            expect(output.colorbar).toBeInstanceOf(Array);
        }
    });
    it('uses filled contours for continuous shading and preserves discrete categories', () => {
        for (const definition of definitions) {
            const product = products[definition.key];
            const data = Object.fromEntries(product.data_keys.map(key => [key, field()]));
            const {layers} = product.make_layers(data, {ni: 2, nj: 2});
            if (definition.style === 'wind_vector') {
                expect(layers[0].plot).toBeInstanceOf(apgl.Barbs);
            } else if (['ptype', 'haines'].includes(definition.style)) {
                expect(layers[0].plot).toBeInstanceOf(apgl.Raster);
            } else if (['height', 'pressure'].includes(definition.style)) {
                expect(layers[0].plot).toBeInstanceOf(apgl.Contour);
            } else {
                expect(layers[0].plot, definition.key).toBeInstanceOf(apgl.ContourFill);
            }
        }
    });
    it('hides low spread and precipitation rate bands in standalone and combined products', () => {
        for (const definition of definitions.filter(d => d.style.startsWith('spread_') || ['mean_spread', 'precipitation_rate'].includes(d.style))) {
            const product = products[definition.key];
            const {layers} = product.make_layers(Object.fromEntries(product.data_keys.map(key => [key, field(0)])), {ni: 2, nj: 2});
            expect(layers[0].plot.cmap.colors[0], definition.key).toBe('#00000000');
            expect(layers[0].plot.cmap.options.underflow_color).toBe('#00000000');
        }
    });
    it('preserves catalog categories and statistics on display products', () => {
        for (const definition of definitions) {
            expect(products[definition.key].group).toBe(definition.group);
            expect(products[definition.key].ensemble_tags).toEqual(definition.ensemble_tags);
            expect(definition.style).not.toBe('wind_component');
        }
    });
    it('does not advertise fields absent from a processed model', () => {
        const source={source_id:'DYNAMICAL_IFS_ENS',variable_map:{temperature_2m_mean:'temperature_2m_mean'}};
        expect(productAvailableForSource(products.dynamical_suite_temperature_2m_mean,source)).toBe(true);
        expect(productAvailableForSource(products.dynamical_suite_geopotential_height_500hpa_mean_spread,source)).toBe(false);
        expect(productAvailableForSource({available_for:['OTHER'],data_keys:['x']},{source_id:'OTHER'})).toBe(true);
    });
    it('offers GEFS SRH and tropopause products without inventing IFS equivalents', () => {
        expect(products.dynamical_suite_tropopause_pressure_mean.available_for).toEqual(['DYNAMICAL_GEFS050']);
        expect(products.dynamical_suite_srh_0_3km_prob_gt_100m2s2.available_for).toEqual(['DYNAMICAL_GEFS050']);
    });
    it('keeps height spread in meters while mean contours use decameters', () => {
        const output=products.dynamical_suite_geopotential_height_500hpa_mean_spread.make_layers({
            geopotential_height_500hpa_mean:field(5400),geopotential_height_500hpa_spread:field(25),
        },{ni:2,nj:2});
        expect(output.layers).toHaveLength(3);
        expect(output.sampler(0,0).geopotential_height_500hpa_spread).toBe(25);
    });
    it('uses requested gust thresholds and includes deterministic pressure-level winds', () => {
        for (const n of [30,40,50]) expect(products[`dynamical_suite_wind_gust_prob_gt_${n}kt`]).toBeTruthy();
        for (const level of [925,850,700,500,300,200]) expect(products[`dynamical_suite_wind_${level}hpa`].data_keys).toHaveLength(2);
    });
});


describe('upper-air and WebNMAP styling', () => {
    it('uses the reference height, wind and temperature colors across mean and deterministic isobaric composites', () => {
        for (const definition of definitions.filter(d => d.style === 'upper_air' && [850, 700, 500].includes(d.pressure_level))) {
            const data = Object.fromEntries(definition.fields.map(key => [key, field()]));
            const {layers} = products[definition.key].make_layers(data, {ni: 2, nj: 2});
            const contours = layers.map(layer => layer.plot).filter(plot => plot instanceof apgl.Contour);
            expect(contours[0].options.color, definition.key).toBe('#FFFBB9');
            expect(contours[1].options.interval, definition.key).toBe(2);
            expect(contours[1].options.cmap.colors, definition.key).toEqual(['#7B219F']);
            const labels = layers.map(layer => layer.plot).filter(plot => plot instanceof apgl.ContourLabels);
            expect(labels[0].options.text_color, definition.key).toBe('#FFFBB9');
            expect(labels[1].colorGroups.map(group => group.options.text_color), definition.key)
                .toEqual(['#60A5FA', '#7B219F', '#F87171']);
            expect(layers.at(-1).plot.options.color, definition.key).toBe('#929292');
        }
    });
    it.each([[850,30],[700,30],[500,60]])('renders %i mb heights in meters, Celsius temperature and model-relative barbs', (level,interval) => {
        const definition=definitions.find(d=>d.style==='upper_air' && d.pressure_level===level && d.wind_relative_to==='grid');
        const [height,u,v,temp,rh]=definition.fields;
        const output=products[definition.key].make_layers({[height]:field(5400),[u]:field(3),[v]:field(4),[temp]:field(-10),[rh]:field(75)}, {ni:2,nj:2});
        const contours=output.layers.map(l=>l.plot).filter(p=>p instanceof apgl.Contour);
        expect(contours.map(c=>c.options.interval)).toEqual([interval,2]);
        expect(contours[0].field.sampleField()).toBe(5400);
        expect(contours[0].options.color).toBe('#FFFBB9');
        expect(contours[1].field.sampleField()).toBe(-10);
        expect(contours[1].options.cmap.options).toMatchObject({underflow_color: '#60A5FA', overflow_color: '#F87171'});
        expect(contours[1].options.cmap.colors).toEqual(['#7B219F']);
        expect(output.layers[0].plot.cmap).toBe(level===500?COLORMAPS.webnmap_moisture_mid:COLORMAPS.webnmap_moisture_low);
        const barbs=output.layers.at(-1).plot;
        expect(barbs.options.color).toBe('#929292');
        expect(barbs.wind.options.relative_to).toBe('grid');
        expect(output.sampler(0,0)[u]).toBeCloseTo(3*3600/1852);
    });
    it('shades 300-mb vector magnitude in knots while preserving earth-relative global winds', () => {
        const definition=definitions.find(d=>d.style==='upper_air' && d.pressure_level===300 && d.wind_relative_to==='earth');
        const [height,u,v]=definition.fields;
        const output=products[definition.key].make_layers({[height]:field(9000),[u]:field(3),[v]:field(4)}, {ni:2,nj:2});
        expect(output.layers[0].plot.cmap).toBe(COLORMAPS.webnmap_wind300mb);
        expect(output.sampler(0,0).wind_speed_300hpa).toBeCloseTo(5*3600/1852);
        expect(output.layers.at(-1).plot.wind.options.relative_to).toBe('earth');
    });
    it('keeps wind conversion lazy for every upper-air and standalone wind product', () => {
        function windField(value) {
            return {multiply(scale) {
                const expression = field(value * scale);
                expression.renderCPU = () => {throw new Error('Wind conversion must stay on the GPU');};
                Object.defineProperty(expression, 'data', {get() {throw new Error('Lazy wind fields have no CPU array');}});
                return expression;
            }};
        }
        for (const definition of definitions.filter(d => ['upper_air', 'wind_vector'].includes(d.style))) {
            const data = Object.fromEntries(definition.fields.map(key => [key, field()]));
            const [u, v] = definition.style === 'upper_air' ? definition.fields.slice(1, 3) : definition.fields;
            data[u] = windField(3);
            data[v] = windField(4);
            const output = products[definition.key].make_layers(data, {ni: 1799, nj: 1059});
            const barbs = output.layers.at(-1).plot;
            expect(barbs.wind, definition.key).toBeInstanceOf(apgl.ComputedVectorField);
            expect(barbs.wind.options.relative_to).toBe(definition.style === 'upper_air' ? definition.wind_relative_to : 'earth');
            expect(output.sampler(0, 0)[u]).toBeCloseTo(3 * 3600 / 1852);
            expect(output.sampler(0, 0)[v]).toBeCloseTo(4 * 3600 / 1852);
        }
    });
    it('uses ten evenly spaced probability ticks and the WebNMAP probability table', () => {
        for (const definition of definitions.filter(d=>d.style==='probability')) {
            vi.clearAllMocks();
            const output=products[definition.key].make_layers({[definition.fields[0]]:field(50)}, {ni:2,nj:2});
            expect(output.layers[0].plot.cmap).toBe(COLORMAPS.webnmap_probability);
            expect(apgl.makeColorBar).toHaveBeenLastCalledWith(COLORMAPS.webnmap_probability,expect.objectContaining({ticks:[10,20,30,40,50,60,70,80,90,100]}));
        }
    });
    it('uses signed HREF palettes for separate and combined UH extrema', () => {
        for (const definition of definitions.filter(d=>d.style.startsWith('helicity_'))) {
            const output=products[definition.key].make_layers(Object.fromEntries(definition.fields.map((key,i)=>[key,field(i?-100:100)])), {ni:2,nj:2});
            expect(output.layers.map(l=>l.plot.cmap)).toEqual(definition.style==='helicity_extrema'
                ? [COLORMAPS.href_maxuh,COLORMAPS.href_minuh]
                : [definition.style==='helicity_min'?COLORMAPS.href_minuh:COLORMAPS.href_maxuh]);
        }
    });
    it.each([['cape','webnmap_cape'],['aerosol','webnmap_aot'],['column_mass','webnmap_column_smoke'],['smoke','webnmap_smoke_concentration'],['srh','webnmap_srh']])('uses WebNMAP colors for %s', (style,cmap) => {
        for (const definition of definitions.filter(d=>d.style===style)) {
            const output=products[definition.key].make_layers({[definition.fields[0]]:field(1)}, {ni:2,nj:2});
            expect(output.layers[0].plot.cmap).toBe(COLORMAPS[cmap]);
        }
    });
});
