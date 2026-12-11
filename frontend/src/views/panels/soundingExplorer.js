import * as d3 from 'd3';
import {MS_TO_KT, interpolateProfileWind, normalizeProfileAltitudeKm} from '../../domain/vadWinds.js';

let map = null;
let panel = null;
let popupWindowRef = null;
let getProfilesAtFrame = null;
let requestSerial = 0;

const DEFAULT_WINDOW_HOURS = 9;
const WINDOW_OPTIONS = [3, 6, 9, 12];
const HEIGHT_LEVELS_KM = [0, 0.5, 1, 1.5, 2, 2.5, 3, 4, 5, 6, 7, 8, 9, 10];
const TREND_KEYS = [
    'vad_bulk_shear_0_1km_agl',
    'vad_bulk_shear_0_3km_agl',
    'vad_bulk_shear_0_6km_agl',
    'vad_mean_wind_0_1km_agl',
    'vad_mean_wind_0_3km_agl',
];
const TREND_META = {
    vad_bulk_shear_0_1km_agl: {label: '0-1 km shear', color: '#f87171', units: 'kt'},
    vad_bulk_shear_0_3km_agl: {label: '0-3 km shear', color: '#f59e0b', units: 'kt'},
    vad_bulk_shear_0_6km_agl: {label: '0-6 km shear', color: '#34d399', units: 'kt'},
    vad_mean_wind_0_1km_agl: {label: '0-1 km mean wind', color: '#60a5fa', units: 'kt'},
    vad_mean_wind_0_3km_agl: {label: '0-3 km mean wind', color: '#a78bfa', units: 'kt'},
};

const state = {
    sourceId: 'VAD_PROFILE',
    stationId: null,
    stationElevationM: null,
    history: [],
    activeIndex: -1,
    windowHours: DEFAULT_WINDOW_HOURS,
    heightMode: 'AGL',
    diagnosticsCatalog: [],
    diagnosticsPlanned: [],
    detached: false,
};

function ensureStylesheet() {
    const id = 'sounding-explorer-styles';
    let link = document.querySelector(`link#${id}`);
    if (!link) {
        link = document.createElement('link');
        link.id = id;
        link.rel = 'stylesheet';
        link.href = '/styles/soundingExplorer.css?v=20261211b';
        document.head.appendChild(link);
    }
}

function applyPanelFallbacks() {
    if (!panel) return;
    panel.style.position = 'fixed';
    panel.style.zIndex = '721';
    panel.style.right = '12px';
    panel.style.top = '52px';
    panel.style.width = panel.classList.contains('expanded')
        ? 'min(1080px, calc(100vw - 24px))'
        : 'min(520px, calc(100vw - 24px))';
    panel.style.maxHeight = 'calc(100vh - 64px)';
    panel.style.display = panel.hidden ? 'none' : 'flex';
    panel.style.flexDirection = 'column';
    panel.style.overflow = 'hidden';
    panel.style.background = '#111126';
    panel.style.border = '1px solid #41416c';
    panel.style.boxShadow = '0 8px 30px rgba(0,0,0,.65)';
    panel.style.color = '#ececf7';
}

export function finiteNumber(value) {
    return typeof value === 'number' && Number.isFinite(value);
}

export function haversineKm(a, b) {
    const radians = degrees => degrees * Math.PI / 180;
    const lat1 = radians(a.lat);
    const lat2 = radians(b.lat);
    const dLat = lat2 - lat1;
    const dLon = radians(b.lon - a.lon);
    const value = Math.sin(dLat / 2) ** 2
        + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
    return 6371 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(Math.max(0, 1 - value)));
}

function esc(value) {
    return String(value ?? '')
        .replaceAll('&', '&amp;').replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;').replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
}

function stationName(item) {
    return item?.data?.station_id || item?.station_id || 'Unknown station';
}

