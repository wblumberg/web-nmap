import {SkewTGlyphs, skewTPoint} from '../../external/autumnplot-gl-extensions/src/SkewTGlyphs.js';
import {VerticalProfileGlyphs} from '../../external/autumnplot-gl-extensions/src/VerticalProfileGlyphs.js';
import {PieGlyphs} from '../../external/autumnplot-gl-extensions/src/PieGlyphs.js';
import {glyphResourceStats} from '../../external/autumnplot-gl-extensions/src/GlyphCollection.js';
import {MultiPlotLayer} from '../../external/autumnplot-gl-extensions/src/MultiPlotLayer.js';
import {syntheticGlyphRecords} from './synthetic.js';

const $ = id => document.getElementById(id);
const errors = [];
window.addEventListener('error', event => errors.push(event.message));
window.addEventListener('unhandledrejection', event => errors.push(String(event.reason)));
const map = new maplibregl.Map({container: 'map', style: '/styles/style.json', center: [-98, 38], zoom: 3.5,
    // TileJSON uses root-relative URLs. Workers need fully qualified requests.
    transformRequest: url => ({url: new URL(url, window.location.href).href}),
    canvasContextAttributes: {preserveDrawingBuffer: true}, attributionControl: true});
map.addControl(new maplibregl.NavigationControl(), 'bottom-right');
const layer = new MultiPlotLayer('prototype-glyphs');
let component = null, records = [], timer = null, selectedId = null, ready = false, generation = 0;
let latestFrame = null, frameCount = 0, frameMs = 0;
map.on('error', event => {errors.push(String(event.error)); console.error(event.error); $('status').textContent = `Map: ${event.error.message}`;});

function createComponent(data, detail = false) {
    const width = detail ? 280 : Number($('size').value);
    const options = {width_px: width, height_px: width * 1.4, minimum_spacing_px: Number($('spacing').value)};
    if ($('kind').value === 'skew') return new SkewTGlyphs(data, options);
    if ($('kind').value === 'pie') return new PieGlyphs(data, {...options, diameter_px: detail ? 240 : width,
        colors: ['#ff806d', '#56dfbc', '#8bbdff', '#dfb4ff']});
    if ($('kind').value === 'height') return new VerticalProfileGlyphs(data, {...options, coordinate: 'height',
        height_range_m: [0, 18000], height_reference: 'AGL', value_range: [0, 70],
        series: [{key: 'speed_ms', label: 'Wind speed', units: 'm/s', color: '#8bbdff'}]});
    return new VerticalProfileGlyphs(data, {...options, coordinate: 'pressure', pressure_range_hpa: [1050, 100], value_range: [-80, 40],
        series: [{key: 'temperature_c', label: 'Temperature', units: '°C', color: '#ff806d'},
            {key: 'dewpoint_c', label: 'Dewpoint', units: '°C', color: '#56dfbc'}]});
}

function updateLabels() {
    $('size-value').textContent = `${$('size').value} px`;
    $('spacing-value').textContent = Number($('spacing').value) ? `${$('spacing').value} px` : 'Allow overlap';
    $('frame-value').textContent = `${String($('frame').value).padStart(2, '0')}:00 UTC`;
    const kind = $('kind').value;
    $('legend').innerHTML = kind === 'pie' ? ['Category A', 'Category B', 'Category C', 'Category D'].map((name, i) =>
        `<div><span class="swatch" style="background:${['#ff806d', '#56dfbc', '#8bbdff', '#dfb4ff'][i]}"></span>${name}</div>`).join('')
        : kind === 'height' ? '<span class="swatch" style="background:#8bbdff"></span>Wind speed · m/s / height · m AGL'
        : '<div><span class="swatch" style="background:#ff806d"></span>Temperature · °C</div><div><span class="swatch" style="background:#56dfbc"></span>Dewpoint · °C</div><p>Pressure · hPa · logarithmic</p>';
}

