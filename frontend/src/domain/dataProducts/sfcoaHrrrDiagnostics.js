/** Client-calculated SfcOA diagnostics. Source keys remain ordinary ingest keys. */
import * as apgl from 'autumnplot-gl';
import {createDeformationAxes} from 'autumnplot-gl-extensions';
import COLORMAPS from '../../config/colormaps.js';
import {calculateGridDiagnostics} from '../../services/gridDiagnostics.js';
import {makeDiagnosticPlotField} from '../../services/diagnostics/plotFields.js';
import {halfValues} from './smoothFloat16.js';
import {ANALYSIS_TITLE, scalarField, labeledContours, windField, colorbar, sampleFields, spcContourField} from './sfcoaHrrrStyles.js';

const PREPARED = Symbol('sfcoa-diagnostics');
export const INPUT_SIGMA_KM = 15;
const DILATATION = '#55b6ff', PURPLE = '#cf70ee';
// Share one worker and its geometry cache. Serialize across slots so the bounded
// diagnostic client never rejects a third simultaneously requested product.
let queue = Promise.resolve();
function prepare(data, grid, level, outputs) {
    const run = () => calculateGridDiagnostics({grid,
        u: data[`uwin_${level}mb`], v: data[`vwin_${level}mb`],
        ...(outputs.includes('advection') ? {scalar: data[`tmpk_${level}mb`], scalarUnits: 'K'} : {}),
        windReference: 'earth', axesReference: 'earth', outputs,
        smoothing: {sigmaKm: INPUT_SIGMA_KM}});
    const result = queue.then(run);
    queue = result.then(() => {}, () => {});
    return result.then(diagnostics => ({...data, [PREPARED]: diagnostics}));
}
function result(data) {
    if (!data[PREPARED]) throw new Error('SfcOA diagnostic products require prepare_data before make_layers');
    return data[PREPARED];
}
function intervalContours(field, prefix, options) {
    // Upstream Float16 automatic level detection can return just the first
    // level for a field spanning many intervals. Pass explicit finite bounds.
    const data = field.data;
    const bits = data.constructor.name === 'Float16Array' ? new Uint16Array(data.buffer, data.byteOffset, data.length) : null;
    const lookup = bits ? halfValues() : null;
    let min = Infinity, max = -Infinity;
    for (let i = 0; i < data.length; i++) {
        const value = bits ? lookup[bits[i]] : data[i];
        if (Number.isFinite(value)) {min = Math.min(min, value); max = Math.max(max, value);}
    }
    const levels = [];
    for (let value = Math.ceil(min / options.interval) * options.interval; value <= max; value += options.interval) levels.push(value);
    return labeledContours(field, prefix, {...options, levels});
}
function temperature(data, grid, prefix) {
    return intervalContours(scalarField(data.tmpk_850mb, grid, {offset: -273.15, smooth: true}), `${prefix}_temperature`,
        {interval: 2, color: '#ef7777', line_width: 2, line_style: '--'});
}
function height(data, grid, prefix, level) {
    return intervalContours(scalarField(data[`hght_${level}mb`], grid, {scale: .1, smooth: true}), `${prefix}_height`,
        {interval: level === 850 ? 3 : 12, color: '#fdd34a', line_width: 2});
}
function barbs(data, grid, prefix, level) {
    return new apgl.PlotLayer(`${prefix}_barbs`, new apgl.Barbs(windField(data[`uwin_${level}mb`], data[`vwin_${level}mb`], grid),
        {color: '#dce7ec', thin_fac: 256}));
}
// Capture only requested source fields and display fields, never full SI scratch
// results/axis vectors, in the sampler retained for every loop frame.
function sampler(data, keys, derived) {
    const sources = sampleFields(Object.fromEntries(keys.map(key => [key, data[key]])), keys);
    return (lon, lat) => ({...sources(lon, lat), ...Object.fromEntries(Object.entries(derived)
        .map(([name, field]) => [name, field.sampleField(lon, lat)]))});
}