function parseIso(value) {
    if (!value) return null;
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function formatUtc(value) {
    if (!value) return 'Unknown';
    return String(value).replace('T', ' ').replace(/Z$/, ' UTC');
}

function getProfileVars(item) {
    return item?.data?.profile?.variables || item?.profile?.variables || {};
}

function getVerticalProfile(item) {
    return item?.data?.vertical_profile || item?.vertical_profile || null;
}

function speedColor(speedKt) {
    if (!finiteNumber(speedKt)) return 'rgba(0,0,0,0)';
    if (speedKt < 10) return '#2b4d7f';
    if (speedKt < 20) return '#2f7fb2';
    if (speedKt < 30) return '#2b9f82';
    if (speedKt < 40) return '#79b645';
    if (speedKt < 50) return '#d9ac2d';
    if (speedKt < 60) return '#da7f2a';
    return '#ce4d3e';
}

function diagValueKt(item, name) {
    const vertical = getVerticalProfile(item);
    const sets = vertical?.diagnostic_sets || item?.data?.diagnostic_sets || [];
    const match = sets.find(entry => entry?.name === name);
    if (!match || match.status !== 'ok') return null;
    const speed = match?.result?.speed;
    return finiteNumber(speed) ? speed * MS_TO_KT : null;
}

function diagStatus(item, name) {
    const vertical = getVerticalProfile(item);
    const sets = vertical?.diagnostic_sets || item?.data?.diagnostic_sets || [];
    const match = sets.find(entry => entry?.name === name);
    return String(match?.status || 'missing');
}

function trendValueKt(item, key) {
    return diagValueKt(item, key);
}

function activeItem() {
    if (state.activeIndex < 0 || state.activeIndex >= state.history.length) return null;
    return state.history[state.activeIndex];
}

function toHistoryItemFromObs(obs) {
    return {
        coord: obs.coord || {lon: null, lat: null},
        valid_time: obs.valid_time || obs?.data?.valid_time || null,
        data: {...(obs.data || {})},
    };
}

function toHistoryItemFromFeature(feature) {
    const properties = feature?.properties || {};
    const coordinates = feature?.geometry?.coordinates || [null, null];
    return {
        coord: {lon: coordinates[0], lat: coordinates[1]},
        valid_time: properties.valid_time || null,
        data: {...properties},
    };
}

function ensureCurrentInHistory(current) {
    if (!current) return;
    const currentTime = current.valid_time || current?.data?.valid_time;
    if (!currentTime) return;
    const exists = state.history.some(item => item.valid_time === currentTime);
    if (!exists) state.history.push(toHistoryItemFromObs(current));
}

function sortHistoryAscending() {
    state.history.sort((a, b) => {
        const at = parseIso(a.valid_time)?.getTime() ?? -Infinity;
        const bt = parseIso(b.valid_time)?.getTime() ?? -Infinity;
        return at - bt;
    });
}

function renderEmpty(message = 'Click a VAD station on the map.') {
    const body = panel?.querySelector('[data-field="body"]');
    const html = `
        <div class="se-empty">
            <strong>No profile selected</strong>
            <span>${esc(message)}</span>
        </div>`;
    if (body) body.innerHTML = html;
    if (popupWindowRef && !popupWindowRef.closed) {
        const popupBody = popupWindowRef.document.querySelector('[data-popup-body="true"]')
            || popupWindowRef.document.querySelector('[data-field="body"]');
        if (popupBody) popupBody.innerHTML = html;
    }
}

function renderToTargets(html) {
    const body = panel?.querySelector('[data-field="body"]');
    if (body) body.innerHTML = html;
    if (popupWindowRef && !popupWindowRef.closed) {
        const popupBody = popupWindowRef.document.querySelector('[data-popup-body="true"]')
            || popupWindowRef.document.querySelector('[data-field="body"]');
        if (popupBody) popupBody.innerHTML = html;
    }
}

function ensurePopupWindow() {
    if (popupWindowRef && !popupWindowRef.closed) return popupWindowRef;
        const popup = window.open('', 'webnmap-sounding-explorer', 'popup=yes,width=1680,height=980,resizable=yes,scrollbars=yes');
    if (!popup) return null;
    popupWindowRef = popup;
    popup.document.title = 'Sounding Explorer';
    popup.document.body.innerHTML = `
        <main class="se-popout-root">
            <aside id="sounding-explorer" class="se-panel se-popout-panel" aria-hidden="false">
                <header class="se-popout-header">
                    <div><strong>SOUNDING EXPLORER</strong><span data-field="status">Detached window mode</span></div>
                </header>
                <div data-field="body" data-popup-body="true"></div>
            </aside>
        </main>`;
    const base = document.querySelector('base')?.href || window.location.origin;
    popup.document.documentElement.style.fontFamily = getComputedStyle(document.body).fontFamily || 'monospace';
    popup.document.body.style.margin = '0';
    popup.document.body.style.fontFamily = getComputedStyle(document.body).fontFamily || 'monospace';
    const appCss = popup.document.createElement('link');
    appCss.rel = 'stylesheet';
    appCss.href = new URL('/styles/app.css?v=20261211', base).href;
    popup.document.head.appendChild(appCss);
    const css = popup.document.createElement('link');
    css.rel = 'stylesheet';
    css.href = new URL('/styles/soundingExplorer.css?v=20261211b', base).href;
    popup.document.head.appendChild(css);
    popup.document.addEventListener('click', onBodyClick);
    popup.document.addEventListener('keydown', onProfileKeydown);
    popup.addEventListener('beforeunload', () => {
        state.detached = false;
        popupWindowRef = null;
    });
    return popupWindowRef;
}

function toggleDetachMode() {
    if (!state.detached) {
        const popup = ensurePopupWindow();
        if (!popup) return;
        state.detached = true;
        panel.hidden = true;
        panel.classList.add('hidden');
        panel.setAttribute('aria-hidden', 'true');
        renderSelection();
        return;
    }
    state.detached = false;
    if (popupWindowRef && !popupWindowRef.closed) popupWindowRef.close();
    popupWindowRef = null;
    open();
    renderSelection();
}

function hodographSvg(item) {
    const vars = getProfileVars(item);
    const heights = normalizeProfileAltitudeKm(vars.altitude);
    const uValues = vars.u_wind?.values || [];
    const vValues = vars.v_wind?.values || [];
    const n = Math.min(heights.length, uValues.length, vValues.length);
    let validCount = 0;
    for (let i = 0; i < n; i++) {
        const u = uValues[i];
        const v = vValues[i];
        const z = heights[i];
        if (finiteNumber(u) && finiteNumber(v) && finiteNumber(z)) validCount += 1;
    }
    if (validCount < 2) return '<div class="se-empty"><span>Insufficient valid wind samples.</span></div>';
    return '<div class="se-d3-chart" data-se-chart="hodograph" role="img" aria-label="VAD hodograph"></div>';
}

function trendSeries(key) {
    return state.history.map((item, index) => ({
        index,
        time: item.valid_time,
        value: trendValueKt(item, key),
    }));
}

function trendSvg() {
    return `<div class="se-trend-wrap">
        <div class="se-d3-chart" data-se-chart="trend" role="img" aria-label="9-hour VAD diagnostics trends"></div>
        <div class="se-legend">${TREND_KEYS.map(key => `<span><i style="background:${TREND_META[key].color}"></i>${TREND_META[key].label}</span>`).join('')}</div>
    </div>`;
}

function crossSectionMatrix() {
    const matrix = [];
    for (const zKm of HEIGHT_LEVELS_KM) {
        const row = [];
        for (const item of state.history) {
            const stationElevKm = finiteNumber(item?.data?.station_elevation_m)
                ? item.data.station_elevation_m / 1000 : null;
            const targetKmMsl = state.heightMode === 'MSL'
                ? zKm
                : finiteNumber(stationElevKm) ? stationElevKm + zKm : null;
            if (!finiteNumber(targetKmMsl)) {
                row.push({speedKt: null, dir: null});
                continue;
            }
            const [u, v] = interpolateProfileWind(getProfileVars(item), targetKmMsl);
            if (!finiteNumber(u) || !finiteNumber(v)) {
                row.push({speedKt: null, dir: null});
                continue;
            }
            const speedKt = Math.hypot(u, v) * MS_TO_KT;
            const dir = (Math.atan2(-u, -v) * 180 / Math.PI + 360) % 360;
            row.push({speedKt, dir});
        }
        matrix.push(row);
    }
    return matrix;
}

function windBarbSvg(cx, cy, speedKt, dirDeg, len = 18) {
    if (!finiteNumber(speedKt) || !finiteNumber(dirDeg)) return '';
    const calm = 2.5;
    if (speedKt < calm) {
        return `<g transform="translate(${cx},${cy})"><circle r="4" class="se-barb-calm"/></g>`;
    }

    const rounded = Math.max(0, Math.round(speedKt / 5) * 5);
    let remaining = rounded;
    const pennants = Math.floor(remaining / 50);
    remaining -= pennants * 50;
    const fullBarbs = Math.floor(remaining / 10);
    remaining -= fullBarbs * 10;
    const halfBarb = remaining >= 5 ? 1 : 0;

    const step = Math.max(3.2, len * 0.16);
    const gap = Math.max(1.8, len * 0.07);
    const barbLen = Math.max(7, len * 0.48);
    const pennantLen = barbLen;
    const barbDrop = barbLen * Math.cos(55 * Math.PI / 180);

    let markup = `<g transform="translate(${cx},${cy}) rotate(${dirDeg})">`
        + `<circle r="1.7" class="se-barb-dot"/>`
        + `<line x1="0" y1="0" x2="0" y2="-${len}" class="se-barb-staff-under"/>`
        + `<line x1="0" y1="0" x2="0" y2="-${len}" class="se-barb-staff"/>`;

    let y = -len;
    for (let i = 0; i < pennants; i++) {
        const yBase = y + step;
        markup += `<path d="M0,${y.toFixed(1)} L0,${yBase.toFixed(1)} L${pennantLen.toFixed(1)},${((y + yBase) / 2).toFixed(1)} Z" class="se-barb-flag-under"/>`
            + `<path d="M0,${y.toFixed(1)} L0,${yBase.toFixed(1)} L${pennantLen.toFixed(1)},${((y + yBase) / 2).toFixed(1)} Z" class="se-barb-flag"/>`;
        y += step + gap;
    }
    for (let i = 0; i < fullBarbs; i++) {
        markup += `<line x1="0" y1="${y.toFixed(1)}" x2="${barbLen.toFixed(1)}" y2="${(y - barbDrop).toFixed(1)}" class="se-barb-feather-under"/>`
            + `<line x1="0" y1="${y.toFixed(1)}" x2="${barbLen.toFixed(1)}" y2="${(y - barbDrop).toFixed(1)}" class="se-barb-feather"/>`;
        y += step + gap;
    }
    if (halfBarb) {
        markup += `<line x1="0" y1="${y.toFixed(1)}" x2="${(barbLen * 0.5).toFixed(1)}" y2="${(y - barbDrop * 0.5).toFixed(1)}" class="se-barb-feather-under"/>`
            + `<line x1="0" y1="${y.toFixed(1)}" x2="${(barbLen * 0.5).toFixed(1)}" y2="${(y - barbDrop * 0.5).toFixed(1)}" class="se-barb-feather"/>`;
    }
    return `${markup}</g>`;
}

function drawWindBarbD3(d3, group, cx, cy, speedKt, dirDeg, len = 25) {
    if (!finiteNumber(speedKt) || !finiteNumber(dirDeg)) return;
    const calm = 2.5;
    const barb = group.append('g').attr('transform', `translate(${cx},${cy}) rotate(${dirDeg})`);

    if (speedKt < calm) {
        barb.append('circle').attr('r', 4).attr('class', 'se-barb-calm');
        return;
    }

    const rounded = Math.max(0, Math.round(speedKt / 5) * 5);
    let remaining = rounded;
    const pennants = Math.floor(remaining / 50);
    remaining -= pennants * 50;
    const fullBarbs = Math.floor(remaining / 10);
    remaining -= fullBarbs * 10;
    const halfBarb = remaining >= 5 ? 1 : 0;

    const step = Math.max(1.5, len * 0.16);
    const gap = Math.max(0.6, len * 0.07);
    const barbLen = Math.max(5, len * 0.48);
    const barbDrop = barbLen * Math.cos(55 * Math.PI / 180);

    barb.append('circle').attr('r', 1.7).attr('class', 'se-barb-dot');
    barb.append('line').attr('x1', 0).attr('y1', 0).attr('x2', 0).attr('y2', -len).attr('class', 'se-barb-staff-under');
    barb.append('line').attr('x1', 0).attr('y1', 0).attr('x2', 0).attr('y2', -len).attr('class', 'se-barb-staff');

    let y = -len;
    for (let i = 0; i < pennants; i++) {
        const yBase = y + step;
        const points = `0,${y} 0,${yBase} ${barbLen},${(y + yBase) / 2}`;
        barb.append('polygon').attr('points', points).attr('class', 'se-barb-flag-under');
        barb.append('polygon').attr('points', points).attr('class', 'se-barb-flag');
        y += step + gap;
    }
    for (let i = 0; i < fullBarbs; i++) {
        barb.append('line').attr('x1', 0).attr('y1', y).attr('x2', barbLen).attr('y2', y - barbDrop).attr('class', 'se-barb-feather-under');
        barb.append('line').attr('x1', 0).attr('y1', y).attr('x2', barbLen).attr('y2', y - barbDrop).attr('class', 'se-barb-feather');
        y += step + gap;
    }
    if (halfBarb) {
        barb.append('line').attr('x1', 0).attr('y1', y).attr('x2', barbLen * 0.5).attr('y2', y - barbDrop * 0.5).attr('class', 'se-barb-feather-under');
        barb.append('line').attr('x1', 0).attr('y1', y).attr('x2', barbLen * 0.5).attr('y2', y - barbDrop * 0.5).attr('class', 'se-barb-feather');
    }
}

function timeHeightSvg() {
    const barbLegend = `<svg class="se-barb-legend" viewBox="0 0 260 42" role="img" aria-label="Wind barb legend">
        ${windBarbSvg(24, 24, 10, 0, 16)}<text x="38" y="28" class="se-axis-label">10 kt</text>
        ${windBarbSvg(96, 24, 25, 0, 16)}<text x="110" y="28" class="se-axis-label">25 kt</text>
        ${windBarbSvg(172, 24, 50, 0, 16)}<text x="186" y="28" class="se-axis-label">50 kt</text>
    </svg>`;

    return `<div class="se-cross-wrap">
        <div class="se-d3-chart" data-se-chart="timeheight" role="img" aria-label="Time-height wind evolution"></div>
        <div class="se-legend se-speed-legend">
            <span><i style="background:#2b4d7f"></i>&lt;10</span>
            <span><i style="background:#2f7fb2"></i>10-20</span>
            <span><i style="background:#2b9f82"></i>20-30</span>
            <span><i style="background:#79b645"></i>30-40</span>
            <span><i style="background:#d9ac2d"></i>40-50</span>
            <span><i style="background:#da7f2a"></i>50-60</span>
            <span><i style="background:#ce4d3e"></i>60+</span>
        </div>
        <div class="se-barb-note">${barbLegend}<span>kt</span></div>
    </div>`;
}

function drawTrendChartD3(d3, host) {
        const width = Math.max(320, Math.min(820, host.clientWidth || 780));
    const height = 260;
    const m = {left: 52, right: 12, top: 10, bottom: 52};
    const innerW = width - m.left - m.right;
    const innerH = height - m.top - m.bottom;
    const dataTimes = state.history
        .map((item, index) => ({index, time: parseIso(item.valid_time)}))
        .filter(item => item.time);
    if (!dataTimes.length) {
        host.innerHTML = '<div class="se-status">No trend samples</div>';
        return;
    }
    const x = d3.scaleTime()
        .domain(d3.extent(dataTimes, item => item.time))
        .range([m.left, m.left + innerW]);
    const values = TREND_KEYS.flatMap(key => trendSeries(key).map(point => point.value).filter(finiteNumber));
    const yTop = Math.max(20, Math.ceil((values.length ? d3.max(values) : 60) / 10) * 10);
    const y = d3.scaleLinear().domain([0, yTop]).range([m.top + innerH, m.top]);

    const svg = d3.select(host).append('svg')
        .attr('class', 'se-trend')
        .attr('viewBox', `0 0 ${width} ${height}`)
        .attr('preserveAspectRatio', 'xMidYMin meet');

    y.ticks(Math.min(7, yTop / 10 + 1)).forEach(tick => {
        svg.append('line').attr('x1', m.left).attr('x2', width - m.right)
            .attr('y1', y(tick)).attr('y2', y(tick)).attr('class', 'se-grid');
        svg.append('text').attr('x', m.left - 6).attr('y', y(tick) + 4)
            .attr('class', 'se-axis-label se-axis-label-right').text(tick);
    });

    const hourTicks = d3.timeHour.range(d3.timeHour.floor(x.domain()[0]), d3.timeHour.offset(d3.timeHour.ceil(x.domain()[1]), 1));
    hourTicks.forEach(time => {
        svg.append('line').attr('x1', x(time)).attr('x2', x(time))
            .attr('y1', m.top).attr('y2', height - m.bottom)
            .attr('class', 'se-grid se-grid-hour');
        svg.append('text').attr('x', x(time)).attr('y', height - 38)
            .attr('class', 'se-axis-label').attr('text-anchor', 'middle')
            .text(time.toISOString().slice(11, 16));
    });

    const trendArea = d3.area()
        .x(point => x(point.time))
        .y0(y(0))
        .y1(point => y(point.value));
    const line = d3.line()
        .curve(d3.curveCatmullRom.alpha(0.35))
        .x(point => x(point.time))
        .y(point => y(point.value));
    TREND_KEYS.forEach(key => {
        const points = trendSeries(key)
            .map(point => ({
                time: parseIso(point.time),
                value: point.value,
            }))
            .filter(point => point.time && finiteNumber(point.value));
        if (points.length < 2) return;
        svg.append('path')
            .datum(points)
            .attr('d', trendArea)
            .attr('class', 'se-trend-area')
            .attr('fill', TREND_META[key].color)
            .attr('opacity', 0.06);
        svg.append('path')
            .datum(points)
            .attr('d', line)
            .attr('class', 'se-trend-path')
            .attr('stroke', TREND_META[key].color);

        const latest = points[points.length - 1];
        svg.append('circle')
            .attr('cx', x(latest.time))
            .attr('cy', y(latest.value))
            .attr('r', 2.8)
            .attr('fill', TREND_META[key].color)
            .attr('class', 'se-trend-node');
    });

    const activeTime = parseIso(state.history[state.activeIndex]?.valid_time);
    if (activeTime) {
        svg.append('line').attr('x1', x(activeTime)).attr('x2', x(activeTime))
            .attr('y1', m.top).attr('y2', height - m.bottom)
            .attr('class', 'se-cursor');
    }

    svg.selectAll('.se-time-pick')
        .data(dataTimes)
        .enter()
        .append('circle')
        .attr('cx', item => x(item.time))
        .attr('cy', height - m.bottom + 12)
        .attr('r', item => item.index === state.activeIndex ? 5 : 3)
        .attr('class', item => `se-time-pick ${item.index === state.activeIndex ? 'active' : ''}`)
        .on('click', (_event, item) => setActiveIndex(item.index));
}

function drawTimeHeightChartD3(d3, host) {
    const width = 1120;
    const height = 360;
    const m = {left: 66, right: 14, top: 10, bottom: 58};
    const innerW = width - m.left - m.right;
    const innerH = height - m.top - m.bottom;
    const rows = HEIGHT_LEVELS_KM.length;
    const cols = Math.max(1, state.history.length);
    const matrix = crossSectionMatrix();
    const displayLevels = HEIGHT_LEVELS_KM.slice().sort((a, b) => b - a);
    const rowByLevel = new Map(HEIGHT_LEVELS_KM.map((zKm, idx) => [zKm, idx]));
    const xBand = d3.scaleBand().domain(d3.range(cols)).range([m.left, m.left + innerW]).paddingInner(0);
    const yBand = d3.scaleBand().domain(displayLevels.map(String)).range([m.top, m.top + innerH]).paddingInner(0);

    const svg = d3.select(host).append('svg')
        .attr('class', 'se-cross')
        .attr('viewBox', `0 0 ${width} ${height}`)
        .attr('preserveAspectRatio', 'xMidYMin meet');

    for (let r = 0; r < rows; r++) {
        const zKm = displayLevels[r];
        const sourceRow = rowByLevel.get(zKm);
        const y = yBand(String(zKm));
        for (let c = 0; c < cols; c++) {
            const x = xBand(c);
            const cell = matrix[sourceRow]?.[c] || {speedKt: null, dir: null};
            svg.append('rect')
                .attr('x', x)
                .attr('y', y)
                .attr('width', xBand.bandwidth() + 0.2)
                .attr('height', yBand.bandwidth() + 0.2)
                .attr('fill', speedColor(cell.speedKt))
                .attr('class', 'se-cell')
                .on('click', () => setActiveIndex(c));
        }
    }

    // Draw all barbs in a final pass so no later wind-speed block can cover them.
    for (let r = 0; r < rows; r++) {
        const zKm = displayLevels[r];
        const sourceRow = rowByLevel.get(zKm);
        const y = yBand(String(zKm));
        for (let c = 0; c < cols; c++) {
            const x = xBand(c);
            const cell = matrix[sourceRow]?.[c] || {speedKt: null, dir: null};
            if (finiteNumber(cell.speedKt)) {
                drawWindBarbD3(
                    d3,
                    svg,
                    x + xBand.bandwidth() * 0.5,
                    y + yBand.bandwidth() * 0.52,
                    cell.speedKt,
                    cell.dir,
                    Math.max(12, Math.min(22, xBand.bandwidth() * 0.66)) + 5,
                );
            }
        }
    }

    if (state.activeIndex >= 0) {
        svg.append('rect')
            .attr('x', xBand(state.activeIndex))
            .attr('y', m.top)
            .attr('width', xBand.bandwidth())
            .attr('height', innerH)
            .attr('class', 'se-column-cursor');
    }

    displayLevels.forEach(zKm => {
        const y = yBand(String(zKm)) + yBand.bandwidth() * 0.65;
        svg.append('text')
            .attr('x', m.left - 6)
            .attr('y', y)
            .attr('class', 'se-axis-label se-axis-label-right')
            .text(zKm.toFixed(1));
    });

    const labelStep = Math.max(1, Math.ceil(state.history.length / 14));
    state.history.forEach((item, col) => {
        const isEdge = col === 0 || col === state.history.length - 1;
        if (!isEdge && (col % labelStep !== 0)) return;
        const x = xBand(col) + xBand.bandwidth() * 0.5;
        const label = parseIso(item.valid_time)?.toISOString().slice(11, 16) || '??:??';
        const anchor = col === 0 ? 'start' : col === state.history.length - 1 ? 'end' : 'middle';
        svg.append('line')
            .attr('x1', x).attr('x2', x)
            .attr('y1', m.top + innerH).attr('y2', m.top + innerH + 4)
            .attr('class', 'se-grid');
        svg.append('text')
            .attr('x', x).attr('y', height - 38)
            .attr('text-anchor', anchor)
            .attr('class', 'se-axis-label se-time-label')
            .text(label);
    });

    svg.append('text').attr('x', m.left).attr('y', m.top - 2)
        .attr('class', 'se-axis-label')
        .text(`Height ${state.heightMode} (km)`);
    svg.append('text').attr('x', width - m.right).attr('y', height - 8)
        .attr('class', 'se-axis-label')
        .attr('text-anchor', 'end')
        .text('Obs time (HH:MM UTC)');
}

function drawHodographD3(d3, host) {
    const item = activeItem();
    if (!item) {
        host.innerHTML = '<div class="se-empty"><span>No active profile.</span></div>';
        return;
    }
    const vars = getProfileVars(item);
    const heights = normalizeProfileAltitudeKm(vars.altitude);
    const uValues = vars.u_wind?.values || [];
    const vValues = vars.v_wind?.values || [];
    const points = [];
    for (let i = 0; i < Math.min(heights.length, uValues.length, vValues.length); i++) {
        const u = uValues[i];
        const v = vValues[i];
        const z = heights[i];
        if (!finiteNumber(u) || !finiteNumber(v) || !finiteNumber(z)) continue;
        points.push({u, v, z});
    }
    if (points.length < 2) {
        host.innerHTML = '<div class="se-empty"><span>Insufficient valid wind samples.</span></div>';
        return;
    }

    const size = 300;
    const m = 30;
    const center = size / 2;
    const maxComponent = Math.max(20, ...points.flatMap(point => [Math.abs(point.u), Math.abs(point.v)]));
    const limit = Math.ceil((maxComponent * 1.25) / 10) * 10;
    const scale = d3.scaleLinear().domain([-limit, limit]).range([m, size - m]);

    const svg = d3.select(host).append('svg')
        .attr('class', 'se-hodograph')
        .attr('viewBox', `0 0 ${size} ${size}`)
        .attr('preserveAspectRatio', 'xMidYMin meet');

    [10, 20, 30, 40, 50, 60].filter(ring => ring <= limit).forEach(ring => {
        svg.append('circle')
            .attr('cx', center)
            .attr('cy', center)
            .attr('r', Math.abs(scale(ring) - scale(0)))
            .attr('class', 'se-ring');
    });
    svg.append('line').attr('x1', m).attr('x2', size - m).attr('y1', center).attr('y2', center).attr('class', 'se-axis');
    svg.append('line').attr('x1', center).attr('x2', center).attr('y1', m).attr('y2', size - m).attr('class', 'se-axis');

    const line = d3.line()
        .curve(d3.curveCatmullRom.alpha(0.25))
        .x(point => scale(point.u))
        .y(point => scale(-point.v));

    const segColor = d3.scaleSequential(d3.interpolateTurbo)
        .domain(d3.extent(points, point => point.z));

    svg.selectAll('.se-hodo-segment')
        .data(points.slice(1))
        .enter()
        .append('line')
        .attr('x1', (_point, idx) => scale(points[idx].u))
        .attr('y1', (_point, idx) => scale(-points[idx].v))
        .attr('x2', point => scale(point.u))
        .attr('y2', point => scale(-point.v))
        .attr('stroke', point => segColor(point.z))
        .attr('stroke-width', 2.6)
        .attr('stroke-linecap', 'round')
        .attr('class', 'se-hodo-segment');

    svg.append('path')
        .datum(points)
        .attr('d', line)
        .attr('class', 'se-hodograph-path se-hodograph-outline');

    svg.selectAll('.se-hodo-point')
        .data(points)
        .enter()
        .append('circle')
        .attr('cx', point => scale(point.u))
        .attr('cy', point => scale(-point.v))
        .attr('r', 3)
        .attr('fill', (_point, idx) => idx === 0 ? '#70ffe6' : idx === points.length - 1 ? '#a78bfa' : '#67b7ff')
        .append('title')
        .text(point => `${point.z.toFixed(2)} km MSL`);

    svg.append('text').attr('x', center).attr('y', 18).attr('class', 'se-label').text('N');
    svg.append('text').attr('x', size - 20).attr('y', center - 5).attr('class', 'se-label').text('E');

    const labelLevels = [1, 2, 3, 6, 9, 12];
    for (const targetLevel of labelLevels) {
        let nearest = null;
        let nearestDelta = Infinity;
        for (const point of points) {
            const delta = Math.abs(point.z - targetLevel);
            if (delta < nearestDelta) {
                nearestDelta = delta;
                nearest = point;
            }
        }
        if (!nearest || nearestDelta > 1.5) continue;
        svg.append('text')
            .attr('x', scale(nearest.u) + 5)
            .attr('y', scale(-nearest.v) - 5)
            .attr('class', 'se-hodo-level')
            .text(`${targetLevel}`);
    }
}

function drawProfileChangeChartD3(d3, host) {
    const indices = profileWindowIndices(2)
        .filter(index => index >= 0 && index < state.history.length);
    const colorByAge = ['#64748b', '#93c5fd', '#f8fafc'];
    const lines = indices.map((idx, i) => ({
        points: profileLine(state.history[idx]),
        color: colorByAge[colorByAge.length - indices.length + i],
    }));
    const validLines = lines.filter(line => line.points.length >= 2);
    if (!validLines.length) {
        host.innerHTML = '<div class="se-empty"><span>Insufficient profile history for overlay.</span></div>';
        return;
    }

    const width = 260;
    const height = 260;
    const m = {left: 42, right: 12, top: 10, bottom: 28};
    const innerW = width - m.left - m.right;
    const innerH = height - m.top - m.bottom;
    const maxSpeed = Math.max(40, ...validLines.flatMap(line => line.points.map(point => point.speed)));
    const speedTop = Math.ceil(maxSpeed / 10) * 10;
    const x = d3.scaleLinear().domain([0, speedTop]).range([m.left, m.left + innerW]);
    const y = d3.scaleLinear().domain([0, 6]).range([m.top + innerH, m.top]);

    const svg = d3.select(host).append('svg')
        .attr('class', 'se-profile')
        .attr('viewBox', `0 0 ${width} ${height}`)
        .attr('preserveAspectRatio', 'xMidYMin meet');

    const xTicks = d3.range(0, speedTop + 1, 10);
    xTicks.forEach(tick => {
        const tx = x(tick);
        svg.append('line')
            .attr('x1', tx)
            .attr('x2', tx)
            .attr('y1', m.top)
            .attr('y2', m.top + innerH)
            .attr('class', 'se-grid se-grid-hour');
        svg.append('text')
            .attr('x', tx)
            .attr('y', m.top + innerH + 14)
            .attr('text-anchor', 'middle')
            .attr('class', 'se-axis-label se-profile-tick')
            .text(tick);
    });

    const yTicks = d3.range(0, 7, 1);
    yTicks.forEach(tick => {
        const ty = y(tick);
        svg.append('line')
            .attr('x1', m.left)
            .attr('x2', m.left + innerW)
            .attr('y1', ty)
            .attr('y2', ty)
            .attr('class', 'se-grid');
        svg.append('text')
            .attr('x', m.left - 6)
            .attr('y', ty + 3)
            .attr('text-anchor', 'end')
            .attr('class', 'se-axis-label se-profile-tick')
            .text(tick);
    });

    svg.append('line').attr('x1', m.left).attr('x2', m.left).attr('y1', m.top).attr('y2', m.top + innerH).attr('class', 'se-axis');
    svg.append('line').attr('x1', m.left).attr('x2', m.left + innerW).attr('y1', m.top + innerH).attr('y2', m.top + innerH).attr('class', 'se-axis');

    const line = d3.line()
        .curve(d3.curveMonotoneY)
        .x(point => x(point.speed))
        .y(point => y(point.z));
    validLines.forEach(item => {
        svg.append('path')
            .datum(item.points)
            .attr('d', line)
            .attr('class', 'se-profile-path')
            .attr('stroke', item.color);
    });

    svg.append('text').attr('x', m.left).attr('y', m.top - 2).attr('class', 'se-axis-label').text(`Height ${state.heightMode} (km)`);
    svg.append('text').attr('x', width - m.right).attr('y', height - 6).attr('class', 'se-axis-label').attr('text-anchor', 'end').text('Wind speed (kt)');
}

function renderD3Charts() {
    const roots = [];
    if (panel) roots.push(panel);
    if (popupWindowRef && !popupWindowRef.closed) roots.push(popupWindowRef.document);
    for (const root of roots) {
        const trendHost = root.querySelector('[data-se-chart="trend"]');
        if (trendHost) {
            trendHost.innerHTML = '';
            drawTrendChartD3(d3, trendHost);
        }
        const timeHost = root.querySelector('[data-se-chart="timeheight"]');
        if (timeHost) {
            timeHost.innerHTML = '';
            drawTimeHeightChartD3(d3, timeHost);
        }
        const hodoHost = root.querySelector('[data-se-chart="hodograph"]');
        if (hodoHost) {
            hodoHost.innerHTML = '';
            drawHodographD3(d3, hodoHost);
        }
        const profileHost = root.querySelector('[data-se-chart="profilechange"]');
        if (profileHost) {
            profileHost.innerHTML = '';
            drawProfileChangeChartD3(d3, profileHost);
        }
    }
}

function profileLine(item, maxHeightKm = 6.0) {
    const vars = getProfileVars(item);
    const heights = normalizeProfileAltitudeKm(vars.altitude);
    const u = vars?.u_wind?.values || [];
    const v = vars?.v_wind?.values || [];
    const stationElevKm = finiteNumber(item?.data?.station_elevation_m)
        ? item.data.station_elevation_m / 1000 : null;
    const points = [];
    for (let i = 0; i < Math.min(heights.length, u.length, v.length); i++) {
        if (!finiteNumber(heights[i]) || !finiteNumber(u[i]) || !finiteNumber(v[i])) continue;
        const zPlot = state.heightMode === 'MSL'
            ? heights[i]
            : finiteNumber(stationElevKm) ? heights[i] - stationElevKm : null;
        if (!finiteNumber(zPlot) || zPlot < 0 || zPlot > maxHeightKm) continue;
        points.push({z: zPlot, speed: Math.hypot(u[i], v[i]) * MS_TO_KT});
    }
    return points.sort((a, b) => a.z - b.z);
}

function profileWindowIndices(hours = 2) {
    const current = activeItem();
    const currentTime = parseIso(current?.valid_time);
    if (!currentTime) return [];
    const startTime = currentTime.getTime() - (hours * 3600 * 1000);

    const candidates = [];
    for (let idx = 0; idx <= state.activeIndex; idx++) {
        const timeMs = parseIso(state.history[idx]?.valid_time)?.getTime();
        if (!finiteNumber(timeMs)) continue;
        if (timeMs >= startTime && timeMs <= currentTime.getTime()) candidates.push(idx);
    }
    if (!candidates.length) return [state.activeIndex].filter(index => index >= 0);
    if (candidates.length <= 3) return candidates;

    const first = candidates[0];
    const last = candidates[candidates.length - 1];
    const firstMs = parseIso(state.history[first]?.valid_time)?.getTime();
    const lastMs = parseIso(state.history[last]?.valid_time)?.getTime();
    const midpoint = (firstMs + lastMs) / 2;

    let middle = candidates[1];
    let bestDelta = Infinity;
    for (const idx of candidates.slice(1, -1)) {
        const timeMs = parseIso(state.history[idx]?.valid_time)?.getTime();
        const delta = Math.abs(timeMs - midpoint);
        if (delta < bestDelta) {
            bestDelta = delta;
            middle = idx;
        }
    }
    return [first, middle, last];
}

function findReferenceIndexHoursAgo(hours = 2) {
    if (state.activeIndex <= 0 || state.activeIndex >= state.history.length) return null;
    const currentMs = parseIso(state.history[state.activeIndex]?.valid_time)?.getTime();
    if (!finiteNumber(currentMs)) return null;
    const targetMs = currentMs - (hours * 3600 * 1000);

    let winner = null;
    let bestDelta = Infinity;
    for (let idx = 0; idx < state.activeIndex; idx++) {
        const timeMs = parseIso(state.history[idx]?.valid_time)?.getTime();
        if (!finiteNumber(timeMs)) continue;
        const delta = Math.abs(timeMs - targetMs);
        if (delta < bestDelta) {
            bestDelta = delta;
            winner = idx;
        }
    }
    return winner;
}

function profileChangeSvg() {
    const compareHours = 2;
    const deltaRows = [];
    const referenceIndex = findReferenceIndexHoursAgo(compareHours);
    if (referenceIndex != null) {
        const current = state.history[state.activeIndex];
        const prior = state.history[referenceIndex];
        const priorLabel = parseIso(prior?.valid_time)?.toISOString().slice(11, 16) || 'n/a';
        const currLabel = parseIso(current?.valid_time)?.toISOString().slice(11, 16) || 'n/a';
        for (const topKm of [1, 3, 6]) {
            const currentShear = trendValueKt(current, `vad_bulk_shear_0_${topKm}km_agl`);
            const priorShear = trendValueKt(prior, `vad_bulk_shear_0_${topKm}km_agl`);
            const delta = finiteNumber(currentShear) && finiteNumber(priorShear) ? currentShear - priorShear : null;
            deltaRows.push(`<tr><th>delta shear 0-${topKm} km (${priorLabel}->${currLabel})</th><td>${finiteNumber(delta) ? `${delta.toFixed(1)} kt` : 'n/a'}</td></tr>`);
        }
    }

    return `<div class="se-profile-change">
        <div class="se-d3-chart" data-se-chart="profilechange" role="img" aria-label="Profile change overlay"></div>
        <table class="se-delta-table"><tbody>${deltaRows.join('')}</tbody></table>
    </div>`;
}

function indexRows(item) {
    return TREND_KEYS.map(key => {
        const value = trendValueKt(item, key);
        const meta = TREND_META[key];
        const status = diagStatus(item, key);
        const display = finiteNumber(value)
            ? `${value.toFixed(1)} ${meta.units}`
            : status === 'insufficient_coverage'
                ? 'n/a (insufficient coverage)'
                : 'n/a';
        return `<tr><th>${meta.label}</th><td>${display}</td></tr>`;
    }).join('');
}

function provenanceRows(item) {
    const vertical = getVerticalProfile(item);
    const identity = vertical?.identity || {};
    const revision = item?.data?.revision || identity?.revision || 'Unavailable';
    const profileId = item?.data?.profile_id || identity?.profile_id || 'Unavailable';
    const capabilities = vertical?.capabilities || {};
    const recipes = [...new Set((state.diagnosticsCatalog || []).map(entry => entry?.recipe).filter(Boolean))];
    const planned = [...new Set((state.diagnosticsPlanned || []).map(entry => entry?.recipe).filter(Boolean))];
    const anchor = item?.data?.surface_wind_anchor || null;
    const anchorLabel = anchor
        ? `${anchor.station_id || 'unknown'} · ${Number.isFinite(anchor.distance_km) ? anchor.distance_km.toFixed(1) : '?'} km · ${Number.isFinite(anchor.time_delta_minutes) ? anchor.time_delta_minutes.toFixed(0) : '?'} min`
        : 'none';
    return `
        <tr><th>Source</th><td>${esc(state.sourceId || 'VAD_PROFILE')}</td></tr>
        <tr><th>Station</th><td>${esc(stationName(item))}</td></tr>
        <tr><th>Valid time</th><td>${esc(formatUtc(item.valid_time))}</td></tr>
        <tr><th>Revision</th><td class="se-revision">${esc(revision)}</td></tr>
        <tr><th>Profile ID</th><td class="se-revision">${esc(profileId)}</td></tr>
        <tr><th>Capabilities</th><td>${capabilities.winds ? 'winds' : 'no winds'} · ${capabilities.thermodynamics ? 'thermo' : 'no thermo'}</td></tr>
        <tr><th>Surface anchor</th><td>${esc(anchorLabel)}</td></tr>
        <tr><th>Diagnostic recipes</th><td>${recipes.length ? esc(recipes.join(', ')) : 'Unavailable'}</td></tr>
        <tr><th>Planned recipes</th><td>${planned.length ? esc(planned.join(', ')) : 'none'}</td></tr>`;
}

function summaryCard(item) {
    const sourceId = state.sourceId || 'VAD_PROFILE';
    const stationElev = item?.data?.station_elevation_m;
    return `
        <div class="se-summary">
            <div><strong>${esc(stationName(item))}</strong><span>VAD wind profile</span></div>
            <div><strong>${esc(formatUtc(item.valid_time))}</strong><span>Active cursor</span></div>
            <div><strong>${esc(sourceId)}</strong><span>Source</span></div>
            <div><strong>${finiteNumber(stationElev) ? `${stationElev.toFixed(1)} m` : 'Unknown'}</strong><span>Station elevation</span></div>
        </div>`;
}

function windowControls() {
    const buttons = WINDOW_OPTIONS.map(hours =>
        `<button type="button" class="se-chip ${state.windowHours === hours ? 'active' : ''}" data-action="window" data-hours="${hours}">${hours}h</button>`
    ).join('');
    return `<div class="se-control-row">
        <div class="se-chip-set"><span>Window</span>${buttons}</div>
        <div class="se-chip-set"><span>Height</span>
            <button type="button" class="se-chip ${state.heightMode === 'AGL' ? 'active' : ''}" data-action="height-mode" data-mode="AGL">AGL</button>
            <button type="button" class="se-chip ${state.heightMode === 'MSL' ? 'active' : ''}" data-action="height-mode" data-mode="MSL">MSL</button>
        </div>
    </div>`;
}

function renderSelection() {
    const item = activeItem();
    if (!item) {
        renderEmpty('No profile is selected in this station history.');
        return;
    }

    renderToTargets(`
        ${windowControls()}
        ${summaryCard(item)}
        <section class="se-top-row">
            <section class="se-section"><h3>Hodograph</h3>${hodographSvg(item)}</section>
            <section class="se-section"><h3>Profile speed change (last 2 hours)</h3>${profileChangeSvg()}</section>
            <section class="se-section"><h3>Indices</h3><table class="se-table"><tbody>${indexRows(item)}</tbody></table></section>
            <section class="se-section"><h3>9-hour trends</h3>${trendSvg()}</section>
        </section>
        <section class="se-section se-timeheight-section"><h3>Time x height wind evolution</h3>${timeHeightSvg()}</section>`);
    renderD3Charts();
}

async function loadHistory(sourceId, stationId, validTime, currentSelection = null) {
    const serial = ++requestSerial;
    renderToTargets('<div class="se-empty"><span class="se-status">Loading station history...</span></div>');

    const params = new URLSearchParams();
    if (validTime) params.set('center', validTime);
    params.set('before_minutes', String(state.windowHours * 60));
    params.set('after_minutes', '0');
    params.set('station_id', stationId);
    params.set('limit', '400');
    params.set('most_recent_only', 'false');

    try {
        const response = await fetch(`/api/v1/db-profiles/${encodeURIComponent(sourceId)}?${params}`);
        if (!response.ok) throw new Error(`History request failed (${response.status})`);
        const collection = await response.json();
        if (serial !== requestSerial) return;

        state.sourceId = sourceId;
        state.stationId = stationId;
        state.diagnosticsCatalog = collection?.metadata?.diagnostics?.catalog || [];
        state.diagnosticsPlanned = collection?.metadata?.diagnostics?.planned || [];
        state.history = (collection.features || []).map(toHistoryItemFromFeature);
        ensureCurrentInHistory(currentSelection);
        sortHistoryAscending();

        if (!state.history.length) {
            renderEmpty('No station history found for selected source and window.');
            return;
        }

        const preferredTime = currentSelection?.valid_time || validTime;
        const preferredIndex = state.history.findIndex(item => item.valid_time === preferredTime);
        state.activeIndex = preferredIndex >= 0 ? preferredIndex : state.history.length - 1;
        state.stationElevationM = state.history[state.activeIndex]?.data?.station_elevation_m ?? null;
        renderSelection();
    } catch (error) {
        if (serial !== requestSerial) return;
        renderToTargets(`<div class="se-empty"><span class="se-status se-error">${esc(error.message)}</span></div>`);
    }
}

function setActiveIndex(index) {
    if (!Number.isInteger(index)) return;
    if (index < 0 || index >= state.history.length) return;
    state.activeIndex = index;
    renderSelection();
}

function onBodyClick(event) {
    const button = event.target.closest('button, circle, rect');
    if (!button) return;

    const action = button.getAttribute('data-action');
    if (action === 'window') {
        const hours = Number(button.getAttribute('data-hours'));
        if (WINDOW_OPTIONS.includes(hours) && state.stationId) {
            state.windowHours = hours;
            const current = activeItem();
            void loadHistory(state.sourceId, state.stationId, current?.valid_time, current);
        }
        return;
    }
    if (action === 'height-mode') {
        const mode = button.getAttribute('data-mode');
        if (mode === 'AGL' || mode === 'MSL') {
            state.heightMode = mode;
            renderSelection();
        }
        return;
    }
    if (action === 'detach') {
        toggleDetachMode();
        return;
    }
    if (action === 'select-time') {
        setActiveIndex(Number(button.getAttribute('data-index')));
        return;
    }

    const pickIndex = button.getAttribute('data-index');
    if (pickIndex != null) {
        setActiveIndex(Number(pickIndex));
        return;
    }

    const col = button.getAttribute('data-col');
    if (col != null) {
        setActiveIndex(Number(col));
    }
}

function open(selection = null) {
    if (!state.detached) {
        panel.hidden = false;
        panel.classList.remove('hidden');
        panel.setAttribute('aria-hidden', 'false');
        applyPanelFallbacks();
    }
    if (selection) {
        const sourceId = selection?.source_id || selection?.data?.source_id || 'VAD_PROFILE';
        const stationId = stationName(selection);
        const validTime = selection?.valid_time || selection?.data?.valid_time || null;
        void loadHistory(sourceId, stationId, validTime, selection);
    }
}

function close() {
    ++requestSerial;
    panel.hidden = true;
    panel.classList.add('hidden');
    panel.setAttribute('aria-hidden', 'true');
    applyPanelFallbacks();
    if (popupWindowRef && !popupWindowRef.closed) {
        popupWindowRef.close();
        popupWindowRef = null;
    }
    state.detached = false;
}

function onMapClick(event) {
    if (!getProfilesAtFrame) return;
    let profiles = getProfilesAtFrame() || [];
    if (!profiles.length && typeof window !== 'undefined') {
        profiles = window.NmapVADProfiles || [];
    }
    if (!profiles.length) {
        open();
        renderEmpty('No VAD profiles are available in the current frame.');
        return;
    }

    const clicked = {lat: event.lngLat.lat, lon: event.lngLat.lng};
    let nearest = null;
    let nearestKm = Infinity;
    for (const item of profiles) {
        const lon = item.coord?.lon;
        const lat = item.coord?.lat;
        if (!finiteNumber(lon) || !finiteNumber(lat)) continue;
        const distance = haversineKm(clicked, {lat, lon});
        if (distance < nearestKm) {
            nearestKm = distance;
            nearest = item;
        }
    }

    if (nearest) open(toHistoryItemFromObs(nearest));
}

export const SoundingExplorer = (() => {
    function init(mapInstance, options = {}) {
        ensureStylesheet();
        map = mapInstance;
        getProfilesAtFrame = options.getProfilesAtFrame;

        if (!panel) {
            panel = document.createElement('aside');
            panel.id = 'sounding-explorer';
            panel.className = 'se-panel hidden';
            panel.hidden = true;
            panel.setAttribute('aria-hidden', 'true');
            panel.innerHTML = `
                <header>
                    <div><strong>SOUNDING EXPLORER</strong><span data-field="status">VAD profile mode</span></div>
                    <div class="se-actions">
                        <button type="button" data-action="detach" title="Open in separate window" aria-label="Open in separate window">↗</button>
                        <button type="button" data-action="expand" title="Expand panel" aria-label="Expand panel">□</button>
                        <button type="button" data-action="close" title="Close panel" aria-label="Close panel">×</button>
                    </div>
                </header>
                <div data-field="body"></div>`;
            document.body.appendChild(panel);
            panel.querySelector('[data-action="close"]').addEventListener('click', () => close());
            panel.querySelector('[data-action="expand"]').addEventListener('click', () => {
                panel.classList.toggle('expanded');
                applyPanelFallbacks();
                panel.querySelector('[data-action="expand"]').setAttribute(
                    'aria-pressed',
                    String(panel.classList.contains('expanded')),
                );
            });
            panel.addEventListener('click', onBodyClick);
            panel.addEventListener('keydown', onProfileKeydown);
            applyPanelFallbacks();
        }

        renderEmpty();
        map.off('click', onMapClick);
        map.on('click', onMapClick);

        document.addEventListener('keydown', onProfileKeydown);
    }

    function dispose() {
        close();
        if (map) map.off('click', onMapClick);
        document.removeEventListener('keydown', onProfileKeydown);
    }

    return {init, open, close, dispose, onMapClick};
})();

function stepActiveProfile(delta) {
    if (!state.history.length) return;
    const next = Math.max(0, Math.min(state.history.length - 1, state.activeIndex + delta));
    if (next !== state.activeIndex) setActiveIndex(next);
}

function onProfileKeydown(event) {
    if (event.defaultPrevented) return;
    if (event.key === 'ArrowLeft') {
        event.preventDefault();
        stepActiveProfile(-1);
    } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        stepActiveProfile(1);
    }
}
