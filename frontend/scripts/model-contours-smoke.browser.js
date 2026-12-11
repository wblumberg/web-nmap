import * as apgl from 'autumnplot-gl';
import product from '../src/domain/dataProducts/modelContours.js';
import {MultiPlotLayer} from '../external/autumnplot-gl-extensions/src/MultiPlotLayer.js';

const report = window.modelContoursReport = {done: false, errors: []};
(async () => {
    apgl.initAutumnPlot({wasm_base_url: '/', contour_workers: 1});
    const fixture = await (await fetch('/fixture.json')).json();
    const canvas = document.querySelector('canvas'), gl = canvas.getContext('webgl2', {preserveDrawingBuffer: true});
    if (!gl) throw Error('WebGL2 unavailable');
    const map = {getZoom: () => 4, getMaxZoom: () => 7, getBearing: () => 0, getPitch: () => 0,
        getCanvas: () => canvas, triggerRepaint() {}, getStyle: () => ({glyphs: '/static/font/{fontstack}/{range}.pbf'})};
    const built = product.model_500hpa_spaghetti_test.make_layers({height_500hpa: fixture});
    built.colorbar.forEach(bar => document.body.appendChild(bar));
    const component = built.layers[0].field;
    const layers = built.layers.map((plot, i) => new MultiPlotLayer(`spaghetti-${i}`));
    layers.forEach(layer => layer.onAdd(map, gl));
    await Promise.all(layers.map((layer, i) => layer.addField(built.layers[i], 'F000')));
    const x = lon => (lon + 180) / 360;
    const y = lat => (1 - Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360)) / Math.PI) / 2;
    const sx = 2 / (x(-60) - x(-130)), sy = -2 / (y(20) - y(55));
    // Preserve projected positions while giving text's screen-space offsets
    // the homogeneous scale expected by Autumnplot's map shaders.
    const matrix = [sx,0,0,0,0,sy,0,0,0,0,1,0,-1-sx*x(-130),1-sy*y(55),0,1].map(v => v * 1024);
    const draw = (labels = true, projection = matrix) => {
        gl.viewport(0,0,canvas.width,canvas.height); gl.clearColor(0,0,0,0); gl.clear(gl.COLOR_BUFFER_BIT);
        layers.forEach((layer, i) => {if (i === 0 || labels) layer.render(gl, projection);});
        const pixels = new Uint8Array(canvas.width * canvas.height * 4);
        gl.readPixels(0,0,canvas.width,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
        return pixels;
    };
    const text = built.layers[1].field.collections;
    const withoutLabels = draw(false);
    const withLabels = draw();
    const colors = [0,0,0]; let textPixels = 0;
    for (let i = 0; i < withLabels.length; i += 4) {
        if (withLabels.slice(i,i+4).some((v,j) => v !== withoutLabels[i+j])) textPixels++;
        for (let c = 0; c < 3; c++) if (withLabels[i+c] > 50 && withLabels[i+c] > 2 * withLabels[i+(c+1)%3]
            && withLabels[i+c] > 2 * withLabels[i+(c+2)%3]) colors[c]++;
    }
    Object.assign(report, {members: fixture.metadata.members.length,
        features: fixture.features.length, linePaths: component.features.filter(f => f.geometry.type === 'LineString').length,
        textBatches: text.length, textPixels, redPixels: colors[0], greenPixels: colors[1], bluePixels: colors[2]});
    report.glError = gl.getError();
    if (colors.some(n => !n) || !textPixels || !text?.length || report.glError) throw Error('Missing contour colors, labels, or valid WebGL output');
    const rotated = matrix.slice(), angle = Math.PI / 4;
    for (let column = 0; column < 4; column++) {
        const x = matrix[column * 4], y = matrix[column * 4 + 1];
        rotated[column * 4] = Math.cos(angle) * x - Math.sin(angle) * y;
        rotated[column * 4 + 1] = Math.sin(angle) * x + Math.cos(angle) * y;
    }
    draw(true, rotated);
    if (gl.getError()) throw Error('Rotated contour labels failed');
    report.rotatedLabelsRendered = true;
    draw();
    report.beforeRemoval = layers.map(layer => layer.getFrameDiagnostics());
    layers.forEach(layer => layer.onRemove()); report.afterRemoval = layers.map(layer => layer.getFrameDiagnostics());
    // Leave a separate drawing on the canvas for the screenshot even after
    // verifying owned resource cleanup; the preserved framebuffer remains.
})().catch(error => report.errors.push(`${error.message ?? error}\n${error.stack ?? ''}`)).finally(() => {report.done = true;});
