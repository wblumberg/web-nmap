import {Float16Array} from '../decoding/float16.js';
import {fieldTimingContext, tagFieldTiming} from '../fieldTimingContext.js';

export const DIAGNOSTIC_DISPLAY = Object.freeze({
    divergence: {scale: 1e5, units: '10^-5 s^-1'},
    vorticity: {scale: 1e5, units: '10^-5 s^-1'},
    stretchingDeformation: {scale: 1e5, units: '10^-5 s^-1'},
    shearingDeformation: {scale: 1e5, units: '10^-5 s^-1'},
    totalDeformation: {scale: 1e5, units: '10^-5 s^-1'},
    dilatationAxis: {scale: 180 / Math.PI, units: 'degrees'},
    contractionAxis: {scale: 180 / Math.PI, units: 'degrees'},
});

/** Scale BEFORE Float16 conversion so small SI diagnostics do not underflow.
 * Pass the existing Autumnplot grid and namespace, e.g. makeDiagnosticPlotField(apgl, grid, result, 'vorticity').
 */
export function makeDiagnosticPlotField(apgl, grid, result, name, display) {
    const field = result.fields[name];
    if (!field) throw new Error(`Diagnostic ${name} was not calculated`);
    const defaults = DIAGNOSTIC_DISPLAY[name] ?? (name === 'advection' ? {scale: 3600, units: field.units.replace(' s-1', ' h-1')}
        : name === 'frontogenesis' ? {scale: 1.08e9, units: field.units.replace(' m-1 s-1', ' (100 km)^-1 (3 h)^-1')}
        : {scale: 1e5, units: field.units.replace(' m-1', ' (100 km)^-1')});
    const settings = {...defaults, ...display};
    if (!Number.isFinite(settings.scale)) throw new Error('Display scale must be finite');
    // Set through a temporary Float64 vector only for the constructor's efficient
    // native/ponyfill conversion; the output is independent of WASM results.
    const values = new Float64Array(field.data.length);
    for (let i = 0; i < values.length; i++) {
        values[i] = field.data[i] * settings.scale;
        if (Number.isFinite(field.data[i]) && (!Number.isFinite(values[i]) || Math.abs(values[i]) > 65504)) throw new Error('Diagnostic display exceeds Float16 range; choose a different scale');
    }
    const data = new Float16Array(values);
    return {field: tagFieldTiming(new apgl.RawScalarField(grid, data), {...fieldTimingContext(field), field: name, fieldKind: 'diagnostic'}),
        units: settings.units, scale: settings.scale};
}
