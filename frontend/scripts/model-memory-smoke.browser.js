import * as apgl from 'autumnplot-gl';
import {buildProgressiveMultiLayers} from '../src/domain/layerBuilder.js';
import {installRendererLifecycle} from '../external/autumnplot-gl-extensions/src/RendererLifecycle.js';

const report = {done: false, errors: [], frames: [], restored: [], reloads: []};
window.modelMemoryReport = report;
(async () => {
    const canvas = document.querySelector('canvas'), gl = canvas.getContext('webgl2', {preserveDrawingBuffer: true});
    if (!gl) throw Error('WebGL2 unavailable');
    const live = {};
    for (const kind of ['Buffer', 'Texture', 'Program', 'Shader']) {
        live[kind] = new Set();
        const create = gl[`create${kind}`].bind(gl), remove = gl[`delete${kind}`].bind(gl);
        gl[`create${kind}`] = (...args) => {const value = create(...args); if (value) live[kind].add(value); return value;};
        gl[`delete${kind}`] = value => {live[kind].delete(value); return remove(value);};
    }
    installRendererLifecycle(apgl);
    const grid = new apgl.PlateCarreeGrid(32, 32, -110, 30, -90, 45);
    const makeData = key => ({value: new apgl.RawScalarField(grid, new Float32Array(1024).fill(Number(key) + 1))});
    const cmap = new apgl.ColorMap([0, 100], ['#ff6633']);
    const product = {make_layers(data) {return {layers: [new apgl.PlotLayer('model', new apgl.Raster(data.value, {cmap}))],
        sampler: () => data.value.data[0]};}};
    const map = {getZoom: () => 5, getMaxZoom: () => 7, getBearing: () => 0,
        getPitch: () => 0, getCanvas: () => canvas, triggerRepaint() {}};
    const p = buildProgressiveMultiLayers(product, '0', makeData('0'), grid);
    p.layers.forEach(layer => layer.onAdd(map, gl)); await p.ready();
    const keys = Array.from({length: 85}, (_, i) => String(i));
    p.controller.configureFrameRing({keys, gpuBytes: 24 * 1024, maxFrames: 2,
        retainLocalFrames: true, maxLocalBytes: 12 * 1024, uploadAhead: 0,
        loadFrame: async key => {report.reloads.push(key); return makeData(key);}});
    p.controller.setPreloadEnabled(false);
    const snapshot = () => ({cpu: p.controller.getFrameCacheDiagnostics(), gpu: p.layers[0].getFrameDiagnostics()});
    for (const key of keys.slice(1)) {
        await p.addFrame(key, makeData(key));
        const state = snapshot();
        if (state.cpu.cpuBytes > 12 * 1024 || state.gpu.frameCount > 2 || state.gpu.gpuBytes > 24 * 1024) {
            throw Error(`Unbounded frame storage: ${JSON.stringify(state)}`);
        }
        report.frames.push(state);
    }
    const matrix = [2,0,0,0,0,-2,0,0,0,0,1,0,-1,1,0,1];
    for (const key of ['42','0','84']) {
        if (!await p.controller.prepareKey(key)) throw Error(`Restore failed: ${key}`);
        p.controller.setKey(key);
        gl.viewport(0, 0, canvas.width, canvas.height); gl.clearColor(0,0,0,0); gl.clear(gl.COLOR_BUFFER_BIT);
        p.layers[0].render(gl, matrix);
        const pixels = new Uint8Array(canvas.width * canvas.height * 4);
        gl.readPixels(0,0,canvas.width,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
        if (!pixels.some((v, i) => i % 4 === 3 && v)) throw Error(`Blank restored frame: ${key}`);
        if (p.sampler() !== Number(key) + 1) throw Error(`Wrong restored values: ${key}`);
        if (gl.getError()) throw Error(`WebGL error: ${key}`);
        // Budget enforcement after activation runs in a microtask even with no lookahead.
        await Promise.resolve(); await Promise.resolve();
        report.restored.push({key, ...snapshot()});
    }
    p.controller.dispose(); p.layers.forEach(layer => layer.onRemove());
    report.afterRemoval = snapshot();
    report.liveAfterRemoval = Object.fromEntries(Object.entries(live).map(([kind, handles]) => [kind, handles.size]));
    if (report.afterRemoval.cpu.cpuBytes || report.afterRemoval.gpu.gpuBytes || p.sampler) throw Error('Frame storage remains after removal');
    if (live.Texture.size || live.Program.size || live.Shader.size || live.Buffer.size !== 2) throw Error('GPU allocations remain after removal');
})().catch(error => report.errors.push(String(error))).finally(() => {report.done = true;});
