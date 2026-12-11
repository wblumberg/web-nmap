import {expect, it, vi} from 'vitest';
vi.mock('autumnplot-gl', () => ({PlotComponent: class {}, Barbs: class {}, Color: {fromHex: v => v},
    UnstructuredGrid: class {constructor(specs) {this.specs = specs;} getMinVisibleZoom() {return this.specs.map(() => 0);}}}));
vi.mock('autumnplot-gl/lib/TextCollection.js', () => ({TextCollection: {make: vi.fn()}}));
vi.mock('autumnplot-gl/lib/PolylineCollection.js', () => ({PolylineCollection: {}, isLineStyle: () => true}));
vi.mock('autumn-wgl', () => ({WGLBuffer: class {constructor(gl,data) {this.buffer = {}; this.data = data;}}}));
import {TextCollection} from 'autumnplot-gl/lib/TextCollection.js';
import {PathContourLabels, contourPathLabelSpecs} from '../../external/autumnplot-gl-extensions/src/PathContourLabels.js';

const feature = (line, level = 5760) => ({geometry: {coordinates: line}, properties: {level}, style: {line_color: '#00ff00'}});
it('places numeric contour labels repeatedly along paths and carries their projected tangent', () => {
    const horizontal = contourPathLabelSpecs([feature([[-110,35],[-90,35]])], 7);
    expect(horizontal.length).toBeGreaterThan(3);
    expect(horizontal.every(label => label.text === '5760' && label.tangent[0] > 0 && label.tangent[1] === 0)).toBe(true);
    const curved = contourPathLabelSpecs([feature([[-110,35],[-100,35],[-100,45]])], 7);
    expect(curved.some(label => label.tangent[0] === 0 && label.tangent[1] < 0)).toBe(true);
    expect(contourPathLabelSpecs([], 7)).toEqual([]);
});
it('uses upstream text rendering with tangent attributes and frees its GPU resources', async () => {
    const use = vi.fn(), program = {use};
    const collection = {shader_manager: {vertex_shader_src: 'in vec2 a_offset; mat4 map_stretch_matrix = foo;',
        fragment_shader_src:'fragment',shader_defines:[],program_map:new Map(),getShaderProgram: () => program}, render: vi.fn()};
    TextCollection.make.mockResolvedValue(collection);
    const map = {getMaxZoom: () => 7, getStyle: () => ({glyphs: '/font/{fontstack}/{range}.pbf'}), triggerRepaint() {},
        getCanvas: () => ({width:100,height:100}), getZoom: () => 4};
    const gl = {deleteBuffer: vi.fn()};
    const labels = new PathContourLabels([feature([[-110,35],[-90,35]])]);
    await labels.onAdd(map,gl);
    expect(collection.shader_manager.vertex_shader_src).toContain('path_next.xy / path_next.w');
    expect(collection.shader_manager.vertex_shader_src).toContain('unit_direction.x < 0.');
    collection.shader_manager.getShaderProgram().use({a_pos:{}}, {}, {});
    expect(use.mock.calls[0][0].a_tangent).toBe(collection.path_tangents);
    labels.render(gl, []); expect(collection.render).toHaveBeenCalledOnce();
    labels.dispose(gl); labels.dispose(gl);
    expect(gl.deleteBuffer).toHaveBeenCalledOnce();
});
it('keeps the active frame tangent separate when text shader programs are shared', async () => {
    const program={use:vi.fn()}, collections=[];
    TextCollection.make.mockImplementation(async () => {
        const collection={shader_manager:{vertex_shader_src:'in vec2 a_offset; mat4 map_stretch_matrix = foo;',
            fragment_shader_src:'fragment',shader_defines:[],program_map:new Map(),getShaderProgram:() => program},render:vi.fn()};
        collections.push(collection);return collection;
    });
    const map={getMaxZoom:() => 7,getStyle:() => ({glyphs:'/font/{fontstack}/{range}.pbf'}),triggerRepaint() {}};
    const gl={deleteBuffer:vi.fn()};
    const horizontal=new PathContourLabels([feature([[-110,35],[-90,35]])]);
    const vertical=new PathContourLabels([feature([[-100,30],[-100,45]])]);
    await horizontal.onAdd(map,gl);await vertical.onAdd(map,gl);
    collections[0].shader_manager.getShaderProgram().use({});
    collections[1].shader_manager.getShaderProgram().use({});
    expect(program.use.mock.calls[0][0].a_tangent).toBe(collections[0].path_tangents);
    expect(program.use.mock.calls[1][0].a_tangent).toBe(collections[1].path_tangents);
    expect(collections[0].path_tangents.data[0]).toBeGreaterThan(0);
    expect(collections[1].path_tangents.data[0]).toBe(0);
    horizontal.dispose(gl);
    collections[1].shader_manager.getShaderProgram().use({});
    expect(program.use.mock.calls[2][0].a_tangent).toBe(collections[1].path_tangents);
    vertical.dispose(gl);
});
