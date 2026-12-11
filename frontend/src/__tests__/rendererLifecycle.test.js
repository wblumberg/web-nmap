import {afterEach, expect, it, vi} from 'vitest';
vi.mock('autumnplot-gl', () => ({Barbs: class {}}));
vi.mock('autumnplot-gl/lib/PolylineCollection.js', () => ({
    PolylineCollection: {make: vi.fn()}, isLineStyle: value => typeof value === 'string',
}));
import {PolylineCollection} from 'autumnplot-gl/lib/PolylineCollection.js';
import {installRendererLifecycle, disposeCollection} from '../../external/autumnplot-gl-extensions/src/RendererLifecycle.js';

let restore;
afterEach(() => {restore?.(); vi.restoreAllMocks();});

it('awaits actual line/text collection completion and then disposes their GPU resources safely', async () => {
    class Contour {
        constructor() {
            this.field = {}; this.opts = {line_style: '--', line_width: 2, cmap: null, color: '#fff'};
            this.gl_elems = null; this.contours = null;
        }
        getContours() {return Promise.resolve({'5400': [[[-100, 30], [-99, 31]]]});}
        async onAdd(map, gl) {this.gl_elems = {map, gl}; await this.updateField(this.field);}
    }
    let finishText;
    class ContourLabels {async updateField() {await new Promise(resolve => {finishText = resolve;}); this.text_collection = {};}}
    class Fill {} class Barbs {}
    restore = installRendererLifecycle({Contour, ContourLabels, ContourFill: Fill, Barbs});
    let finishLine;
    const texture = {delete: vi.fn()}, buffer = {};
    const collection = {vertices: {buffer}, extrusion: {buffer}, dash_texture: texture};
    PolylineCollection.make.mockImplementation(() => new Promise(resolve => {finishLine = () => resolve(collection);}));
    const map = {triggerRepaint: vi.fn()}, gl = {deleteBuffer: vi.fn()}, contour = new Contour();
    let ready = false;
    const adding = contour.onAdd(map, gl).then(() => {ready = true;});
    await vi.waitFor(() => expect(finishLine).toBeTypeOf('function'));
    expect(ready).toBe(false); finishLine(); await adding;
    expect(contour.contours).toEqual([collection]);
    expect(PolylineCollection.make).toHaveBeenCalledWith(gl, [{vertices: [[-100, 30], [-99, 31]]}], {line_style: '--', line_width: 2, color: '#fff'});
    contour.dispose(gl); contour.dispose(gl);
    expect(gl.deleteBuffer).toHaveBeenCalledOnce(); expect(texture.delete).toHaveBeenCalledOnce();
    const labels = new ContourLabels(); let labelsReady = false;
    const labeling = labels.onAdd(map, gl).then(() => {labelsReady = true;});
    expect(labelsReady).toBe(false); finishText(); await labeling; expect(labelsReady).toBe(true);
    labels.dispose(gl); expect(labels.text_collection).toBeNull();
});

it('deletes a collection-owned GL handle once even when several attributes alias it', () => {
    const handle = {}, gl = {deleteBuffer: vi.fn(), getAttachedShaders: () => ['s'], deleteShader: vi.fn(), deleteProgram: vi.fn()};
    const texture = {delete: vi.fn()};
    disposeCollection(gl, {vertices: {buffer: handle}, offsets: {buffer: handle}, texture, dash_texture: texture,
        shader_manager: {program_map: new Map([['p', {prog: 'p'}]])}});
    expect(gl.deleteBuffer).toHaveBeenCalledOnce(); expect(texture.delete).toHaveBeenCalledOnce();
    expect(gl.deleteShader).toHaveBeenCalledWith('s'); expect(gl.deleteProgram).toHaveBeenCalledWith('p');
});

it('releases raster textures on every product removal while retaining reusable grid domain buffers', () => {
    class Contour {} class Labels {} class Fill {} class Raster {} class Barbs {}
    restore = installRendererLifecycle({Contour, ContourLabels: Labels, ContourFill: Fill, Raster, Barbs});
    const gl = {deleteBuffer: vi.fn()}, vertices = {buffer: {}}, texcoords = {buffer: {}};
    for (let cycle = 0; cycle < 20; cycle++) {
        const raster = new Raster();
        const image = {delete: vi.fn()}, mask = {delete: vi.fn()}, color = {delete: vi.fn()}, scale = {delete: vi.fn()};
        Object.assign(raster, {gl_elems: {gl, vertices, texcoords, shader_manager: {program_map: new Map()}},
            fill_texture: new Map([['image', image]]), mask_texture: mask,
            cmap_gpu: [{gl_elems: {cmap_texture: color, cmap_nonlin_texture: scale}}]});
        raster.dispose(gl); raster.dispose(gl);
        for (const texture of [image, mask, color, scale]) expect(texture.delete).toHaveBeenCalledOnce();
        expect(raster.gl_elems).toBeNull();
        expect(raster.fill_texture).toBeNull();
    }
    expect(gl.deleteBuffer).not.toHaveBeenCalled();
});
