/** Shared display conventions for native SPC SfcOA-HRRR products. */
import * as apgl from 'autumnplot-gl';
import { ContourFill } from 'autumnplot-gl-extensions';
import { smooth2D } from './utils.js';
import {Float16Array} from '../../services/decoding/float16.js';
import {fieldTimingContext, tagFieldTiming} from '../../services/fieldTimingContext.js';
import {resolveSmoothingOptions} from '../smoothingOptions.js';

// Default contour width in kilometres (Gaussian-equivalent FWHM).
// Override per call with scalarField(..., {smooth: {fwhmKm: 30}}).
export const SPC_CONTOUR_FWHM_KM = 40;
export const SPC_CONTOUR_SMOOTHING_METHOD = 'gaussian';
export function smoothSpcContours(values, grid, options = {}) {
    const width = options.kernelSize === undefined && options.passes === undefined ? {fwhmKm: SPC_CONTOUR_FWHM_KM} : {};
    return smooth2D(values, grid.ni, grid.nj, {
        method: SPC_CONTOUR_SMOOTHING_METHOD, ...width, grid, fallbackSpacingKm: 6, ...options,
    });
}

/** Defer contour-only filtering when the installed adapter can prepare it in a
 * worker. Samplers see the smoothed owned buffer before layer readiness.
 */
export function spcContourField(values, grid, options = {}) {
    if (!apgl.RawScalarField.prototype.getContours?.supportsPreparedInput) {
        return new apgl.RawScalarField(grid, smoothSpcContours(values, grid, options));
    }
    const width = options.kernelSize === undefined && options.passes === undefined ? {fwhmKm: SPC_CONTOUR_FWHM_KM} : {};
    const settings = resolveSmoothingOptions({method: SPC_CONTOUR_SMOOTHING_METHOD,
        ...width, grid, fallbackSpacingKm: 6, ...options});
    const field = tagFieldTiming(new apgl.RawScalarField(grid, values), fieldTimingContext(values));
    field.contourSmoothing = {method: settings.method ?? 'binomial', ...settings};
    return field;
}

export const KNOTS_PER_MS = 1.94384;
export const ANALYSIS_TITLE = '{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SfcOA-HRRR · ';
export const CAPE_LEVELS = [100, 250, 500, 1000, 1500, 2000, 2500, 3000, 3500, 4000, 4500, 5000, 5500, 6000];
export const CAPE_COLORS = ['#FFB6C1', '#FFB6C1', '#e83a4b', '#e83a4b', '#e83a4b', '#e83a4b', '#9c222e', '#9c222e', '#9c222e', '#b83c8f', '#b83c8f', '#b83c8f', '#b83c8f', '#b83c8f'];
export const INDEX_LEVELS = [0.5, 1, 2, 4, 6, 8, 10, 12, 15, 20];
export const INDEX_COLORS = ['#FFB6C1', '#FFB6C1', '#e83a4b', '#e83a4b', '#9c222e', '#b83c8f', '#b83c8f', '#b83c8f', '#b83c8f', '#b83c8f'];
export const STORM_MOTION_COLOR = '#c8a982';
export const RED_CIN_COLORS = ['#f5b0ad', '#e47774', '#bd4343', '#862525'];
const FONT_URL = '/static/font/{fontstack}/{range}.pbf';

export function scalarField(field, grid, {scale = 1, offset = 0, smooth = false} = {}) {
    // Iterate computed values before applying the display-unit conversion.
    // renderCPU() would materialize physical Pa in Float16 and overflow first.
    const raw = field?.data ? field : field?.iterateCPU ? null : field?.renderCPU?.();
    const source = raw?.data ?? field?.iterateCPU?.();
    const values = new Float16Array(grid.ni * grid.nj);
    if (source) {
        let i = 0;
        for (const value of source) {
            values[i++] = Number.isFinite(value) && value !== -9999 ? value * scale + offset : NaN;
        }
    } else values.fill(NaN);
    tagFieldTiming(values, fieldTimingContext(field));
    return smooth ? spcContourField(values, grid, typeof smooth === 'object' ? smooth : {}) : new apgl.RawScalarField(grid, values);
}

export function sampleFields(data, keys) {
    return (lon, lat) => Object.fromEntries(keys.map(key => [key, data[key]?.sampleField?.(lon, lat) ?? null]));
}

