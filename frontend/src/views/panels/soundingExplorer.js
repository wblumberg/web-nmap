let map = null;
let panel = null;
let getProfilesAtFrame = null;
let getFrameTime = null;
let selected = null;
let requestSerial = 0;

function ensureStylesheet() {
    const id = 'sounding-explorer-styles';
    let link = document.querySelector(`link#${id}`);
    if (!link) {
        link = document.createElement('link');
        link.id = id;
        link.rel = 'stylesheet';
        link.href = '/styles/soundingExplorer.css?v=20261211';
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
        ? 'min(760px, calc(100vw - 24px))'
        : 'min(430px, calc(100vw - 24px))';
    panel.style.maxHeight = 'calc(100vh - 64px)';
    panel.style.display = panel.hidden ? 'none' : 'flex';
    panel.style.flexDirection = 'column';
    panel.style.overflow = 'hidden';
    panel.style.background = '#111126';
    panel.style.border = '1px solid #41416c';
    panel.style.boxShadow = '0 8px 30px rgba(0,0,0,.65)';
    panel.style.color = '#ececf7';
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

function renderEmpty(message = 'Click a VAD station on the map.') {
    panel.querySelector('[data-field="body"]').innerHTML = `
        <div class="se-empty">
            <strong>No profile selected</strong>
            <span>${esc(message)}</span>
        </div>`;
}

function stationName(item) {
    return item?.data?.station_id || item?.station_id || 'Unknown station';
}

function hodographSvg(profile) {
    const variables = profile?.profile?.variables || profile?.variables || {};
    const heights = variables.altitude?.values || [];
    const uValues = variables.u_wind?.values || [];
    const vValues = variables.v_wind?.values || [];
    const points = [];
    let maxSpeed = 10;
    const n = Math.min(heights.length, uValues.length, vValues.length);
    for (let i = 0; i < n; i++) {
        const u = uValues[i];
        const v = vValues[i];
        if (!finiteNumber(u) || !finiteNumber(v)) continue;
        points.push({u, v, heightKm: heights[i]});
        maxSpeed = Math.max(maxSpeed, Math.abs(u), Math.abs(v));
    }
    if (points.length < 2) return '<div class="se-empty"><span>Insufficient valid wind samples.</span></div>';

    const limit = Math.ceil(Math.max(20, maxSpeed * 1.25) / 10) * 10;
    const size = 300;
    const center = size / 2;
    const scale = (center - 30) / limit;
    const pt = point => `${center + point.u * scale},${center - point.v * scale}`;
    const path = points.map((point, index) => `${index ? 'L' : 'M'}${pt(point)}`).join(' ');
    const rings = [10, 20, 30, 40].filter(ring => ring <= limit).map(ring =>
        `<circle cx="${center}" cy="${center}" r="${ring * scale}" class="se-ring"/>`
    ).join('');
    const vertices = points.map((point, index) => {
        const color = index === 0 ? '#70ffe6' : index === points.length - 1 ? '#a78bfa' : '#67b7ff';
        return `<circle cx="${center + point.u * scale}" cy="${center - point.v * scale}" r="3" fill="${color}"><title>${esc(point.heightKm ?? '?')} km MSL</title></circle>`;
    }).join('');

    return `<svg class="se-hodograph" viewBox="0 0 ${size} ${size}" role="img" aria-label="VAD hodograph">
        <line x1="30" y1="${center}" x2="${size - 30}" y2="${center}" class="se-axis"/>
        <line x1="${center}" y1="30" x2="${center}" y2="${size - 30}" class="se-axis"/>
        ${rings}<path d="${path}" class="se-hodograph-path"/>${vertices}
        <text x="${center}" y="18" class="se-label">N</text>
        <text x="${size - 20}" y="${center - 5}" class="se-label">E</text>
    </svg>`;
}

async function loadHistory(sourceId, stationId, validTime) {
    const serial = ++requestSerial;
    const body = panel.querySelector('[data-field="history"]');
    body.innerHTML = '<span class="se-status">Loading station history…</span>';

    const center = validTime || '';
    const params = new URLSearchParams();
    if (center) params.set('center', center);
    params.set('before_minutes', '4320');
    params.set('after_minutes', '0');
    params.set('station_id', stationId);
    params.set('limit', '200');
    params.set('most_recent_only', 'false');

    try {
        const response = await fetch(`/api/v1/db-profiles/${encodeURIComponent(sourceId)}?${params}`);
        if (!response.ok) throw new Error(`History request failed (${response.status})`);
        const collection = await response.json();
        if (serial !== requestSerial) return;
        const features = collection.features || [];
        if (!features.length) {
            body.innerHTML = '<span class="se-status">No station history found.</span>';
            return;
        }
        body.innerHTML = features.slice().reverse().map(feature => {
            const properties = feature.properties || {};
            const time = properties.valid_time || '';
            const revision = properties.revision || properties.vertical_profile?.identity?.revision || '';
            return `<button type="button" class="se-history-row" data-valid-time="${esc(time)}" data-revision="${esc(revision)}">
                <span>${esc(time.replace('T', ' ').replace(/Z$/, ' UTC'))}</span>
                <small>${revision ? 'revision retained' : 'legacy record'}</small>
            </button>`;
        }).join('');
    } catch (error) {
        if (serial !== requestSerial) return;
        body.innerHTML = `<span class="se-status se-error">${esc(error.message)}</span>`;
    }
}

function renderSelection(item) {
    selected = item;
    const data = item.data || item;
    const stationId = stationName(item);
    const validTime = item.valid_time || data.valid_time || null;
    const sourceId = item.source_id || data.source_id || 'VAD_PROFILE';
    const elevation = data.station_elevation_m;
    const profile = data.profile || data.vertical_profile;

    panel.querySelector('[data-field="body"]').innerHTML = `
        <div class="se-summary">
            <div><strong>${esc(stationId)}</strong><span>VAD wind profile</span></div>
            <div><strong>${esc(validTime || 'Unknown time')}</strong><span>Volume scan</span></div>
        </div>
        <section class="se-section"><h3>Hodograph</h3>${hodographSvg(profile)}</section>
        <section class="se-section"><h3>Station details</h3>
            <dl>
                <dt>Source</dt><dd>${esc(sourceId)}</dd>
                <dt>Station elevation</dt><dd>${finiteNumber(elevation) ? `${elevation.toFixed(1)} m MSL` : 'Unavailable'}</dd>
                <dt>Profile revision</dt><dd class="se-revision">${esc(data.revision || data.vertical_profile?.identity?.revision || 'Unavailable')}</dd>
            </dl>
        </section>
        <section class="se-section"><h3>Recent history</h3><div data-field="history"></div></section>`;

    void loadHistory(sourceId, stationId, validTime);
}

export const SoundingExplorer = (() => {
    function init(mapInstance, options = {}) {
        ensureStylesheet();
        map = mapInstance;
        getProfilesAtFrame = options.getProfilesAtFrame;
        getFrameTime = options.getFrameTime;
        if (!panel) {
            panel = document.createElement('aside');
            panel.id = 'sounding-explorer';
            panel.className = 'se-panel hidden';
            panel.hidden = true;
            panel.setAttribute('aria-hidden', 'true');
            panel.innerHTML = `
                <header>
                    <div><strong>SOUNDING EXPLORER</strong><span data-field="status">VAD mode</span></div>
                    <div class="se-actions">
                        <button type="button" data-action="expand" title="Expand panel" aria-label="Expand panel">□</button>
                        <button type="button" data-action="close" title="Close panel" aria-label="Close panel">×</button>
                    </div>
                </header>
                <div data-field="body"></div>`;
            document.body.appendChild(panel);
            panel.querySelector('[data-action="close"]').addEventListener('click', () => {
                close();
            });
            panel.querySelector('[data-action="expand"]').addEventListener('click', () => {
                panel.classList.toggle('expanded');
                applyPanelFallbacks();
                panel.querySelector('[data-action="expand"]').setAttribute(
                    'aria-pressed',
                    String(panel.classList.contains('expanded')),
                );
            });
            ensureStylesheet();
            applyPanelFallbacks();
        }
        renderEmpty();

        map.off('click', onMapClick);
        map.on('click', onMapClick);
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
        if (nearest) {
            open();
            renderSelection(nearest);
        }
    }

    function open(selection) {
        panel.hidden = false;
        panel.classList.remove('hidden');
        panel.setAttribute('aria-hidden', 'false');
        applyPanelFallbacks();
        if (selection) renderSelection(selection);
    }

    function close() {
        ++requestSerial;
        panel.hidden = true;
        panel.classList.add('hidden');
        panel.setAttribute('aria-hidden', 'true');
        applyPanelFallbacks();
    }

    function dispose() {
        close();
        if (map) map.off('click', onMapClick);
    }

    return {init, open, close, dispose, onMapClick, renderSelection};
})();

export function finiteNumber(value) {
    return typeof value === 'number' && Number.isFinite(value);
}
