// Real upstream grid/field/worker/WebGL check; exposes a report for browser automation.
import * as apgl from 'autumnplot-gl';
import {StructuredGrid} from 'autumnplot-gl/lib/grids/StructuredGrid.js';
import {BillboardCollection} from 'autumnplot-gl/lib/BillboardCollection.js';
import {installRendererPerformance} from '../src/services/rendererPerformance.js';
import {createSharedBarbs, installSharedBarbResources} from '../external/autumnplot-gl-extensions/src/SharedBarbs.js';
import {createRendererVertexState} from '../external/autumnplot-gl-extensions/src/RendererState.js';

const report = {done: false, grid: [256, 128], timings: [], renders: [], errors: []};
window.barbThinningReport = report;
window.addEventListener('error', event => report.errors.push(event.message));
window.addEventListener('unhandledrejection', event => report.errors.push(String(event.reason)));

(async () => {
    const originalZoom = StructuredGrid.prototype.getMinVisibleZoom;
    const originalThin = StructuredGrid.prototype.xyThinFromMaxZoom;
    // Exercise the real startup path with optional optimizations disabled.
    await installRendererPerformance({apgl, storage: {getItem: () => 'off'}, record() {}});
    const fixedZoom = StructuredGrid.prototype.getMinVisibleZoom;
    const fixedThin = StructuredGrid.prototype.xyThinFromMaxZoom;
    // Let navigation finish before deliberately reproducing a blocking loop.
    await new Promise(resolve => setTimeout(resolve, 0));
    for (const factor of [10, 64, 200, 256, 1024]) {
        const grid = new apgl.PlateCarreeGrid(256, 128, -120, 20, -80, 50);
        const result = {factor};
        for (const [mode, zoomMethod, thinMethod] of [
            ['upstream', originalZoom, originalThin], ['fixed', fixedZoom, fixedThin],
        ]) {
            StructuredGrid.prototype.getMinVisibleZoom = zoomMethod;
            StructuredGrid.prototype.xyThinFromMaxZoom = thinMethod;
            const started = performance.now();
            const thin = grid.getThinnedGrid(factor, 7);
            const zooms = thin.getMinVisibleZoom(factor);
            result[mode] = {ms: performance.now() - started, points: zooms.length,
                visibleAtZoom3: zooms.filter(zoom => zoom <= 3).length,
                visibleAtZoom7: zooms.filter(zoom => zoom <= 7).length};
        }
        report.timings.push(result);
        await new Promise(resolve => setTimeout(resolve, 0));
    }

    const canvas = document.querySelector('canvas');
    const gl = canvas.getContext('webgl2', {preserveDrawingBuffer: true});
    if (!gl) throw Error('WebGL2 is unavailable');
    const map = {getZoom: () => 3, getMaxZoom: () => 7, getBearing: () => 0,
        getPitch: () => 0, getCanvas: () => canvas, triggerRepaint() {}};
    // Preserve the homogeneous pixel scale used by map projection matrices so
    // fixed-size glyph offsets do not become screen-filling synthetic quads.
    const matrix = [2, 0, 0, 0, 0, -2, 0, 0, 0, 0, 1, 0, -1, 1, 0, 1].map(value => value * 256);
    const state = createRendererVertexState(gl);
    for (const sharing of [false, true]) {
        const stopSharing = sharing ? installSharedBarbResources(BillboardCollection) : () => {};
        for (const factor of [10, 64, 200, 256, 1024]) {
            const grid = new apgl.PlateCarreeGrid(129, 65, -120, 20, -80, 50);
            const u = new Float32Array(grid.ni * grid.nj).fill(10);
            const v = new Float32Array(grid.ni * grid.nj).fill(5);
            const wind = new apgl.RawVectorField(grid, u, v, {relative_to: 'earth'}).multiply(1.94384);
            const options = {thin_fac: factor, color: '#ffffff'};
            const component = sharing ? createSharedBarbs(wind, options) : new apgl.Barbs(wind, options);
            const started = performance.now();
            await component.onAdd(map, gl);
            gl.viewport(0, 0, canvas.width, canvas.height);
            gl.clearColor(0, 0, 0, 0);
            gl.clear(gl.COLOR_BUFFER_BIT);
            const background = new Uint8Array(canvas.width * canvas.height * 4);
            gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, background);
            if (background.some(value => value !== 0)) throw Error('Cleared framebuffer readback was not transparent black');
            state.render(() => component.render(gl, matrix));
            const pixels = new Uint8Array(canvas.width * canvas.height * 4);
            gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
            const count = pixels.reduce((sum, value, i) => sum + (i % 4 === 3 && value > 0 ? 1 : 0), 0);
            if (!count) throw Error(`Factor ${factor}, sharing ${sharing}: no visible barbs`);
            if (count === canvas.width * canvas.height) throw Error('Barbs unexpectedly covered the entire framebuffer');
            component.dispose(gl);
            const error = gl.getError();
            if (error) throw Error(`Factor ${factor}, sharing ${sharing}: WebGL error ${error}`);
            report.renders.push({factor, sharing, pixels: count, setupAndRenderMs: performance.now() - started});
        }
        stopSharing();
    }
    state.dispose();
    report.done = true;
})().catch(error => {report.errors.push(String(error)); report.done = true;});
