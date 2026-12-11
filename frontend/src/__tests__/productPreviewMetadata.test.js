import {describe, expect, it} from 'vitest';
import {extractProductPreview, previewPalette, previewGradient} from '../domain/productPreviewMetadata.js';
import manifest from '../config/productPreviews.generated.json';
import wind from '../config/spc_refs_wind_speed.json';
import updraft from '../config/spc_refs_updraft_speed.json';

const cmap = {levels:[-250,-100,-12.5], colors:['#123456','#abcdef'], getColors(){return this.colors;}};
const plot = (kind, opts) => ({field:{previewKind:kind,opts}});
describe('automatic palette metadata', () => {
    it('retains signed boundaries, transparency, and nonuniform intervals', () => {
        const palette = previewPalette({...cmap,getOpacities:()=>[0,.5]});
        expect(palette.levels).toEqual([-250,-100,-12.5]);
        const gradient = previewGradient(palette);
        expect(gradient).toContain('transparent 0%');
        expect(gradient).toContain('#abcdef80');
        expect(gradient).toContain('100%');
    });
    it('omits fully transparent fields and rejects unusable colors', () => {
        expect(previewPalette({colors:['#00000000'],levels:[0,1]})).toBeNull();
        expect(previewPalette({colors:['url(https://example.test)']})).toBeNull();
        expect(previewPalette({colors:['#ffffff'],getOpacities:()=>[0]})).toBeNull();
    });
    it('collects multiple scales and a contour sample without evaluating fields', () => {
        const field = {get data(){throw Error('Must not read fields');}};
        const result = {layers:[plot('fill',{cmap}),plot('fill',{cmap:{colors:['#00ff00'],levels:[0,100]}}),
            plot('line',{color:'#c4fff1',line_style:'--'}),plot('labels',{text_color:'#ffffff'})],
            colorbar:[{previewLegend:{cmap,label:'Minimum UH (m²/s²)',ticks:[-250,-100,-12.5]}}],sampler:()=>field.data};
        const bands = extractProductPreview(result);
        expect(bands.map(band=>band.kind)).toEqual(['fill','fill','line']);
        expect(bands[0].label).toBe('Minimum UH (m²/s²)');
        expect(bands[2]).toMatchObject({colors:['#c4fff1'],dash:'--'});
    });
    it('keeps categorical member names while deduplicating matching keys', () => {
        const colors=['#ff0000','#0000ff'];
        const bands=extractProductPreview({layers:[plot('categorical',{colors})],
            colorbar:[{previewLegend:{colors,names:['HRRR','RRFS']}}]});
        expect(bands).toHaveLength(1);
        expect(bands[0].names).toEqual(['HRRR','RRFS']);
    });
    it('extracts station symbol colors and their scalar scales', () => {
        const bands=extractProductPreview({layers:[plot('symbols',{config:{temperature:{color:'#ff0000'},
            dewpoint:{color:'#00ff00'},aqi:{cmap}}})]});
        expect(bands.map(band=>band.kind)).toEqual(['symbols','categorical']);
        expect(bands[1].colors).toEqual(['#ff0000','#00ff00']);
    });
    it('preserves the existing wind and updraft palettes independently', () => {
        const resolve = id => manifest.products[id].map(band=>({...manifest.palettes[band.palette],...band}));
        expect(resolve('spc_refs_4h_wind_max_nmep_30')[0].colors).toEqual(wind.colors);
        expect(resolve('spc_refs_4h_updraft_max_nmep_20')[0].colors).toEqual(updraft.colors);
        expect(resolve('spc_refs_uh_4h_min_max')).toHaveLength(2);
        expect(resolve('sfcoa_hrrr_pres_msl')[0].kind).toBe('line');
        expect(resolve('spc_refs_cref_paintball')[0].names).toHaveLength(10);
    });
});

it('bounds satellite thumbnail gradients while retaining both palette endpoints', () => {
    const colors = Array.from({length:2047}, (_, i) => `#${i.toString(16).padStart(6,'0')}`);
    const gradient = previewGradient({colors});
    expect(gradient.match(/#[a-f0-9]{6}/g)).toHaveLength(128);
    expect(gradient).toContain(`${colors[0]} 0%`);
    expect(gradient).toContain(`${colors.at(-1)} 100%`);
});