async function rebuild() {
    updateLabels();
    if (!ready) return;
    const token = ++generation;
    if (!$('visible').checked) {
        component = null;
        for (const key of layer.getKeys()) await layer.removeField(key);
        $('status').textContent = 'Glyphs hidden';
        $('detail').hidden = true;
        return;
    }
    const nextRecords = syntheticGlyphRecords(Number($('frame').value), Number($('count').value));
    // Dateline examples explicitly exercise world wrapping on either side.
    if (map.getCenter().lng > 150 || map.getCenter().lng < -150) {
        nextRecords.forEach((r, i) => {r.coord = {lon: (i % 2 ? -179 : 179) + (i % 5 - 2) * 3, lat: 17 + Math.floor(i / 5) % 8 * 5};});
    }
    const next = createComponent(nextRecords);
    const entry = await layer.stageField(next);
    if (token !== generation) {layer.discardStaged(entry); return;}
    const key = `frame-${token}`;
    await layer.commitStaged(key, entry);
    if (token !== generation) {await layer.removeField(key); return;}
    layer.setActiveKey(key);
    const oldKeys = layer.getKeys().filter(value => value !== key);
    await Promise.all(oldKeys.map(value => layer.removeField(value)));
    component = next; records = nextRecords;
    $('status').textContent = 'Click a glyph · drag to pan · scroll to zoom';
    if (selectedId) showDetail(records.find(r => r.id === selectedId));
}

function showDetail(record) {
    if (!record) return;
    selectedId = record.id;
    $('detail').hidden = false;
    $('station').textContent = record.name;
    const chart = createComponent([record], true), w = chart.options.width_px, h = chart.options.height_px;
    const canvas = $('chart'), dpr = window.devicePixelRatio || 1;
    canvas.width = 360 * dpr; canvas.height = (h + 80) * dpr;
    const ctx = canvas.getContext('2d'); ctx.scale(dpr, dpr); ctx.translate(48, 18);
    const draw = vertices => {
        for (let i = 0; i < vertices.length; i += 21) {
            ctx.fillStyle = `rgba(${vertices[i + 2] * 255},${vertices[i + 3] * 255},${vertices[i + 4] * 255},${vertices[i + 5]})`;
            ctx.beginPath(); ctx.moveTo(vertices[i], vertices[i + 1]); ctx.lineTo(vertices[i + 7], vertices[i + 8]);
            ctx.lineTo(vertices[i + 14], vertices[i + 15]); ctx.closePath(); ctx.fill();
        }
    };
    ctx.save(); ctx.beginPath(); ctx.rect(0, 0, w, h); ctx.clip(); draw(chart.background); draw(chart.vertices); ctx.restore();
    ctx.fillStyle = '#c6d7eb'; ctx.font = '10px system-ui'; ctx.textAlign = 'right';
    const kind = $('kind').value;
    if (kind === 'skew' || kind === 'pressure') {
        for (const p of [1000, 850, 700, 500, 300, 200, 100]) {
            const y = h - h * Math.log(1050 / p) / Math.log(1050 / 100);
            ctx.fillText(String(p), -6, y + 3);
        }
        ctx.fillText('hPa', -6, -5);
        ctx.textAlign = 'center';
        const ticks = kind === 'skew' ? [-40, -20, 0, 20, 40] : [-80, -40, 0, 40];
        for (const t of ticks) {
            const x = kind === 'skew' ? skewTPoint(t, 1050, chart.options)[0] : (t + 80) / 120 * w;
            ctx.fillText(`${t}°`, x, h + 16);
        }
        ctx.fillText('Temperature / dewpoint · °C', w / 2, h + 36);
    } else if (kind === 'height') {
        for (const z of [0, 3000, 6000, 9000, 12000, 15000, 18000]) ctx.fillText(String(z), -6, h - z / 18000 * h + 3);
        ctx.fillText('m AGL', -6, -5); ctx.textAlign = 'center';
        for (const speed of [0, 20, 40, 60]) ctx.fillText(String(speed), speed / 70 * w, h + 16);
        ctx.fillText('Wind speed · m/s', w / 2, h + 36);
    } else {
        ctx.textAlign = 'left';
        const sum = record.values.reduce((a, b) => a + b, 0);
        record.values.forEach((value, i) => ctx.fillText(`Category ${'ABCD'[i]}: ${(100 * value / sum).toFixed(1)}%`, 0, h + 16 + i * 13));
    }
    $('metadata').textContent = [record.metadata.scenario, `Station: ${record.id}`, `Location: ${record.coord.lat.toFixed(2)}°, ${record.coord.lon.toFixed(2)}°`,
        `Source: ${record.metadata.source}`, `Valid: ${record.metadata.valid_time}`, `Cycle: ${record.metadata.cycle}`,
        `Forecast hour: ${record.metadata.forecast_hour} · Member: ${record.metadata.member}`,
        `Surface: ${record.surface_pressure_hpa} hPa`, kind === 'skew' ? 'Isobars and isotherms only; no parcel diagnostics.' : ''].filter(Boolean).join('\n');
}

