import {GlyphCollection} from './GlyphCollection.js';
import {positive, pressureRange, pressureY, increasingRange, chartBackground, line, rgba, profileRows, addTrace} from './GlyphGeometry.js';

/** coordinate: 'pressure' (hPa) or 'height' (m, explicit AGL/MSL reference).
 * series: [{key, color, label, units}]; all series share value_range.
 */
export class VerticalProfileGlyphs extends GlyphCollection {
    constructor(records, options = {}) {
        const started = performance.now();
        const o = {width_px: 120, height_px: 160, ...options};
        positive(o.width_px, 'width_px'); positive(o.height_px, 'height_px');
        if (!['pressure', 'height'].includes(o.coordinate)) throw new Error('Declare coordinate: pressure or height');
        if (o.coordinate === 'pressure') pressureRange(o.pressure_range_hpa);
        else {
            increasingRange(o.height_range_m, 'height_range_m');
            if (!['AGL', 'MSL'].includes(o.height_reference)) throw new Error('Declare height_reference: AGL or MSL');
        }
        increasingRange(o.value_range, 'value_range');
        if (!o.series?.length || o.series.some(s => !s.key || !s.units || !s.label)) throw new Error('Declare series key, units, and label');
        const maxGap = o.max_vertical_gap ?? (o.coordinate === 'pressure' ? 200 : 2000);
        positive(maxGap, 'max_vertical_gap');
        const w = o.width_px, h = o.height_px, background = chartBackground(w, h), vertices = [];
        const project = (value, level) => [(value - o.value_range[0]) / (o.value_range[1] - o.value_range[0]) * w,
            h - (o.coordinate === 'pressure' ? pressureY(level, o.pressure_range_hpa, h)
                : (level - o.height_range_m[0]) / (o.height_range_m[1] - o.height_range_m[0]) * h)];
        for (let i = 1; i < 5; i++) {
            line(background, [w * i / 5, 0], [w * i / 5, h], rgba('#54688070'));
            line(background, [0, h * i / 5], [w, h * i / 5], rgba('#54688070'));
        }
        records.forEach((record, id) => {
            if (record.surface_pressure_hpa !== undefined) positive(record.surface_pressure_hpa, 'surface_pressure_hpa');
            if (o.coordinate === 'height' && record.height_reference !== o.height_reference) throw new Error('Profile height_reference does not match chart');
            const rows = profileRows(record, o.coordinate === 'pressure' ? 'pressure_hpa' : 'height_m', o.series.map(s => s.key), o.coordinate === 'pressure');
            o.series.forEach((series, variable) => addTrace(vertices, rows, variable, project, rgba(series.color ?? '#8bbdff'), id,
                {max_gap: maxGap, bounds: [w, h], surface_pressure_hpa: o.coordinate === 'pressure' ? record.surface_pressure_hpa : undefined}));
        });
        super(records, o, background, vertices, JSON.stringify(['vertical', w, h]));
        this.diagnostics.geometryMs = performance.now() - started;
    }
}
