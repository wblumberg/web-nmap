// Serve fixture.json and native float16 height fields under /fixture/ and fonts
// under /static/font/. The fixture groups display scan keys by analysis identity.
import * as apgl from 'autumnplot-gl';
import {createPackedContourPool, installPackedContours} from 'autumnplot-gl-extensions';
import {installRendererPerformance} from '../src/services/rendererPerformance.js';
import {buildProgressiveMultiLayers} from '../src/domain/layerBuilder.js';
import products from '../src/domain/dataProducts/sfcoaHrrrMesoanalysis.js';
import {Float16Array} from '../src/services/decoding/float16.js';
import {makeApglGrid} from '../src/domain/gridFactory.js';
import {clearDiagnosticEvents, getDiagnosticEvents, recordDiagnostic} from '../src/services/mapDiagnostics.js';
import {fieldTimingContext, tagFieldTiming} from '../src/services/fieldTimingContext.js';

const report = window.sharedAnalysisReport = {done: false, errors: [], runs: []};
const assert = (value, message) => {if (!value) throw Error(message);};
const matrix = [2, 0, 0, 0, 0, -2, 0, 0, 0, 0, 1, 0, -1, 1, 0, 1].map(value => value * 256);
(async () => {
    apgl.initAutumnPlot({wasm_base_url: '/', contour_workers: 1});
    const pool = createPackedContourPool({workerFactory: () => new Worker(new URL('../src/workers/appContour.worker.js', import.meta.url))});
    installPackedContours(apgl.RawScalarField, {pool, getContext: fieldTimingContext,
        onTiming: timing => recordDiagnostic('contour-prepared', timing),
        onPrepared: timing => recordDiagnostic('contour-input-prepared', timing)});
    await installRendererPerformance({apgl, storage: {getItem: () => null}, record: recordDiagnostic});
    await pool.warmup();
    const canvas = document.querySelector('canvas');
    const gl = canvas.getContext('webgl2', {preserveDrawingBuffer: true});
    assert(gl, 'WebGL2 unavailable');
    const map = {getZoom: () => 3, getMaxZoom: () => 7, getBearing: () => 0,
        getPitch: () => 0, getCanvas: () => canvas, getStyle: () => ({}), triggerRepaint() {}};
    const fixture = await (await fetch('/fixture/fixture.json')).json();
    const grid = makeApglGrid(fixture.grid);
    const frames = await Promise.all(fixture.frames.map(async frame => ({...frame,
        data: {hght_500mb: tagFieldTiming(new apgl.RawScalarField(grid,
            new Float16Array(await (await fetch(`/fixture/${frame.file}`)).arrayBuffer())),
        {source: 'SPC_SFCOA_HRRR', field: 'hght_500mb'})},
    })));
    report.dimensions = [grid.ni, grid.nj];
    report.uniqueAnalyses = frames.length;
    report.displayFrames = frames.reduce((sum, frame) => sum + frame.scans.length, 0);
    const snapshots = [];
    for (const shared of [false, true, false]) {
        clearDiagnosticEvents();
        const started = performance.now();
        const p = await buildProgressiveMultiLayers(products.sfcoa_hrrr_500mb_hght_yellow,
            frames[0].scans[0], frames[0].data, grid);
        p.layers.forEach(layer => layer.onAdd(map, gl));
        await p.ready();
        for (let hour = 0; hour < frames.length; hour++) {
            const {scans, data} = frames[hour];
            if (hour) await p.addFrame(scans[0], data);
            for (const key of scans.slice(1)) {
                if (shared) await p.addFrameAlias(key, scans[0]);
                else await p.addFrame(key, data);
            }
        }
        const preparationMs = performance.now() - started;
        const context = {};
        const memory = p.layers.map(layer => layer.getFrameDiagnostics(context));
        const hashes = [];
        for (const {scans} of frames) {
            p.controller.setKey(scans.at(-1));
            gl.viewport(0, 0, canvas.width, canvas.height);
            gl.clearColor(0, 0, 0, 0);
            gl.clear(gl.COLOR_BUFFER_BIT);
            p.layers.forEach(layer => layer.render(gl, matrix));
            const pixels = new Uint8Array(canvas.width * canvas.height * 4);
            gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
            let hash = 2166136261, opaque = 0;
            for (const byte of pixels) hash = Math.imul(hash ^ byte, 16777619) >>> 0;
            for (let i = 3; i < pixels.length; i += 4) if (pixels[i]) opaque++;
            assert(opaque > 0, 'Contour render was empty');
            hashes.push(hash);
        }
        snapshots.push(hashes);
        const events = getDiagnosticEvents();
        const contours = events.filter(event => event.type === 'contour-prepared');
        const inputs = events.filter(event => event.type === 'contour-input-prepared');
        report.runs.push({shared, preparationMs,
            preparedContours: contours.length, smoothedInputs: inputs.length,
            displayKeys: p.controller.keys.length,
            cpuBytes: memory.reduce((sum, item) => sum + item.cpuBytes, 0),
            gpuBytes: memory.reduce((sum, item) => sum + item.gpuBytes, 0),
            hashes});
        assert(contours.length === (shared ? frames.length : report.displayFrames), 'Unexpected contour rebuild count');
        assert(p.controller.keys.length === report.displayFrames, 'Lost display keys');
        p.controller.dispose();
        p.layers.forEach(layer => layer.onRemove());
        assert(gl.getError() === gl.NO_ERROR, 'WebGL error');
    }
    assert(snapshots.every(hashes => JSON.stringify(hashes) === JSON.stringify(snapshots[0])), 'Shared contours changed rendered pixels');
    report.identicalPixels = true;
    pool.dispose();
    report.done = true;
})().catch(error => {report.errors.push(`${error}\n${error.stack || ''}`); report.done = true;});
