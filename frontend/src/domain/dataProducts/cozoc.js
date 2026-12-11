/** COZOC display planes interpolated onto the native SPC grid at publication. */
import * as apgl from 'autumnplot-gl';
import catalog from '../../../../backend/weather_definitions/cozoc.json';

const colors = ['#233b8b', '#367ac5', '#83c7df', '#deeff5', '#f9e4e1', '#ef9c91', '#d95759', '#962c42'];
const bounds = [-4, -2, -1, -.5, 0, .5, 1, 2, 4];
const pressureToken = value => String(value).replace('.', 'p');

function product(key, label, units, adaptive = false) {
    return {
        label: `COZOC · ${label}`,
        group: 'lift',
        available_for: ['SPC_SFCOA_HRRR'],
        cozoc_diagnostic: true,
        data_keys: [key],
        title: `{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC + COZOC · ${label}`,
        make_layers(data) {
            const field = data[key];
            let scale = 1;
            if (adaptive) {
                let maximum = 0;
                for (const value of field.data || []) if (Number.isFinite(value)) maximum = Math.max(maximum, Math.abs(value));
                scale = (maximum || 1e-16)/4;
            }
            const levels = bounds.map(value => value*scale);
            const cmap = new apgl.ColorMap(levels, colors,
                {underflow_color: colors[0], overflow_color: colors[colors.length-1]});
            return {
                layers: [new apgl.PlotLayer(key, new apgl.ContourFill(field, {cmap}))],
                colorbar: [apgl.makeColorBar(cmap, {label: `${label} (${units})`,
                    ticks: adaptive ? [-4*scale, 0, 4*scale] : [-4, -2, 0, 2, 4],
                    orientation: 'horizontal', tick_direction: 'bottom', fontface: 'Trebuchet MS'})],
                sampler: (lon, lat) => ({[key]: field.sampleField(lon, lat)}),
            };
        },
    };
}

const products = {};
for (const [field, label] of Object.entries(catalog.omega_fields)) {
    for (const pressure of catalog.display_pressure_levels_hpa) {
        const key = `cozoc_${field}_${pressureToken(pressure)}mb`;
        products[key] = product(key, `${pressure} hPa ${label}`, 'Pa s⁻¹');
    }
    for (const [bottom, top] of catalog.display_layers_hpa) {
        const key = `cozoc_${field}_${pressureToken(bottom)}_${pressureToken(top)}mb_mean`;
        products[key] = product(key, `${bottom}–${top} hPa Mean ${label}`, 'Pa s⁻¹');
    }
}
for (const [field, label] of Object.entries(catalog.qvector_fields)) {
    for (const pressure of catalog.display_pressure_levels_hpa) {
        const key = `cozoc_${field}_${pressureToken(pressure)}mb`;
        products[key] = product(key, `${pressure} hPa ${label}`, 'm² kg⁻¹ s⁻¹', true);
    }
}
export default products;