export function labeledContours(field, prefix, options, labelOptions = {}) {
    const contour = new apgl.Contour(field, options);
    const labels = new apgl.ContourLabels(contour, {
        text_color: options.color ?? '#d6d6d6', halo: true, halo_color: '#080808',
        font_url_template: FONT_URL, ...labelOptions,
    });
    return [new apgl.PlotLayer(`${prefix}_contour`, contour), new apgl.PlotLayer(`${prefix}_labels`, labels)];
}

/** Explicit color batches keep contour lines and labels identical at color boundaries. */
export function coloredContours(field, prefix, levels, colors, lineWidth, formatter = value => Math.round(value).toString()) {
    const byColor = new Map();
    levels.forEach((level, i) => {
        const color = colors[i];
        if (!byColor.has(color)) byColor.set(color, []);
        byColor.get(color).push(level);
    });
    const contours = [], labels = [];
    [...byColor].forEach(([color, colorLevels], i) => {
        const pair = labeledContours(field, `${prefix}_${i}`, {color, levels: colorLevels, line_width: lineWidth},
            {label_formatter: formatter});
        contours.push(pair[0]); labels.push(pair[1]);
    });
    return [...contours, ...labels];
}

export function capeContours(field, grid, prefix) {
    return coloredContours(scalarField(field, grid, {smooth: true}), prefix, CAPE_LEVELS, CAPE_COLORS,
        level => level < 1000 ? 1 : 2.5);
}

export function indexContours(field, grid, prefix) {
    return coloredContours(scalarField(field, grid, {smooth: true}), prefix, INDEX_LEVELS, INDEX_COLORS,
        level => level < 2 ? 1 : 2.5, value => value.toString());
}

/** Keep component pairs missing together and convert m/s before constructing knots-based barbs. */
export function windField(uField, vField, grid, minimumKnots = 0) {
    const u = scalarField(uField, grid, {scale: KNOTS_PER_MS}).data;
    const v = scalarField(vField, grid, {scale: KNOTS_PER_MS}).data;
    for (let i = 0; i < u.length; i++) {
        if (!Number.isFinite(u[i]) || !Number.isFinite(v[i]) || Math.hypot(u[i], v[i]) < minimumKnots) {
            u[i] = NaN; v[i] = NaN;
        }
    }
    return new apgl.RawVectorField(grid, u, v, {relative_to: 'earth'});
}

export function shearMap(levels) {
    return new apgl.ColorMap(levels, ['#a1a9bd', '#91a5bc', '#7594c0', '#6974c8'],
        {overflow_color: '#5b5bbb', underflow_color: '#00000000'});
}

export function colorbar(cmap, label, ticks) {
    return apgl.makeColorBar(cmap, {label, ticks, orientation: 'horizontal', tick_direction: 'bottom', fontface: 'Trebuchet MS'});
}

/** CIN stays unsmoothed so missing/zero cells never acquire hatching from neighbors. */
export function cinHatching(field, grid, prefix, theme = 'blue') {
    if (!field) return [];
    const cin = scalarField(field, grid);
    const red = theme === 'red';
    let any = false;
    for (let i = 0; i < cin.data.length; i++) {
        const value = cin.data[i];
        cin.data[i] = value < 0 && Number.isFinite(value) ? (red ? -value : value) : NaN;
        if (red ? cin.data[i] >= 40 : cin.data[i] < -50) any = true;
    }
    if (!any) return [];
    const transparent = new apgl.ColorMap([-10000, 10000], ['#00000000'],
        {underflow_color: '#00000000', overflow_color: '#00000000'});
    const bands = red
        ? [[40, 80], [80, 120], [120, 160], [160, Infinity]]
        : [[-100, -50], [-Infinity, -100]];
    const colors = red ? RED_CIN_COLORS : ['#43bddc', '#4380dc'];
    return [new apgl.PlotLayer(`${prefix}_cin_hatching`, new ContourFill(cin, {
        cmap: transparent,
        patterns: bands.map((range, i) => ({range, type: 'hatch', color: colors[i],
            opacity: 0.9, spacing: 9, width: 1.5, angle: 45})),
    }))];
}

export function cinLegend(theme = 'blue') {
    const red = theme === 'red';
    return apgl.makePaintballKey(red ? RED_CIN_COLORS : ['#43bddc', '#4380dc'],
        red ? ['MLCIN −40 to >−80', '−80 to >−120', '−120 to >−160', '≤−160 J/kg (hatched)']
            : ['MLCIN −100 to <−50', '<−100 J/kg (hatched)'],
        {fontface: 'Trebuchet MS', n_cols: 2});
}
