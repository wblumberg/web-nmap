import {describe, expect, it, vi} from 'vitest';
import {WGLBuffer, WGLTexture} from 'autumn-wgl';
import {Float16Array} from '@petamoriken/float16';
import {MultiPlotLayer} from '../../external/autumnplot-gl-extensions/src/MultiPlotLayer.js';

function graphics() {
    return {
        FLOAT: 0x1406, UNSIGNED_BYTE: 0x1401, UNSIGNED_SHORT: 0x1403, UNSIGNED_INT: 0x1405,
        HALF_FLOAT: 0x140b, R16F: 0x822d, R32F: 0x822e, RED: 0x1903, RGBA: 0x1908,
        ARRAY_BUFFER: 0x8892, STATIC_DRAW: 0x88e4, TRIANGLES: 4,
        getParameter: vi.fn(() => 'WebGL 2.0'),
        createBuffer: () => ({}), bindBuffer: vi.fn(), bufferData: vi.fn(), vertexAttribDivisor() {},
        createTexture: () => ({}), bindTexture: vi.fn(), pixelStorei: vi.fn(), texImage2D: vi.fn(), texParameteri: vi.fn(),
        deleteTexture: vi.fn(), getBufferSubData: vi.fn(),
    };
}

function mount(gl = graphics()) {
    const layer = new MultiPlotLayer('test');
    layer.onAdd({triggerRepaint: vi.fn()}, gl);
    return {layer, gl};
}

function component(gl) {
    const data = new Float16Array(8);
    const texture = new WGLTexture(gl, {format: gl.R16F, type: gl.HALF_FLOAT,
        width: 2, height: 4, image: new Uint16Array(data.buffer)});
    const vertices = new WGLBuffer(gl, new Float32Array(6), 3, gl.TRIANGLES);
    const atlas = new WGLTexture(gl, {format: gl.RGBA, type: gl.UNSIGNED_BYTE,
        image: {width: 3, height: 2, nodeType: 1}});
    return {onAdd: async () => {}, dispose: vi.fn(),
        field: {data}, fill_texture: new Map([['value', texture]]),
        gl_elems: {gl, vertices, atlas}};
}

