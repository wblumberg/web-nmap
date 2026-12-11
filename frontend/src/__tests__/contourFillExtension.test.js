import {beforeEach, describe, expect, it, vi} from 'vitest';
import fs from 'node:fs';

const state = vi.hoisted(() => ({program: null, fragment: null, deleted: null}));
vi.mock('autumnplot-gl/lib/ShaderManager.js', () => ({
    ShaderProgramManager: class {
        constructor(vertex, fragment, defines) {
            this.vertex_shader_src = vertex;
            this.fragment_shader_src = fragment;
            this.shader_defines = defines;
            this.program_map = new Map();
        }
        getShaderProgram() {return state.program;}
        getShaderUniforms() {return {u_projection_matrix: [1]};}
    },
}));
vi.mock('autumnplot-gl', () => ({
    Color: {fromHex(hex) {
        if (!/^#[\da-f]{6}([\da-f]{2})?$/i.test(hex)) throw new Error('Invalid color');
        const rgb = [1,3,5].map(i => parseInt(hex.slice(i,i+2),16)/255);
        return {toRGBATuple: () => [...rgb, hex.length === 9 ? parseInt(hex.slice(7,9),16)/255 : 1]};
    }},
    ContourFill: class {
        constructor(field, options) {
            this.field = field;
            this.opts = {opacity: 1, cmap_mask: null, ...options};
            this.gl_elems = null;
            this.fill_texture = null;
            this.mask_texture = null;
            this.cmap_gpu = [{bindShaderVariables: vi.fn(), gl_elems: null}];
            this.upstreamRender = vi.fn();
        }
        async onAdd(map, gl) {
            this.gl_elems = {map, gl, vertices: {}, texcoords: {}, shader_manager: {
                vertex_shader_src: 'vertex', fragment_shader_src: state.fragment,
                shader_defines: this.opts.cmap_mask ? ['MASK'] : [],
                program_map: new Map(),
            }};
            this.fill_texture = new Map([['_0', {delete: state.deleted}]]);
        }
        async updateField(field, mask) {this.field=field; this.updatedMask=mask;}
        render(...args) {this.upstreamRender(...args);}
    },
}));

import {ContourFill, applyPatternShader} from '../../external/autumnplot-gl-extensions/src/ContourFill.js';

// Exercise insertion against the actual pinned upstream shader, not a simplified copy.
const upstream = fs.readFileSync(new URL('../../node_modules/autumnplot-gl/lib/Fill.js', import.meta.url), 'utf8');
const fragment = upstream.match(/const contourfill_fragment_shader_src = `([\s\S]*?)`/)[1];
const hatch = {range: [-Infinity, -50], type: 'hatch', color: '#43bddc', opacity: .9, spacing: 9, width: 1.5, angle: 45};
const map = {getCanvas: () => ({width: 1200, clientWidth: 600})};
const gl = {BLEND: 1, SRC_ALPHA: 2, ONE_MINUS_SRC_ALPHA: 3, ONE: 4, enable: vi.fn(), blendFuncSeparate: vi.fn()};
const globe = {projectionMatrix: [], modelViewProjectionMatrix: [], defaultProjectionData: {mainMatrix: [],fallbackMatrix: [],clippingPlane: [],tileMercatorCoords: []}, shaderData: {define: 'GLOBE',variantName:'globe'}};

beforeEach(() => {
    state.fragment = fragment;
    state.deleted = vi.fn();
    state.program = {use:vi.fn(),setUniforms:vi.fn(),bindTextures:vi.fn(),draw:vi.fn()};
});

describe('extended ContourFill', () => {
    it('preserves upstream shaders and rendering when no patterns are supplied', async () => {
        const fill = new ContourFill({});
        await fill.onAdd(map,gl);
        expect(fill.gl_elems.shader_manager.fragment_shader_src).toBe(fragment);
        fill.render(gl,[]);
        expect(fill.upstreamRender).toHaveBeenCalledWith(gl,[]);
    });

    it('adds half-open CIN bands before global opacity while preserving missing data and masks', async () => {
        const fill = new ContourFill({}, {patterns: [hatch, {...hatch,range:[-100,-50],type:'crosshatch'}]});
        await fill.onAdd(map,gl);
        const shader=fill.gl_elems.shader_manager.fragment_shader_src;
        expect(shader).toContain('if (fill_val < -50.00000000)');
        expect(shader).toContain('if (fill_val >= -100.0000000 && fill_val < -50.00000000)');
        expect(shader).not.toMatch(/Infinity|NaN/);
        expect(shader.indexOf('color = patternOver')).toBeLessThan(shader.indexOf('color.a = color.a * u_opacity;'));
        expect(shader).toContain('isnan(fill_val) || draw_mask == 0');
        expect(shader).toContain('get_field_value(v_tex_coord)');
        expect(shader).toContain('apply_colormap(fill_val)');
    });

    it.each(['hatch','crosshatch','dots','checkerboard'])('builds a shader for %s', async type => {
        const fill = new ContourFill({}, {patterns:[{...hatch,type}]});
        await fill.onAdd(map,gl);
        expect(fill.gl_elems.shader_manager.fragment_shader_src).toContain('pattern0Coverage');
    });

    it('uses CSS-pixel spacing, keeps colormap masks, and draws one globe copy', async () => {
        const fill = new ContourFill({}, {opacity:.5,cmap_mask:new Uint8Array([1]),patterns:[hatch]});
        await fill.onAdd(map,gl);
        fill.mask_texture = {};
        fill.render(gl,globe);
        expect(state.program.use.mock.calls[0][1]).toMatchObject({u_opacity:.5,u_pattern_pixel_ratio:2});
        expect(state.program.bindTextures).toHaveBeenCalledWith({u_mask_sampler:fill.mask_texture});
        expect(state.program.setUniforms).toHaveBeenCalledWith({u_mask_val:1});
        expect(state.program.draw).toHaveBeenCalledTimes(1);
        expect(fill.gl_elems.shader_manager.shader_defines).toEqual(['MASK']);
    });

    it('draws wrapped copies on flat maps and supports upstream field updates', async () => {
        const fill = new ContourFill({}, {patterns:[hatch]});
        await fill.onAdd(map,gl);
        const updated={};
        await fill.updateField(updated);
        expect(fill.field).toBe(updated);
        fill.render(gl,[]);
        expect(state.program.draw).toHaveBeenCalledTimes(4);
        expect(state.program.setUniforms.mock.calls.map(([u])=>u.u_offset)).toEqual([0,-2,-1,1]);
    });

    it('releases owned GPU resources while leaving shared grid buffers alone', async () => {
        const fill = new ContourFill({}, {patterns:[hatch]});
        const resourcesGl = {...gl,getAttachedShaders:vi.fn(()=>['shader']),deleteShader:vi.fn(),deleteProgram:vi.fn(),deleteBuffer:vi.fn()};
        await fill.onAdd(map,resourcesGl);
        fill.gl_elems.shader_manager.program_map.set('globe',{prog:'program'});
        fill.dispose();
        fill.dispose();
        expect(state.deleted).toHaveBeenCalledTimes(1);
        expect(resourcesGl.deleteProgram).toHaveBeenCalledWith('program');
        expect(resourcesGl.deleteShader).toHaveBeenCalledWith('shader');
        expect(resourcesGl.deleteBuffer).not.toHaveBeenCalled();
    });

    it.each([{type:'unknown'},{range:[0,0]},{range:[NaN,1]},{spacing:0},{width:-1},{opacity:2},{angle:Infinity}])('rejects invalid options %j', options => {
        expect(()=>new ContourFill({}, {patterns:[{...hatch,...options}]})).toThrow();
    });

    it('fails clearly if an upstream upgrade changes the insertion point', () => {
        const fill=new ContourFill({}, {patterns:[hatch]});
        expect(()=>applyPatternShader('void main() {}',fill.patterns)).toThrow('Incompatible autumnplot-gl');
    });
});
