import {describe, expect, it, vi} from 'vitest';
vi.mock('autumnplot-gl', () => ({
    colormaps: {},
    ColorMap: class {
        constructor(levels,colors,options={}) {
            if (levels.length !== colors.length+1) throw new Error('Invalid interval colors');
            this.levels=levels;this.colors=colors;this.options=options;
        }
    },
}));
import COLORMAPS from '../config/colormaps.js';

describe('WebNMAP and HREF color table registration', () => {
    it('constructs valid interval maps for every WebNMAP table', () => {
        for (const [name, cmap] of Object.entries(COLORMAPS).filter(([name])=>name.startsWith('webnmap_'))) {
            expect(cmap.colors.length,name).toBe(cmap.levels.length-1);
            expect(cmap.levels.every((v,i)=>i===0 || v>cmap.levels[i-1]),name).toBe(true);
        }
    });
    it('starts probability at 10%, ends at 100%, and hides values below 10%', () => {
        expect(COLORMAPS.webnmap_probability.levels).toEqual([10,20,30,40,50,60,70,80,90,100]);
        expect(COLORMAPS.webnmap_probability.options.underflow_color).toBe('#00000000');
    });
    it('keeps negative UH thresholds increasing and hides nonnegative minimum UH', () => {
        expect(COLORMAPS.href_minuh.levels).toEqual([-250,-200,-150,-125,-100,-75,-50,-37.5,-25,-12.5]);
        expect(COLORMAPS.href_minuh.colors[0]).toBe('#7091e5');
        expect(COLORMAPS.href_minuh.options.underflow_color).toBe('#8ab1f9');
        expect(COLORMAPS.href_minuh.options.overflow_color).toBe('#00000000');
        expect(COLORMAPS.href_maxuh.options.underflow_color).toBe('#00000000');
    });
    it('shades only moist air at 70% and above', () => {
        for (const name of ['webnmap_moisture_mid','webnmap_moisture_low']) {
            expect(COLORMAPS[name].levels).toEqual([70,80,90,100]);
            expect(COLORMAPS[name].options.underflow_color).toBe('#00000000');
        }
    });
});
