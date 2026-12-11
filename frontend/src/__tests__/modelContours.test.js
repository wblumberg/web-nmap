import {expect, it, vi} from 'vitest';
vi.mock('autumnplot-gl', () => ({PlotLayer: class {constructor(id, field) {Object.assign(this, {id,field});}}, makePaintballKey: vi.fn(() => ({}))}));
vi.mock('autumnplot-gl-extensions', () => ({GeometryComponent: class {constructor(features, opts) {Object.assign(this,{features,opts});}},
    createSpaghettiPlot: (lines,style) => lines.map(line => ({geometry:{type:ArrayBuffer.isView(line) ? 'PackedLineString' : 'LineString',coordinates:line},style}))}));
vi.mock('autumnplot-gl-extensions/src/PathContourLabels.js', () => ({PathContourLabels: class {constructor(features) {this.features = features;}}}));
import products, {spaghettiFeatures, packContourGeometry} from '../domain/dataProducts/modelContours.js';
import {productAvailableForSource} from '../domain/productAvailability.js';

const collection = {features: [5880,5760,5520].flatMap(level => ['member','mean'].map(statistic => ({
    geometry: {type:'MultiLineString', coordinates:[[[-100,35],[-99,36],[-98,37]]]},
    properties: {level, statistic, member_id: statistic === 'mean' ? 'mean' : '01'},
})))};
it('colors every requested contour, emphasizes the mean and labels only its paths', () => {
    const features = spaghettiFeatures(collection);
    expect(features).toHaveLength(6);
    const lines = features.filter(f => f.geometry.type === 'LineString');
    expect(lines.map(f => f.style.line_color)).toEqual(['#ff0000','#00ff00','#0000ff','#ff0000','#00ff00','#0000ff']);
    expect(lines[3].style.line_width).toBeGreaterThan(lines[0].style.line_width);
    expect(features.every(f => f.text === undefined)).toBe(true);
    const result = products.model_500hpa_spaghetti_test.make_layers({height_500hpa: collection});
    expect(result.layers).toHaveLength(2);
    expect(result.layers[1].field.features.map(f => f.properties.statistic)).toEqual(['mean','mean','mean']);
});
it('packs the entire loop losslessly and uses byte budgets rather than an eight-frame cutoff', () => {
    const data = {height_500hpa: collection}, packed = packContourGeometry(data);
    expect(packContourGeometry(packed)).toBe(packed);
    expect(packed.height_500hpa.features[0].geometry.coordinates).toBeInstanceOf(Float64Array);
    expect([...packed.height_500hpa.features[0].geometry.coordinates]).toEqual([-100,35,-99,36,-98,37]);
    expect(collection.features[0].geometry.type).toBe('MultiLineString');
    const product = products.model_500hpa_spaghetti_test;
    expect(product.frame_cache.maxFrames).toBe(Infinity);
    expect(product.frame_cache.retainLocalFrames).toBe(true);
    expect(product.frame_cache.maxLocalBytes).toBeLessThanOrEqual(64*1024*1024);
    const built = product.make_layers(packed);
    expect(built.layers[0].field.features).toHaveLength(6);
    expect(built.layers[0].field.opts.share_resources).toBe(true);
    expect(built.layers[1].field.features.every(feature => feature.properties.statistic === 'mean')).toBe(true);
});
it('stays within the model source and requires the advertised contour capability', () => {
    const product = products.model_500hpa_spaghetti_test;
    expect(productAvailableForSource(product, {source_id:'DYNAMICAL_GEFS050', contour_products:{height_500hpa:{}}})).toBe(true);
    expect(productAvailableForSource(product, {source_id:'DYNAMICAL_GEFS050', variable_map:{}})).toBe(false);
    expect(productAvailableForSource(product, {source_id:'DYNAMICAL_HRRR', contour_products:{height_500hpa:{}}})).toBe(false);
    expect(spaghettiFeatures({features:[]})).toEqual([]);
});
