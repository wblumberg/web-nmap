/** MRMS displays share product identities and units with the LDM ingest catalog. */
import * as apgl from 'autumnplot-gl';
import COLORMAPS from '../../config/colormaps.js';
import catalog from '../../config/mrmsProducts.generated.json';

const FLAGS = Object.entries(catalog.precip_flags);
const FLAG_COLORS = ['#00000000', '#45ac52', '#71ccff', '#ffc833', '#ee3f9e', '#408ccb', '#32d4bd', '#bd6fe8'];
const COLORS = ['#00000000', '#86c9e8', '#3995c8', '#2867ad', '#39ac75', '#9bcc49', '#f5db47', '#f6a13e', '#e15d3f', '#be3654', '#973995', '#d778c6', '#e9c1e5', '#f5e6f3'];
function scale(levels) {
    return new apgl.ColorMap(levels, COLORS.slice(0, levels.length - 1), {
        underflow_color: '#00000000', overflow_color: COLORS.at(-1),
    });
}

function presentation(definition, field) {
    switch (definition.style) {
    case 'reflectivity':
        return {field, cmap: COLORMAPS.nws_reflectivity, units: 'dBZ', ticks: [-20,-10,0,10,20,30,40,50,60,70]};
    case 'rotation':
        return {field, cmap: scale([0,3,5,7.5,10,15,20,25,30,40,60,80,100]),
            units: '10⁻³ s⁻¹', ticks: [3,5,10,15,20,30,40,60,80,100]};
    case 'hail':
        return {field: field.multiply(1 / 25.4), cmap: scale([0,.1,.25,.5,.75,1,1.5,2,2.5,3,4,5,6]),
            units: 'in', ticks: [.1,.5,1,1.5,2,3,4,5,6]};
    case 'probability':
        return {field, cmap: scale([0,5,10,20,30,40,50,60,70,80,90,100]),
            units: '%', ticks: [5,20,40,60,80,100]};
    case 'echo_top':
        return {field: field.multiply(1000 / 304.8), cmap: scale([0,5,10,15,20,25,30,35,40,45,50,60,70]),
            units: 'kft MSL', ticks: [5,10,20,30,40,50,60,70]};
    case 'qpe':
        return {field: field.multiply(1 / 25.4), cmap: scale([0,.01,.1,.25,.5,.75,1,1.5,2,3,4,6,8,12,16]),
            units: 'in', ticks: [.01,.1,.25,.5,1,2,4,8,12,16]};
    case 'precip_rate':
        return {field, cmap: scale([0,.1,.5,1,2,5,10,20,30,50,75,100,150]),
            units: 'mm/h', ticks: [.1,1,5,10,20,50,100,150]};
    case 'precip_flag':
        // Native codes are deliberately sparse; the ingest rejects unknown codes.
        return {field, cmap: new apgl.ColorMap([-.5,.5,2,4.5,6.5,8.5,50.5,93.5,96.5], FLAG_COLORS)};
    case 'quality':
        return {field, cmap: new apgl.ColorMap([0,.2,.4,.6,.8,1.01], ['#b53d47','#e38e41','#eadc54','#87bf64','#29a18c']),
            units: '0–1', ticks: [0,.2,.4,.6,.8,1]};
    case 'vil':
        return {field, cmap: scale([0,1,5,10,20,30,40,50,60,70,80,100,150]),
            units: 'kg/m²', ticks: [1,10,20,40,60,80,100,150]};
    default:
        throw new Error(`Unknown MRMS display style ${definition.style}`);
    }
}

export default Object.fromEntries(catalog.products.map(definition => {
    const key = definition.name === 'MergedBaseReflectivityQC' ? 'mrms_base_refl_qc' : `mrms_${definition.name}`;
    return [key, {
        label: definition.label,
        title: `{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC MRMS CONUS ${definition.label}`,
        group: definition.group,
        available_for: [`MRMS_CONUS_${definition.name}`],
        data_keys: [definition.name],
        make_layers(data) {
            const shown = presentation(definition, data[definition.name]);
            const colorbar = definition.style === 'precip_flag'
                ? apgl.makePaintballKey(['#707070', ...FLAG_COLORS.slice(1)], FLAGS.map(([, label]) => label),
                    {n_cols: 8, swatch_text_space: 220, fontface: 'Trebuchet MS'})
                : apgl.makeColorBar(shown.cmap, {
                    label: `${definition.label} (${shown.units})`, ticks: shown.ticks,
                    orientation: 'horizontal', tick_direction: 'bottom', fontface: 'Trebuchet MS',
                });
            return {
                layers: [new apgl.PlotLayer(key, new apgl.Raster(shown.field, {cmap: shown.cmap, release_cpu_after_upload: true}))],
                colorbar: [colorbar],
            };
        },
    }];
}));