export default {
    sfcoa_hrrr_850mb_temperature_advection: {
        label: '850 mb Height, Temperature, Winds and Temperature Advection',
        group: 'basic', available_for: ['SPC_SFCOA_HRRR'],
        title: ANALYSIS_TITLE + `850 mb Height [dam], Temperature [°C], Winds [kt] and Temperature Advection [°C h⁻¹] · diagnostic input σ${INPUT_SIGMA_KM} km`,
        data_keys: ['hght_850mb', 'tmpk_850mb', 'uwin_850mb', 'vwin_850mb'],
        prepare_data(data, grid) {return prepare(data, grid, 850, ['advection']);},
        make_layers(data, grid) {
            const id = 'sfcoa_hrrr_850mb_temperature_advection';
            const advection = makeDiagnosticPlotField(apgl, grid, result(data), 'advection').field;
            const cmap = new apgl.ColorMap([-8, -4, -2, -1, -.5, 0, .5, 1, 2, 4, 8],
                ['#184c9c', '#287bc1', '#49a5d1', '#82c6dd', '#c0e0e940', '#f5ccbb40', '#ed9b78', '#df6446', '#bd3039', '#881b35'],
                {underflow_color: '#123779', overflow_color: '#650923'});
            return {
                layers: [new apgl.PlotLayer(`${id}_fill`, new apgl.ContourFill(advection, {cmap})),
                    ...height(data, grid, id, 850), ...temperature(data, grid, id), barbs(data, grid, id, 850)],
                colorbar: [colorbar(cmap, 'Temperature Advection [°C h⁻¹] (positive: warming)', [-8, -4, -2, -1, 0, 1, 2, 4, 8])],
                sampler: sampler(data, this.data_keys, {temperature_advection_c_per_hour: advection}),
            };
        },
    },
    sfcoa_hrrr_250mb_wind_divergence: {
        label: '250 mb Height, Winds, Wind Speed and Divergence',
        group: 'basic', available_for: ['SPC_SFCOA_HRRR'],
        title: ANALYSIS_TITLE + `250 mb Height [dam], Winds / Speed [kt], Purple Divergence [10⁻⁵ s⁻¹] · input σ${INPUT_SIGMA_KM} km; divergence display σ30 km`,
        data_keys: ['hght_250mb', 'uwin_250mb', 'vwin_250mb'],
        prepare_data(data, grid) {return prepare(data, grid, 250, ['divergence']);},
        make_layers(data, grid) {
            const id = 'sfcoa_hrrr_250mb_wind_divergence';
            // Scale small SI derivatives before passing through Float16 plotting/smoothing.
            const divergence = makeDiagnosticPlotField(apgl, grid, result(data), 'divergence').field;
            const displayedDivergence = spcContourField(divergence.data, grid, {fwhmKm: 30 * 2 * Math.sqrt(2 * Math.LN2)});
            const wind = windField(data.uwin_250mb, data.vwin_250mb, grid);
            const cmap = COLORMAPS.webnmap_wind300mb;
            return {
                layers: [new apgl.PlotLayer(`${id}_speed`, new apgl.ContourFill(wind.magnitude(), {cmap})),
                    ...height(data, grid, id, 250),
                    ...labeledContours(displayedDivergence, `${id}_negative`, {levels: [-16, -8, -4], color: PURPLE, line_width: 2, line_style: '--'}),
                    ...labeledContours(displayedDivergence, `${id}_positive`, {levels: [4, 8, 16], color: PURPLE, line_width: 2}),
                    new apgl.PlotLayer(`${id}_barbs`, new apgl.Barbs(wind, {color: '#e6edf2', thin_fac: 256}))],
                colorbar: [colorbar(cmap, '250 mb Wind Speed [kt]', [30, 50, 70, 90, 110, 130, 150]),
                    apgl.makePaintballKey([PURPLE], ['Divergence [10⁻⁵ s⁻¹]; negative dashed'], {fontface: 'Trebuchet MS', n_cols: 1})],
                sampler: sampler(data, this.data_keys, {divergence_1e5_per_second: displayedDivergence}),
            };
        },
    },
    sfcoa_hrrr_850mb_deformation_axes: {
        label: '850 mb Temperature and Deformation Axes',
        group: 'basic', available_for: ['SPC_SFCOA_HRRR'],
        title: ANALYSIS_TITLE + `850 mb Temperature [°C] and Deformation Axes · diagnostic input σ${INPUT_SIGMA_KM} km`,
        data_keys: ['tmpk_850mb', 'uwin_850mb', 'vwin_850mb'],
        prepare_data(data, grid) {return prepare(data, grid, 850, ['totalDeformation', 'dilatationAxis']);},
        make_layers(data, grid) {
            const id = 'sfcoa_hrrr_850mb_deformation_axes', diagnostics = result(data);
            const {x, y} = grid.getGridCoords();
            const dilation = [];
            const strength = diagnostics.fields.totalDeformation.data;
            const angles = diagnostics.fields.dilatationAxis.data;
            // Transform only thinned glyph locations, avoiding a full-grid lon/lat cache.
            for (let j = 16; j < grid.nj; j += 32) for (let i = 16; i < grid.ni; i += 32) {
                const index = j * grid.ni + i;
                if (!(strength[index] >= 1e-5) || !Number.isFinite(angles[index])) continue;
                const [lon, lat] = grid.transform(x[i], y[j], {inverse: true});
                const coord = {lon, lat};
                dilation.push({coord, angle_deg: angles[index] * 180 / Math.PI});
            }
            const total = makeDiagnosticPlotField(apgl, grid, diagnostics, 'totalDeformation').field;
            return {
                layers: [...temperature(data, grid, id),
                    new apgl.PlotLayer(`${id}_dilatation`, createDeformationAxes(dilation, {length_km: 52, style: {line_color: DILATATION, line_width: 2}}))],
                colorbar: [apgl.makePaintballKey([DILATATION], ['Dilatation axis'], {fontface: 'Trebuchet MS', n_cols: 1}),
                    apgl.makePaintballKey(['#dce7ec'], ['52 km axes every 32 cells; deformation ≥10⁻⁵ s⁻¹; length does not encode strength'], {fontface: 'Trebuchet MS', n_cols: 1})],
                sampler: sampler(data, this.data_keys, {total_deformation_1e5_per_second: total}),
            };
        },
    },
};