map.on('load', async () => {
    map.setPaintProperty('background', 'background-color', '#0c1522');
    map.setPaintProperty('lands', 'fill-color', '#19283b');
    for (const [id, color, width] of [['coastline', '#7895b1', 1.2], ['countries', '#526d86', 1], ['states_provinces', '#3f5872', 0.8]]) {
        map.setPaintProperty(id, 'line-color', color); map.setPaintProperty(id, 'line-width', width);
    }
    map.setLayoutProperty('places', 'visibility', 'visible');
    map.setPaintProperty('places', 'text-opacity', 0.75);
    map.setPaintProperty('places', 'text-color', '#9bb0c9');
    map.addLayer(layer); ready = true;
    await rebuild();
});
map.on('click', event => {const record = component?.queryPoint(event.point)[0]; if (record) showDetail(record);});
map.on('mousemove', event => {map.getCanvas().style.cursor = component?.queryPoint(event.point).length ? 'pointer' : '';});
map.on('render', () => {
    const now = performance.now();
    if (latestFrame !== null) frameMs = now - latestFrame;
    latestFrame = now; frameCount++;
    const stats = component?.getDiagnostics();
    $('stats').textContent = stats ? `${stats.visible} visible / ${stats.records} stations · ${stats.drawCalls} draws\nGeometry ${stats.geometryMs.toFixed(1)} ms · setup ${stats.prepareMs.toFixed(1)} ms\nLayout ${stats.layoutMs.toFixed(1)} ms · render CPU ${(stats.renderMs ?? 0).toFixed(1)} ms\nGPU ${(stats.gpuBytes / 1024).toFixed(0)} KiB + shared ${(stats.shared.sharedBytes / 1024).toFixed(0)} KiB`
        : 'No resident glyph frame';
});
for (const id of ['kind', 'count', 'visible']) $(id).addEventListener('change', () => void rebuild());
for (const id of ['size', 'spacing', 'frame']) $(id).addEventListener('input', () => void rebuild());
$('projection').addEventListener('change', () => {map.setProjection({type: $('projection').value}); component?.invalidate();});
$('play').addEventListener('click', () => {
    if (timer) {clearInterval(timer); timer = null; $('play').textContent = 'Play'; return;}
    $('play').textContent = 'Pause';
    timer = setInterval(() => {$('frame').value = (Number($('frame').value) + 1) % 12; void rebuild();}, 750);
});
$('close').addEventListener('click', () => {$('detail').hidden = true; selectedId = null;});
$('reset').addEventListener('click', () => {map.jumpTo({center: [-98, 38], zoom: 3.5, bearing: 0, pitch: 0}); void rebuild();});
$('tilt').addEventListener('click', () => map.easeTo({bearing: map.getBearing() + 45, pitch: map.getPitch() ? 0 : 55}));
$('world').addEventListener('click', () => {map.jumpTo({center: [180, 35], zoom: 2.5, bearing: 0, pitch: 0}); void rebuild();});
window.addEventListener('pagehide', () => {clearInterval(timer); map.remove();});
// Read-only diagnostics plus controls for repeatable browser checks.
window.glyphPrototype = {map, layer, rebuild, syntheticGlyphRecords, get component() {return component;},
    report: () => ({ready, errors, frameCount, frameMs, diagnostics: component?.getDiagnostics(),
        resources: glyphResourceStats(map.painter.context.gl), frames: layer.getKeys().length, dpr: devicePixelRatio})};
updateLabels();
