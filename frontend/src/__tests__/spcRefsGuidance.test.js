import {afterEach, describe, expect, it, vi} from 'vitest';

vi.hoisted(() => vi.stubGlobal('Worker', class {addEventListener() {} postMessage() {} start() {} terminate() {}}));

vi.mock('../config/colormaps.js', () => ({default: new Proxy({}, {get: (_, key) => key})}));
vi.mock('autumnplot-gl', async importOriginal => {
    const {ColorMap} = await importOriginal();
    class Plot {constructor(field, options) {Object.assign(this, {field, options});}}
    return {ColorMap, ContourFill: Plot, Contour: Plot, ContourLabels: Plot,
        PlotLayer: class {constructor(id, plot) {Object.assign(this, {id, plot});}},
        makeColorBar: (cmap, options) => ({cmap, options})};
});

import products, {refsField} from '../domain/dataProducts/spcRefs.js';
import {fetchGridInfoCached} from '../services/api/catalogClient.js';
import {productAvailableForSource} from '../domain/productAvailability.js';

afterEach(() => vi.unstubAllGlobals());

describe('SPC postprocessed probability guidance', () => {
    const cases = [
        ['grefs_4hr', 'grefs-4hr', 4, 'hail'], ['grefs_4hr', 'grefs-4hr', 4, 'tor'],
        ['grefs_4hr', 'grefs-4hr', 4, 'wind'], ['grefs_24hr', 'grefs-24hr', 24, 'hail'],
        ['grefs_24hr', 'grefs-24hr', 24, 'tor'], ['grefs_24hr', 'grefs-24hr', 24, 'wind'],
        ['refsct_1hr', 'refsct-1hr', 1, 'thunder'], ['refsct_4hr', 'refsct-4hr', 4, 'thunder'],
    ];
    it.each(cases)('keeps %s %s %s %s in native percent on its own grid', (id, family, hours, hazard) => {
        const product = products[`spc_refs_${id}_${hazard}_probability`];
        const key = refsField(`${family}_${hazard}_prob`);
        const field = {multiply: vi.fn(), sampleField: () => 13.125};
        expect(product.available_for).toEqual(['SPC_REFS']);
        expect(product.data_keys).toEqual([key]);
        expect(product.grid_variable).toBe(key);
        expect(product.forecast_window_hours).toBe(hours);
        expect(product.subgroup).toBe('probabilistic_guidance');
        const result = product.make_layers({[key]: field});
        expect(result.layers[0].plot.field).toBe(field);
        expect(result.sampler(0, 0)[product.label]).toBe(13.125);
        expect(field.multiply).not.toHaveBeenCalled();
        expect(result.colorbar[0].options.label).toContain('(%)');
        const cmap = result.layers[0].plot.options.cmap;
        expect(result.colorbar[0].cmap).toBe(cmap);
        if (family.startsWith('grefs')) {
            const ticks = hazard === 'tor' ? [2, 5, 10, 15, 30, 45, 60] : [5, 15, 30, 45, 60];
            const colors = hazard === 'tor'
                ? ['#1A731D', '#7F3F27', '#FFFF00', '#FF0000', '#FF00FF', '#912CEE', '#104E8B']
                : ['#7F3F27', '#FFFF00', '#FF0000', '#FF00FF', '#912CEE'];
            expect(result.colorbar[0].options.ticks).toEqual(ticks);
            expect(cmap.levels).toEqual([...ticks, 100]);
            expect(cmap.getColors()).toEqual(colors);
            expect(cmap.getColor(ticks[0] - 0.01)).toBe('#00000000');
            ticks.forEach((threshold, index) => {
                expect(cmap.getColor(threshold)).toBe(`${colors[index]}FF`);
                const next = ticks[index + 1] ?? 100;
                expect(cmap.getColor(next - 0.01)).toBe(`${colors[index]}FF`);
            });
            expect(cmap.getColor(100)).toBe(`${colors.at(-1)}FF`);
            expect(cmap.getColor(100.01)).toBe(`${colors.at(-1)}FF`);
        } else {
            expect(cmap).toBe('webnmap_probability');
            expect(result.colorbar[0].options.ticks).toEqual([1, 2, 5, 10, 15, 30, 45, 60, 75, 90, 100]);
        }
        expect(productAvailableForSource(product, {source_id: 'SPC_REFS', variable_map: {[key]: key}})).toBe(true);
        expect(productAvailableForSource(product, {source_id: 'SPC_REFS', variable_map: {}})).toBe(false);
    });

    it('keeps coarse probability and native ensemble geometry in separate cache entries', async () => {
        vi.stubGlobal('window', {location: {origin: 'https://spc-guidance-grid.test'}});
        const key = refsField('grefs-4hr_hail_prob');
        const fetch = vi.fn(async url => new Response(JSON.stringify({grid: {
            ni: new URL(url).searchParams.get('variable') === key ? 185 : 1799,
        }})));
        vi.stubGlobal('fetch', fetch);
        const source = 'SPC_GRID_CACHE_TEST';
        expect((await fetchGridInfoCached(source, {variable: key})).ni).toBe(185);
        expect((await fetchGridInfoCached(source)).ni).toBe(1799);
        expect((await fetchGridInfoCached(source, {variable: key})).ni).toBe(185);
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(new URL(fetch.mock.calls[0][0]).searchParams.get('variable')).toBe(key);
    });
});
