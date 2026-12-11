// Serve grid.json and physical Float32 source fields under /data/.
import {LambertGrid, RawScalarField} from 'autumnplot-gl';
import products, {INPUT_SIGMA_KM} from '../src/domain/dataProducts/sfcoaHrrrDiagnostics.js';
import {disposeGridDiagnostics} from '../src/services/gridDiagnostics.js';
import {initializeSmoothing} from '../src/services/smoothingWasm.js';
import Module from 'autumnplot-gl/lib/cpp/marchingsquares.js';

(async () => {
    await initializeSmoothing();
    const metadata = await (await fetch('/data/grid.json')).json();
    const {ni, nj, proj_params: p} = metadata;
    const grid = new LambertGrid(ni, nj, p.lon_0, p.lat_0, [p.lat_1, p.lat_2], p.x_first, p.y_first, p.x_last, p.y_last, p.a, p.b);
    const keys = [...new Set(Object.values(products).flatMap(product => product.data_keys))];
    const data = Object.fromEntries(await Promise.all(keys.map(async key => [key,
        new RawScalarField(grid, new Float32Array(await (await fetch(`/data/${key}.f32`)).arrayBuffer()))])));
    const report = {runtime: navigator.userAgent, validTime: metadata.valid_time, ni, nj, inputSigmaKm: INPUT_SIGMA_KM, products: {}};
    const marchingSquares = await Module({wasmBinary: await (await fetch('/marchingsquares.wasm')).arrayBuffer()});
    const sourceBytes = data.tmpk_850mb.data.byteLength;
    for (const [id, product] of Object.entries(products)) {
        document.body.textContent = `Preparing ${id}…`;
        const started = performance.now();
        const prepared = await product.prepare_data(data, grid);
        const preparedAt = performance.now();
        const built = product.make_layers(prepared, grid);
        const sample = built.sampler(-97.5, 38.5);
        if (!built.layers.length || new Set(built.layers.map(l => l.id)).size !== built.layers.length) throw Error('Invalid layer IDs');
        if (Object.entries(sample).filter(([key]) => !product.data_keys.includes(key)).some(([, value]) => !Number.isFinite(value))) throw Error('Nonfinite diagnostic sample');
        report.products[id] = {prepareMs: preparedAt-started, makeLayersMs: performance.now()-preparedAt,
            layers: built.layers.map(l => l.id), colorbars: built.colorbar.length, sample};
        if (id.endsWith('deformation_axes')) {
            const temperature = built.layers.find(l => l.id.endsWith('_temperature_contour')).field;
            let min = Infinity, max = -Infinity, finite = 0;
            for (const value of temperature.field.data) if (Number.isFinite(value)) {min = Math.min(min, value); max = Math.max(max, value); finite++;}
            const autoLevels = marchingSquares.getContourLevelsFloat16(temperature.field.getTextureData(), ni, nj, 2);
            const float32AutoLevels = marchingSquares.getContourLevelsFloat32(Float32Array.from(temperature.field.data), ni, nj, 2);
            const paths = await temperature.getContours();
            report.products[id].temperatureContours = {min, max, finite, autoLevels, float32AutoLevels, requestedLevels: temperature.opts.levels, levels: Object.keys(paths),
                pathsByLevel: Object.fromEntries(Object.entries(paths).map(([level, paths]) => [level, paths.length]))};
            if (!temperature.opts.levels || temperature.opts.levels.length < Math.floor((max-min)/2)) throw Error('Temperature contour levels omitted');
            if (Object.keys(paths).length < Math.floor((max-min)/2)) throw Error('Temperature contour paths omitted');
        }
    }
    if (data.tmpk_850mb.data.byteLength !== sourceBytes) throw Error('Input detached');
    report.sourceBuffersPreserved = true;
    disposeGridDiagnostics();
    await fetch('/results', {method: 'POST', body: JSON.stringify(report)});
    document.body.textContent = 'All three SfcOA products constructed successfully';
})().catch(async error => {
    disposeGridDiagnostics();
    document.body.textContent = error.stack;
    await fetch('/error', {method: 'POST', body: error.stack});
});