describe('renderer frame memory accounting', () => {
    it('counts retained float16 backing storage and actual autumn-wgl buffer/texture wrappers without GPU queries', async () => {
        const {layer, gl} = mount();
        const plot = component(gl);
        // Guard against enumerating a Proxy-based float16's numeric entries.
        plot.field.data = new Proxy(plot.field.data, {
            get: (target, key) => Reflect.get(target, key, target),
            ownKeys: () => {throw Error('must not enumerate field samples');},
        });
        // Shared map/grid caches belong outside layer-owned storage.
        plot.field.grid = new Proxy({}, {ownKeys: () => {throw Error('must not walk grid caches');}});
        await layer.addField(plot, 'a');
        gl.getParameter.mockClear();
        expect(layer.getFrameDiagnostics()).toMatchObject({layerId: 'test', activeKey: 'a',
            frameCount: 1, readyFrameCount: 1, stagedFrameCount: 0,
            cpuBytes: 16, gpuBytes: 64, gpuBufferBytes: 24, gpuTextureBytes: 40,
            gpuResources: 3, gpuBuffers: 1, gpuTextures: 2, unmeasuredGpuResources: 0,
            cpuReleasedBytes: 0});
        expect(gl.getParameter).not.toHaveBeenCalled();
        expect(gl.getBufferSubData).not.toHaveBeenCalled();
        expect(() => JSON.stringify(layer.getFrameDiagnostics())).not.toThrow();
    });

    it('counts shared backing stores and GL handles once across frames, cycles and aliases', async () => {
        const {layer, gl} = mount();
        const plot = component(gl);
        plot.self = plot;
        plot.duplicateTexture = {...plot.fill_texture.get('value')};
        plot.partialView = new Uint8Array(plot.field.data.buffer, 4, 2);
        await layer.addField(plot, 'a');
        await layer.addField({onAdd: async () => {}, child: plot}, 'b');
        expect(layer.getFrameDiagnostics()).toMatchObject({frameCount: 2, cpuBytes: 16, gpuBytes: 64, gpuResources: 3});
        await layer.removeField('a');
        expect(layer.getFrameDiagnostics().gpuBytes).toBe(64);
        await layer.removeField('b');
        expect(layer.getFrameDiagnostics()).toMatchObject({frameCount: 0, cpuBytes: 0, gpuBytes: 0, gpuResources: 0});
    });

    it('includes in-flight and ready staged resources without counting them twice on commit', async () => {
        const {layer, gl} = mount();
        let finish;
        const plot = component(gl);
        plot.onAdd = () => new Promise(resolve => {finish = resolve;});
        const staging = layer.stageField(plot);
        expect(layer.getFrameDiagnostics()).toMatchObject({frameCount: 0, stagedFrameCount: 1, cpuBytes: 16, gpuBytes: 64});
        finish();
        const entry = await staging;
        expect(layer.getFrameDiagnostics().gpuBytes).toBe(64);
        await layer.commitStaged('a', entry);
        expect(layer.getFrameDiagnostics()).toMatchObject({frameCount: 1, stagedFrameCount: 0, gpuBytes: 64});
        const other = await layer.stageField(component(gl));
        expect(layer.getFrameDiagnostics().gpuBytes).toBe(128);
        layer.discardStaged(other);
        expect(layer.getFrameDiagnostics().gpuBytes).toBe(64);
        layer.onRemove();
        expect(layer.getFrameDiagnostics()).toMatchObject({frameCount: 0, stagedFrameCount: 0, cpuBytes: 0, gpuBytes: 0});
    });

    it('deduplicates shared contour fields and renderer collections across different layers', async () => {
        const {layer: lines, gl} = mount();
        const {layer: labels} = mount(gl);
        const contour = component(gl);
        await lines.addField(contour, 'a');
        // A real ContourLabels object references its associated Contour.
        await labels.addField({onAdd: async () => {}, contours: contour}, 'a');
        expect(labels.getFrameDiagnostics().gpuBytes).toBe(64);
        const context = {};
        const reports = [lines, labels].map(layer => layer.getFrameDiagnostics(context));
        expect(reports.reduce((n, r) => n + r.cpuBytes, 0)).toBe(16);
        expect(reports.reduce((n, r) => n + r.gpuBytes, 0)).toBe(64);
        expect(reports.reduce((n, r) => n + r.gpuResources, 0)).toBe(3);
        // A new snapshot must measure all resources again.
        expect(lines.getFrameDiagnostics().gpuBytes).toBe(64);
    });

    it('uses allocated texture format and current dimensions, not upload-array size or stale measurements', async () => {
        const {layer, gl} = mount();
        const texture = new WGLTexture(gl, {format: gl.R16F, type: gl.FLOAT,
            width: 3, height: 2, image: new Float32Array(6)});
        await layer.addField({onAdd: async () => {}, fill_texture: texture}, 'a');
        expect(layer.getFrameDiagnostics()).toMatchObject({cpuBytes: 24, gpuBytes: 12});
        texture.setImageData({format: gl.RGBA, type: gl.UNSIGNED_BYTE, width: 4, height: 4, image: null});
        expect(layer.getFrameDiagnostics()).toMatchObject({cpuBytes: 0, gpuBytes: 64});
        texture.spec = {width: 4, height: 4, format: -1, type: -1};
        expect(layer.getFrameDiagnostics()).toMatchObject({gpuResources: 1, gpuBytes: 0, unmeasuredGpuResources: 1});
    });

    it('leaves ordinary geometry to its own metrics while counting packed coordinate arrays', async () => {
        const {layer} = mount();
        const coordinates = new Proxy([[1, 2], [3, 4]], {
            get(target, key) {
                if (key === Symbol.iterator) throw Error('must not scan ordinary GeoJSON coordinates');
                return Reflect.get(target, key, target);
            },
        });
        await layer.addField({onAdd: async () => {}, features: [
            {geometry: {type: 'LineString', coordinates}},
            {geometry: {type: 'PackedMultiPoint', coordinates: new Float32Array(8)}},
        ]}, 'a');
        expect(layer.getFrameDiagnostics().cpuBytes).toBe(32);
    });
});
