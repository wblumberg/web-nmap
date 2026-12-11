import {GlyphCollection} from './GlyphCollection.js';
import {positive, increasingRange, pressureRange, pressureY, chartBackground, line, rgba, profileRows, addTrace} from './GlyphGeometry.js';

export function skewTOptions(options = {}) {
    const result = {width_px: 120, height_px: 160, pressure_range_hpa: [1050, 100],
        temperature_range_c: [-50, 50], skew_angle_deg: 30, max_pressure_gap_hpa: 200, ...options};
    positive(result.width_px, 'width_px'); positive(result.height_px, 'height_px');
    pressureRange(result.pressure_range_hpa); increasingRange(result.temperature_range_c, 'temperature_range_c');
    positive(result.max_pressure_gap_hpa, 'max_pressure_gap_hpa');
    if (!Number.isFinite(result.skew_angle_deg) || Math.abs(result.skew_angle_deg) >= 80) throw new Error('skew_angle_deg must be between -80 and 80');
    return result;
}

/** Celsius at the bottom axis; log-pressure increases upward. */
export function skewTPoint(temperature, pressure, options = {}) {
    return projectPoint(temperature, pressure, skewTOptions(options));
}

function projectPoint(temperature, pressure, o) {
    const up = pressureY(pressure, o.pressure_range_hpa, o.height_px);
    return [(temperature - o.temperature_range_c[0]) / (o.temperature_range_c[1] - o.temperature_range_c[0]) * o.width_px
        + up * Math.tan(o.skew_angle_deg * Math.PI / 180), o.height_px - up];
}

export class SkewTGlyphs extends GlyphCollection {
    constructor(records, options = {}) {
        const started = performance.now();
        const o = skewTOptions(options), w = o.width_px, h = o.height_px;
        const background = chartBackground(w, h), vertices = [], bounds = [w, h];
        const project = (t, p) => projectPoint(t, p, o);
        for (const p of [1000, 925, 850, 700, 500, 400, 300, 250, 200, 150, 100]) {
            const y = project(0, p)[1];
            if (y >= 0 && y <= h) line(background, [0, y], [w, y], rgba('#54688070'));
        }
        // Extend the bottom-axis temperatures to cover skewed lines entering
        // from outside the panel, then clip in glyph-local coordinates.
        const step = (o.temperature_range_c[1] - o.temperature_range_c[0]) / 10;
        const shift = h * Math.tan(o.skew_angle_deg * Math.PI / 180) / w * (o.temperature_range_c[1] - o.temperature_range_c[0]);
        for (let t = Math.floor((o.temperature_range_c[0] - Math.abs(shift)) / step) * step;
            t <= o.temperature_range_c[1] + Math.abs(shift); t += step) {
            line(background, project(t, o.pressure_range_hpa[0]), project(t, o.pressure_range_hpa[1]),
                rgba(Math.abs(t) < step / 100 ? '#9cafc0a0' : '#54688050'), 0, 1, bounds);
        }
        records.forEach((record, id) => {
            if (record.surface_pressure_hpa !== undefined) positive(record.surface_pressure_hpa, 'surface_pressure_hpa');
            const rows = profileRows(record, 'pressure_hpa', ['temperature_c', 'dewpoint_c']);
            const traceOptions = {surface_pressure_hpa: record.surface_pressure_hpa, max_gap: o.max_pressure_gap_hpa, bounds};
            addTrace(vertices, rows, 0, project, rgba('#ff806d'), id, traceOptions);
            addTrace(vertices, rows, 1, project, rgba('#56dfbc'), id, traceOptions);
        });
        super(records, o, background, vertices, JSON.stringify(['skew-t', w, h, o.pressure_range_hpa, o.temperature_range_c, o.skew_angle_deg]));
        this.diagnostics.geometryMs = performance.now() - started;
    }
}
