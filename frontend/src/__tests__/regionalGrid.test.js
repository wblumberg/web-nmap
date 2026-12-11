import {describe, expect, it, vi} from 'vitest';
vi.mock('autumnplot-gl', () => ({
    LambertGrid: class {
        constructor(...args) {this.args = args;}
        static fromLLCornerLonLat(...args) {return {args};}
    },
}));
import {makeApglGrid} from '../domain/gridFactory.js';

describe('native regional Lambert grids', () => {
    it('preserves exact grid point endpoints, standard parallels and model earth radius', () => {
        const grid = makeApglGrid({grid_type:'lambert',ni:3,nj:3,dx:3,dy:3,
            proj_params:{lon_0:-97.5,lat_0:38.5,lat_1:38.5,lat_2:38.5,a:6371229,b:6371229,
                x_first:-3000,x_last:3000,y_first:-3000,y_last:3000}});
        expect(grid.args).toEqual([3,3,-97.5,38.5,[38.5,38.5],-3000,-3000,3000,3000,6371229,6371229]);
    });
    it('passes paired standard parallels for existing Lambert stores', () => {
        const grid = makeApglGrid({grid_type:'lambert',ni:3,nj:3,dx:3,dy:3,lon_min:-100,lat_min:30,
            proj_params:{lon_0:-97.5,lat_0:38.5,lat_1:30,lat_2:60}});
        expect(grid.args.slice(0,9)).toEqual([3,3,-97.5,38.5,[30,60],-100,30,3000,3000]);
    });
});
