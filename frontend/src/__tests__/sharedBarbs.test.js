import {afterEach, describe, expect, it, vi} from 'vitest';
vi.mock('autumnplot-gl', () => ({Barbs: class {
    constructor(fields, opts) {this.fields = fields; this.opts = opts; this.barb_texture = {};}
}}));
import {createSharedBarbs, installSharedBarbResources, releaseSharedBarbs} from '../../external/autumnplot-gl-extensions/src/SharedBarbs.js';

let restore;
afterEach(() => {restore?.(); restore = null;});
function fixture() {
    const gl = {deleteBuffer: vi.fn(), getAttachedShaders: () => [], deleteShader() {}, deleteProgram: vi.fn()};
    const setups = vi.fn();
    class Billboards {
        constructor(barb, grid, relative = 'grid') {
            this.field = {grid, relative_to: relative, getSamplerIds: () => ['u', 'v'], getExpressions: () => ['u*2', 'v*2']};
            this.thin_fac = 256; this.max_zoom = 7; this.cmap = null;
            this.billboard_image = {image: barb.barb_texture};
            this.wind_textures = {u: new Map([['u', {delete: vi.fn()}]]), v: new Map([['v', {delete: vi.fn()}]])};
        }
        async setup() {
            setups();
            this.gl_elems = {vertices: {buffer: {}, n_verts: 2, n_coords_per_vert: 2, dtype: 0x1406},
                texcoords: {buffer: {}, n_verts: 2, n_coords_per_vert: 2, dtype: 0x1406},
                geom_vertices: {buffer: {}, n_verts: 4, n_coords_per_vert: 1, dtype: 0x1406},
                texture: {texture: {}, spec: {width: 2, height: 2, format: 0x1908, type: 0x1401}, delete: vi.fn()},
                proj_rot_texture: {delete: vi.fn()}, shader_manager: {program_map: new Map()}};
        }
    }
    return {gl, Billboards, setups};
}
const options = {line_width: 1.5, barb_size_multiplier: 0.8};

describe('shared immutable barb resources', () => {
    it('shares one atlas, geometry and rotation setup while keeping wind values separate and releasing only at the last owner', async () => {
        const {gl, Billboards, setups} = fixture(), timing = vi.fn(), grid = {};
        restore = installSharedBarbResources(Billboards, {onTiming: timing});
        const a = createSharedBarbs({}, options), b = createSharedBarbs({}, options);
        expect(a.barb_texture).toBe(b.barb_texture);
        const one = new Billboards(a, grid), two = new Billboards(b, grid);
        await Promise.all([one.setup(gl), two.setup(gl)]);
        a.gl_elems = {barb_billboards: one}; b.gl_elems = {barb_billboards: two};
        expect(setups).toHaveBeenCalledOnce(); expect(one.gl_elems).toBe(two.gl_elems);
        const staticResources = one.gl_elems, ownWind = one.wind_textures.u.get('u'), otherWind = two.wind_textures.u.get('u');
        expect(releaseSharedBarbs(a, gl)).toBe(true);
        expect(ownWind.delete).toHaveBeenCalledOnce(); expect(otherWind.delete).not.toHaveBeenCalled();
        expect(staticResources.texture.delete).not.toHaveBeenCalled(); expect(gl.deleteBuffer).not.toHaveBeenCalled();
        expect(releaseSharedBarbs(b, gl)).toBe(true);
        expect(staticResources.texture.delete).toHaveBeenCalledOnce(); expect(gl.deleteBuffer).toHaveBeenCalledTimes(3);
        expect(releaseSharedBarbs(b, gl)).toBe(false);
        const three = new Billboards(createSharedBarbs({}, options), grid);
        await three.setup(gl); expect(setups).toHaveBeenCalledTimes(2);
        expect(timing).toHaveBeenCalledWith(expect.objectContaining({action: 'acquire', reused: true}));
    });
    it('separates resources for different grids, contexts, styles and wind orientation', async () => {
        const {gl, Billboards, setups} = fixture(), grid = {};
        restore = installSharedBarbResources(Billboards);
        const barb = () => createSharedBarbs({}, options);
        await new Billboards(barb(), grid).setup(gl);
        await new Billboards(barb(), {}).setup(gl);
        await new Billboards(barb(), grid).setup({...gl});
        await new Billboards(barb(), grid, 'earth').setup(gl);
        await new Billboards(createSharedBarbs({}, {...options, line_width: 2}), grid).setup(gl);
        expect(setups).toHaveBeenCalledTimes(5);
    });
    it('preserves the native path when sharing is disabled', async () => {
        const {gl, Billboards, setups} = fixture(), grid = {};
        await new Billboards(createSharedBarbs({}, options), grid).setup(gl);
        await new Billboards(createSharedBarbs({}, options), grid).setup(gl);
        expect(setups).toHaveBeenCalledTimes(2);
    });
});
