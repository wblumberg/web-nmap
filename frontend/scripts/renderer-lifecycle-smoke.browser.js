// Synthetic browser regression: repeatedly replace weather products on one GL
// context/grid, checking real pixels, cached handles and live GPU allocations.
import * as apgl from 'autumnplot-gl';
import {BillboardCollection} from 'autumnplot-gl/lib/BillboardCollection.js';
import {MultiPlotLayer} from '../external/autumnplot-gl-extensions/src/MultiPlotLayer.js';
import {installRendererLifecycle} from '../external/autumnplot-gl-extensions/src/RendererLifecycle.js';
import {createSharedBarbs, installSharedBarbResources} from '../external/autumnplot-gl-extensions/src/SharedBarbs.js';
import '../src/services/decoding/float16.js';

const report = {done: false, cycles: [], errors: []};
window.rendererLifecycleReport = report;
window.addEventListener('error', event => report.errors.push(event.message));
window.addEventListener('unhandledrejection', event => report.errors.push(String(event.reason)));
(async () => {
    const canvas = document.querySelector('canvas');
    const gl = canvas.getContext('webgl2', {preserveDrawingBuffer: true});
    if (!gl) throw Error('WebGL2 is unavailable');
    const live = {};
    for (const kind of ['Buffer', 'Texture', 'Program', 'Shader']) {
        live[kind] = new Set();
        const create = gl[`create${kind}`].bind(gl), remove = gl[`delete${kind}`].bind(gl);
        gl[`create${kind}`] = (...args) => {const value = create(...args); if (value) live[kind].add(value); return value;};
        gl[`delete${kind}`] = value => {live[kind].delete(value); return remove(value);};
    }
    installRendererLifecycle(apgl);
    const params = new URLSearchParams(location.search);
    const shared = params.get('sharing') !== 'off';
    const isolate = params.get('vertexIsolation') !== 'off';
    if (shared) installSharedBarbResources(BillboardCollection);
    report.sharedBarbs = shared;
    report.vertexIsolation = isolate;
    const grid = new apgl.PlateCarreeGrid(20, 20, -110, 30, -90, 45);
    const cmap = new apgl.ColorMap([0, 10], ['#ff6633']);
    const map = {getZoom: () => 5, getMaxZoom: () => 7, getBearing: () => 0,
        getPitch: () => 0, getCanvas: () => canvas, triggerRepaint() {}};
    const matrix = [2, 0, 0, 0, 0, -2, 0, 0, 0, 0, 1, 0, -1, 1, 0, 1];
    let baseline;
    for (let cycle = 0; cycle < 20; cycle++) {
        const pixelsByType = {};
        for (const type of ['raster', 'fill', 'barbs']) {
            const values = new Float32Array(400).fill(5);
            const scalar = new apgl.RawScalarField(grid, values);
            const wind = new apgl.RawVectorField(grid, new Float32Array(400).fill(10), values, {relative_to: 'grid'});
            const component = type === 'raster' ? new apgl.Raster(scalar, {cmap})
                : type === 'fill' ? new apgl.ContourFill(scalar, {cmap})
                : createSharedBarbs(wind, {thin_fac: 1, color: '#ffffff'});
            const layer = new MultiPlotLayer('weather');
            layer.onAdd(map, gl);
            await layer.addField(new apgl.PlotLayer('plot', component), 'frame');
            gl.viewport(0, 0, canvas.width, canvas.height);
            gl.clearColor(0, 0, 0, 0);
            gl.clear(gl.COLOR_BUFFER_BIT);
            // The control deliberately renders without the guard, reproducing
            // the original default-VAO behavior on the same compiled build.
            if (isolate) layer.render(gl, matrix);
            else component.render(gl, matrix);
            const pixels = new Uint8Array(canvas.width * canvas.height * 4);
            gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
            const count = pixels.reduce((sum, value, i) => sum + (i % 4 === 3 && value > 0 ? 1 : 0), 0);
            if (!count) throw Error(`Cycle ${cycle}: ${type} produced no visible pixels`);
            pixelsByType[type] = count;
            const windResources = component.gl_elems?.barb_billboards?.gl_elems;
            layer.onRemove();
            if (windResources && (gl.isBuffer(windResources.vertices.buffer) ||
                gl.isTexture(windResources.proj_rot_texture.texture))) {
                throw Error(`Cycle ${cycle}: removed barbs retained owned GPU resources`);
            }
            const error = gl.getError();
            if (error) throw Error(`Cycle ${cycle}: ${type} WebGL error ${error}`);
        }
        const buffers = await grid.getDomainBuffers(gl);
        if (!gl.isBuffer(buffers.vertices.buffer) || !gl.isBuffer(buffers.texcoords.buffer)) {
            throw Error(`Cycle ${cycle}: disposed product invalidated cached grid resources`);
        }
        const counts = Object.fromEntries(Object.entries(live).map(([kind, handles]) => [kind, handles.size]));
        baseline ??= counts;
        if (JSON.stringify(counts) !== JSON.stringify(baseline)) throw Error(`GPU allocations grew: ${JSON.stringify(counts)}`);
        report.cycles.push({cycle, pixelsByType, live: counts});
    }
    report.done = true;
})().catch(error => {report.errors.push(String(error)); report.done = true;});
