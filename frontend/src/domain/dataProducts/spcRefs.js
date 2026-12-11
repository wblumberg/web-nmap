import {make500mbLayers, make500mbComponentPlan} from './dynamicalUpperAir.js';
import * as apgl from 'autumnplot-gl';
import COLORMAPS from '../../config/colormaps.js';
import windSpeedColors from '../../config/spc_refs_wind_speed.json';
import updraftSpeedColors from '../../config/spc_refs_updraft_speed.json';

// Native names are escaped in the API to make URL and bundle keys unambiguous.
export const refsField = name => 'refs_' + Array.from(name, char =>
    /^[a-z0-9]$/i.test(char) ? char : `_${char.charCodeAt(0).toString(16).padStart(2, '0')}_`).join('');

const memberColors = ['#9d4c1c', '#f2b368', '#792394', '#d99cf9', '#1e3293',
    '#aabee3', '#bc373b', '#f0928f', '#397d21', '#b5f0ab'];
const members = ['HRRR', 'RRFS', 'REFS M01', 'REFS M02', 'REFS M03',
    'REFS M05', 'HRRR -6h', 'RRFS -6h', 'HRRR -12h', 'RRFS -12h'];
// Single-hue ramps with evenly spaced OKLab lightness keep the pale NMEP
// contours distinct. Fill boundaries are denser than the colorbar's tick labels.
const windSpeedCmap = new apgl.ColorMap(windSpeedColors.levels, windSpeedColors.colors, {
    underflow_color: windSpeedColors.underflow_color, overflow_color: windSpeedColors.overflow_color,
});
const updraftSpeedCmap = new apgl.ColorMap(updraftSpeedColors.levels, updraftSpeedColors.colors, {
    underflow_color: updraftSpeedColors.underflow_color, overflow_color: updraftSpeedColors.overflow_color,
});
const minimumUhTicks = [-250, -200, -150, -125, -100, -75, -50, -37.5, -25, -12.5];
const maximumUhTicks = [25, 50, 75, 100, 150, 200, 250, 300, 400, 500, 1000];

// SPC outlook probability bands (percent). The terminal 100 closes the top
// color interval; it is not an additional outlook threshold.
// https://www.weather.gov/media/psr/Skywarn/Advanced%20Spotter%20Training%20Presentation%202024.pdf
const grefsOutlookScales = {
    tor_prob: {
        levels: [2, 5, 10, 15, 30, 45, 60, 100],
        // Green, brown, yellow, red, magenta, purple, blue.
        colors: ['#1A731D', '#7F3F27', '#FFFF00', '#FF0000', '#FF00FF', '#912CEE', '#104E8B'],
    },
    wind_prob: {
        levels: [5, 15, 30, 45, 60, 100],
        // Brown, yellow, red, magenta, purple.
        colors: ['#7F3F27', '#FFFF00', '#FF0000', '#FF00FF', '#912CEE'],
    },
    hail_prob: {
        levels: [5, 15, 30, 45, 60, 100],
        // Brown, yellow, red, magenta, purple.
        colors: ['#7F3F27', '#FFFF00', '#FF0000', '#FF00FF', '#912CEE'],
    },
};
const grefsOutlookStyles = Object.fromEntries(
    Object.entries(grefsOutlookScales).map(([native, {levels, colors}]) => [native, {
        ticks: levels.slice(0, -1),
        cmap: new apgl.ColorMap(levels, colors, {
            underflow_color: '#00000000', overflow_color: colors.at(-1),
        }),
    }]),
);

function stormSubgroup(native) {
    if (/^(cref|maxref1km)_/.test(native)) return 'reflectivity';
    if (/^uh25/.test(native)) return 'updraft_helicity';
    if (/^wmax_/.test(native)) return 'updraft_speed';
    if (/^s10m_/.test(native)) return 'surface_winds';
    return undefined;
}

// Sort related fields together, then windows, display types, and thresholds.
function nativeProductOrder(native, display = 0) {
    const families = [
        [/^(cref|maxref1km)_/, 'Reflectivity'], [/^uh25/, 'Updraft helicity'],
        [/^wmax_/, 'Updraft speed'], [/^s10m_/, 'Wind speed'],
        [/^fosberg_/, 'Fosberg'], [/^rh2m_s10m_/, 'Humidity and wind'],
        [/^sbcape_/, 'Surface CAPE'], [/^stp_/, 'Significant tornado parameter'],
        [/^frzr_fram_/, 'Freezing rain ice accretion'], [/^frzr_qpf_/, 'Freezing rain QPF'],
        [/^qpf_/, 'QPF'], [/^snow_/, 'Snow'], [/^bliz_/, 'Blizzard'],
    ];
    const family = families.find(([pattern]) => pattern.test(native))?.[1] ?? native.split('_')[0];
    const hours = Number(native.match(/_(\d+)h(?:_|$)/)?.[1] ?? 0);
    const statistic = native.includes('uh25min') || /_min$/.test(native) ? 1 : /_max$/.test(native) ? 2 : 0;
    const thresholds = [...native.matchAll(/(?:^|_)t[<>]?-?([\d.p]+)/g)]
        .map(match => Number.parseFloat(match[1].replace(/p(?=\d)/g, '.')));
    return [family, hours, display, statistic, ...thresholds];
}

function scalarProduct(native, label, group, cmap, units, ticks, probability = false) {
    const key = refsField(native);
    return {
        label, group, available_for: ['SPC_REFS'], data_keys: [key],
        subgroup: group === 'storm_attributes' ? stormSubgroup(native) : undefined,
        sort_key: nativeProductOrder(native, probability ? (native.includes('_nmep_') ? 3 : 2) : 0),
        ensemble_tags: probability ? [native.includes('_nmep_') ? 'NP' : 'PR'] : [],
        title: `{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} ${label}`,
        description: `SPC REFS ${native}${probability ? '; native probability converted to percent' : ''}.`,
        make_layers(data) {
            const field = probability ? data[key].multiply(100) : data[key];
            const colorbar = apgl.makeColorBar(cmap, {
                label: `${label} (${units})`, ticks, orientation: 'horizontal',
                tick_direction: 'bottom', fontface: 'Trebuchet MS',
            });
            return {layers: [new apgl.PlotLayer(`spc_${key}`, new apgl.ContourFill(field, {cmap}))],
                colorbar: [colorbar], sampler: (lon, lat) => ({[label]: field.sampleField(lon, lat)})};
        },
    };
}

const probability = (name, label, group = 'precipitation') =>
    scalarProduct(name, label, group, COLORMAPS.webnmap_probability, '%', [10, 20, 30, 40, 50, 60, 70, 80, 90, 100], true);
const qpf = (name, label) => scalarProduct(name, label, 'precipitation', COLORMAPS.href_qpf, 'in', [0.01, 0.1, 0.25, 0.5, 1, 2, 3, 5, 10]);
const snow = (name, label) => scalarProduct(name, label, 'winter', COLORMAPS.pw_snow, 'in', [0, 1, 2, 4, 6, 8, 12, 18, 24]);

function guidanceProbability(family, native, label, hours) {
    const name = `${family}_${native}`;
    const {cmap, ticks} = (family.startsWith('grefs') && grefsOutlookStyles[native]) || {
        cmap: COLORMAPS.webnmap_probability, ticks: [1, 2, 5, 10, 15, 30, 45, 60, 75, 90, 100],
    };
    // These SPC stores already contain percent, unlike the native REFS
    // fraction probabilities. The product selects its own coarser grid.
    return {...scalarProduct(name, label, 'storm_attributes', cmap, '%', ticks),
        subgroup: 'probabilistic_guidance', ensemble_tags: ['PR'],
        grid_variable: refsField(name), forecast_window_hours: hours,
        sort_key: [family.startsWith('grefs') ? 'GREFS' : 'REFSCT', native, hours],
        description: `SPC ${family} ${native}; ${hours}-hour guidance on its native grid. Values are already percent; native valid times are preserved.`,
    };
}

function paintballProduct(native, label) {
    const key = refsField(native);
    return {
        label, group: 'storm_attributes', available_for: ['SPC_REFS'], data_keys: [key],
        subgroup: stormSubgroup(native),
        sort_key: nativeProductOrder(native, 4),
        ensemble_tags: ['PB'],
        title: `{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} ${label}`,
        description: `SPC REFS member paintball: ${native}.`,
        make_layers(data) {
            return {
                layers: [new apgl.PlotLayer(`spc_${key}`, new apgl.Paintball(data[key], {colors: memberColors}))],
                colorbar: [apgl.makePaintballKey(memberColors, members, {n_cols: 5})], sampler: null,
            };
        },
    };
}

function extremumAndProbability(extremum, prob, label, cmap, units, ticks, statistic = 'MX') {
    const fieldKey = refsField(extremum);
    const kind = statistic === 'MI' ? 'minimum' : 'maximum';
    const probKey = refsField(prob);
    return {
        label, group: 'storm_attributes', ensemble_tags: [statistic, 'NP'],
        subgroup: stormSubgroup(extremum),
        sort_key: nativeProductOrder(prob, 1),
        available_for: ['SPC_REFS'], data_keys: [fieldKey, probKey],
        title: `{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} ${label}`,
        description: `Ensemble ${kind} ${extremum} with 40-km NMEP contours from ${prob}.`,
        make_layers(data) {
            const field = data[fieldKey];
            const contour = new apgl.Contour(data[probKey], {
                levels: [0.1, 0.3, 0.5, 0.7, 0.9], color: '#c4fff1',
                // Contour expects a number or a function of the contour level.
                line_width: level => ({10: 2, 30: 3, 50: 4, 70: 5, 90: 6})[Math.round(level * 100)],
            });
            const labels = new apgl.ContourLabels(contour, {
                label_formatter: value => String(Math.round(value * 100)),
                text_color: '#c4fff1', halo: true, halo_color: '#000000', font_size: 14,
                font_url_template: '/static/font/{fontstack}/{range}.pbf',
            });
            return {
                layers: [new apgl.PlotLayer(`spc_${fieldKey}_${statistic === 'MI' ? 'min' : 'max'}`, new apgl.ContourFill(field, {cmap})),
                    new apgl.PlotLayer(`spc_${probKey}_contours`, contour),
                    new apgl.PlotLayer(`spc_${probKey}_labels`, labels)],
                colorbar: [apgl.makeColorBar(cmap, {label: `${label} (${units})`, ticks,
                    orientation: 'horizontal', tick_direction: 'bottom', fontface: 'Trebuchet MS'})],
                sampler: (lon, lat) => ({[label]: field.sampleField(lon, lat),
                    'Neighborhood probability (%)': data[probKey].sampleField(lon, lat) * 100}),
            };
        },
    };
}

function minimumAndMaximumUh(window) {
    const period = window === 4 ? '04h' : '24h';
    const overlap = window === 4 ? 'overlap' : 'overlap12h';
    const maxKey = refsField(`uh25_${period}_max_${overlap}_max`);
    const minKey = refsField(`uh25min_${period}_min_${overlap}_min`);
    const label = `${window}-h Minimum and Maximum 2–5 km Updraft Helicity Tracks`;
    return {
        label, group: 'storm_attributes', ensemble_tags: ['MI', 'MX'],
        subgroup: 'updraft_helicity',
        sort_key: ['Updraft helicity', window, 0, -1],
        available_for: ['SPC_REFS'], data_keys: [maxKey, minKey],
        title: `{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} ${label}`,
        description: `${window}-h ensemble maximum and minimum 2–5 km UH tracks, with separate positive and negative scales.`,
        make_layers(data) {
            const maximum = data[maxKey], minimum = data[minKey];
            return {
                layers: [
                    new apgl.PlotLayer(`spc_${minKey}_min`, new apgl.ContourFill(minimum, {cmap: COLORMAPS.href_minuh})),
                    new apgl.PlotLayer(`spc_${maxKey}_max`, new apgl.ContourFill(maximum, {cmap: COLORMAPS.href_maxuh})),
                ],
                colorbar: [
                    apgl.makeColorBar(COLORMAPS.href_maxuh, {label: `${window}-h Maximum 2–5 km UH (m²/s²)`,
                        ticks: maximumUhTicks, orientation: 'horizontal', tick_direction: 'bottom', fontface: 'Trebuchet MS', width: 200}),
                    apgl.makeColorBar(COLORMAPS.href_minuh, {label: `${window}-h Minimum 2–5 km UH (m²/s²)`,
                        ticks: minimumUhTicks, orientation: 'horizontal', tick_direction: 'bottom', fontface: 'Trebuchet MS', width: 200}),
                ],
                sampler: (lon, lat) => ({
                    'Maximum 2–5 km UH (m²/s²)': maximum.sampleField(lon, lat),
                    'Minimum 2–5 km UH (m²/s²)': minimum.sampleField(lon, lat),
                }),
            };
        },
    };
}

const products = {
    spc_refs_upper_air_500hpa_grid: {
        label: '500-mb Mean Heights / Temperature / Winds / Wind Speed',
        title: '{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 500-mb Mean Heights / Temperature / Winds / Wind Speed',
        group: 'basic',
        ensemble_tags: ['MN'],
        available_for: ['SPC_REFS'],
        data_keys: ['geopotential_height_500hpa', 'wind_u_500hpa', 'wind_v_500hpa', 'temperature_500hpa'],
        make_components(grid) {
            return make500mbComponentPlan(grid, {
                id: 'spc_refs_upper_air_500hpa_grid', windScale: 1, windShading: true,
            });
        },
        make_layers(data, grid) {
            return make500mbLayers(data, grid, {
                id: 'spc_refs_upper_air_500hpa_grid', windScale: 1, windShading: true,
            });
        },
    },
    // Each entry is deliberately independent so its label, field and style can be edited.
    spc_refs_4h_reflectivity_max_nmep: extremumAndProbability(
        'maxref1km_04h_max_overlap_max', 'maxref1km_mucape_04h_max_overlap_nmep_r013_t>040',
        '4-h Maximum 1-km Reflectivity and NMEP > 40 dBZ with MUCAPE > 50 J/kg',
        COLORMAPS.pw_refl, 'dBZ', [0, 10, 20, 30, 40, 50, 60, 70]),
    spc_refs_4h_uh_max_nmep_9985: extremumAndProbability(
        'uh25_04h_max_overlap_max', 'uh25_04h_max_overlap_nmep_r013_t>99.85p',
        '4-h Maximum 2–5 km UH and NMEP > 99.85th Percentile',
        COLORMAPS.href_maxuh, 'm²/s²', [0, 25, 50, 75, 100, 150, 200, 250, 300, 400, 500, 1000]),
    spc_refs_4h_uh_min_nmep_35: extremumAndProbability(
        'uh25min_04h_min_overlap_min', 'uh25min_04h_min_overlap_nmep_r013_t<-35',
        '4-h Minimum 2–5 km UH Tracks and NMEP < −35 m²/s²',
        COLORMAPS.href_minuh, 'm²/s²', minimumUhTicks, 'MI'),
    spc_refs_4h_uh_min_nmep_70: extremumAndProbability(
        'uh25min_04h_min_overlap_min', 'uh25min_04h_min_overlap_nmep_r013_t<-70',
        '4-h Minimum 2–5 km UH Tracks and NMEP < −70 m²/s²',
        COLORMAPS.href_minuh, 'm²/s²', minimumUhTicks, 'MI'),
    spc_refs_24h_uh_min_nmep_35: extremumAndProbability(
        'uh25min_24h_min_overlap12h_min', 'uh25min_24h_min_overlap12h_nmep_r013_t<-35',
        '24-h Minimum 2–5 km UH Tracks and NMEP < −35 m²/s²',
        COLORMAPS.href_minuh, 'm²/s²', minimumUhTicks, 'MI'),
    spc_refs_24h_uh_min_nmep_70: extremumAndProbability(
        'uh25min_24h_min_overlap12h_min', 'uh25min_24h_min_overlap12h_nmep_r013_t<-70',
        '24-h Minimum 2–5 km UH Tracks and NMEP < −70 m²/s²',
        COLORMAPS.href_minuh, 'm²/s²', minimumUhTicks, 'MI'),
    spc_refs_uh_4h_min_max: minimumAndMaximumUh(4),
    spc_refs_uh_24h_min_max: minimumAndMaximumUh(24),
    spc_refs_4h_wind_max_nmep_30: extremumAndProbability(
        's10m_04h_max_overlap_max', 's10m_04h_max_overlap_nmep_r013_t030',
        '4-h Maximum 10-m Wind and NMEP > 30 kt',
        windSpeedCmap, 'kt', [10, 20, 30, 40, 50, 60, 80, 100]),
    spc_refs_4h_updraft_max_nmep_20: extremumAndProbability(
        'wmax_04h_max_overlap_max', 'wmax_04h_max_overlap_nmep_r013_t020',
        '4-h Maximum Updraft Speed and NMEP > 20 m/s',
        updraftSpeedCmap, 'm/s', [10, 20, 30, 40, 50, 60, 80, 100]),
    spc_refs_cref_nmep: probability('cref_nmep_r013_t040', 'Composite Reflectivity > 40 dBZ · 40-km NMEP', 'storm_attributes'),
    spc_refs_cref_paintball: paintballProduct('cref_pb_t040', 'Composite Reflectivity > 40 dBZ · Paintball'),
    spc_refs_reflectivity_4h_nmep: probability('maxref1km_mucape_04h_max_overlap_nmep_r013_t>040', '4-h Reflectivity > 40 dBZ with MUCAPE > 50 J/kg · 40-km NMEP', 'storm_attributes'),
    spc_refs_reflectivity_4h_max: scalarProduct('maxref1km_04h_max_overlap_max', '4-h Maximum 1-km Reflectivity', 'storm_attributes', COLORMAPS.pw_refl, 'dBZ', [0, 10, 20, 30, 40, 50, 60, 70]),
    spc_refs_reflectivity_4h_paintball: paintballProduct('maxref1km_mucape_04h_max_overlap_pb_t>040', '4-h Reflectivity > 40 dBZ with MUCAPE > 50 J/kg · Paintball'),
    spc_refs_reflectivity_24h_nmep: probability('maxref1km_mucape_24h_max_overlap12h_nmep_r013_t>040', '24-h Reflectivity > 40 dBZ with MUCAPE > 50 J/kg · 40-km NMEP', 'storm_attributes'),
    spc_refs_reflectivity_24h_paintball: paintballProduct('maxref1km_mucape_24h_max_overlap12h_pb_t>040', '24-h Reflectivity > 40 dBZ with MUCAPE > 50 J/kg · Paintball'),
    spc_refs_uh_1h_max: scalarProduct('uh25_01h_max_max', '1-h Maximum 2–5 km Updraft Helicity', 'storm_attributes', COLORMAPS.href_maxuh, 'm²/s²', [0, 25, 50, 75, 100, 150, 200, 300]),
    spc_refs_uh_4h_max: scalarProduct('uh25_04h_max_overlap_max', '4-h Maximum 2–5 km Updraft Helicity', 'storm_attributes', COLORMAPS.href_maxuh, 'm²/s²', [0, 25, 50, 75, 100, 150, 200, 300]),
    spc_refs_uh_24h_max: {...scalarProduct('uh25_24h_max_overlap12h_max', '24-h Maximum 2–5 km Updraft Helicity Tracks', 'storm_attributes', COLORMAPS.href_maxuh, 'm²/s²', maximumUhTicks), ensemble_tags: ['MX']},
    spc_refs_uh_4h_min: {...scalarProduct('uh25min_04h_min_overlap_min', '4-h Minimum 2–5 km Updraft Helicity Tracks', 'storm_attributes', COLORMAPS.href_minuh, 'm²/s²', minimumUhTicks), ensemble_tags: ['MI']},
    spc_refs_uh_24h_min: {...scalarProduct('uh25min_24h_min_overlap12h_min', '24-h Minimum 2–5 km Updraft Helicity Tracks', 'storm_attributes', COLORMAPS.href_minuh, 'm²/s²', minimumUhTicks), ensemble_tags: ['MI']},
    spc_refs_uh_4h_nmep_9985: probability('uh25_04h_max_overlap_nmep_r013_t>99.85p', '4-h 2–5 km UH > 99.85th Percentile · 40-km NMEP', 'storm_attributes'),
    spc_refs_uh_4h_nmep_9995: probability('uh25_04h_max_overlap_nmep_r013_t>99.95p', '4-h 2–5 km UH > 99.95th Percentile · 40-km NMEP', 'storm_attributes'),
    spc_refs_uh_4h_pb_9985: paintballProduct('uh25_04h_max_overlap_pb_t>99.85p', '4-h 2–5 km UH > 99.85th Percentile · Paintball'),
    spc_refs_uh_4h_pb_9995: paintballProduct('uh25_04h_max_overlap_pb_t>99.95p', '4-h 2–5 km UH > 99.95th Percentile · Paintball'),
    spc_refs_uh_24h_pb_9985: paintballProduct('uh25_24h_max_overlap12h_pb_t>99.85p', '24-h 2–5 km UH > 99.85th Percentile · Paintball'),
    spc_refs_uh_24h_pb_9995: paintballProduct('uh25_24h_max_overlap12h_pb_t>99.95p', '24-h 2–5 km UH > 99.95th Percentile · Paintball'),
    spc_refs_uh_24h_nmep_9985: probability('uh25_24h_max_overlap12h_nmep_r013_t>99.85p', '24-h 2–5 km UH > 99.85th Percentile · 40-km NMEP', 'storm_attributes'),
    spc_refs_uh_24h_nmep_9995: probability('uh25_24h_max_overlap12h_nmep_r013_t>99.95p', '24-h 2–5 km UH > 99.95th Percentile · 40-km NMEP', 'storm_attributes'),
    spc_refs_uh_negative_4h_nmep_35: probability('uh25min_04h_min_overlap_nmep_r013_t<-35', '4-h 2–5 km UH < −35 m²/s² · 40-km NMEP', 'storm_attributes'),
    spc_refs_uh_negative_4h_nmep_70: probability('uh25min_04h_min_overlap_nmep_r013_t<-70', '4-h 2–5 km UH < −70 m²/s² · 40-km NMEP', 'storm_attributes'),
    spc_refs_wind_4h_nmep_30: probability('s10m_04h_max_overlap_nmep_r013_t030', '4-h 10-m Wind > 30 kt · 40-km NMEP', 'storm_attributes'),
    spc_refs_wind_1h_max: scalarProduct('s10m_01h_max_max', '1-h Maximum 10-m Wind', 'storm_attributes', windSpeedCmap, 'kt', [10, 20, 30, 40, 50, 60, 80, 100]),
    spc_refs_wind_4h_max: scalarProduct('s10m_04h_max_overlap_max', '4-h Maximum 10-m Wind', 'storm_attributes', windSpeedCmap, 'kt', [10, 20, 30, 40, 50, 60, 80, 100]),
    spc_refs_wind_4h_nmep_50: probability('s10m_04h_max_overlap_nmep_r013_t050', '4-h 10-m Wind > 50 kt · 40-km NMEP', 'storm_attributes'),
    spc_refs_wind_4h_pb_30: paintballProduct('s10m_04h_max_overlap_pb_t030', '4-h 10-m Wind > 30 kt · Paintball'),
    spc_refs_wind_24h_pb_30: paintballProduct('s10m_24h_max_overlap12h_pb_t030', '24-h 10-m Wind > 30 kt · Paintball'),
    spc_refs_wind_24h_nmep_30: probability('s10m_24h_max_overlap12h_nmep_r013_t030', '24-h 10-m Wind > 30 kt · 40-km NMEP', 'storm_attributes'),
    spc_refs_wind_24h_nmep_50: probability('s10m_24h_max_overlap12h_nmep_r013_t050', '24-h 10-m Wind > 50 kt · 40-km NMEP', 'storm_attributes'),
    spc_refs_updraft_4h_nmep_20: probability('wmax_04h_max_overlap_nmep_r013_t020', '4-h Updraft > 20 m/s · 40-km NMEP', 'storm_attributes'),
    spc_refs_updraft_4h_max: scalarProduct('wmax_04h_max_overlap_max', '4-h Maximum Updraft Speed', 'storm_attributes', updraftSpeedCmap, 'm/s', [10, 20, 30, 40, 50, 60, 80, 100]),
    spc_refs_updraft_4h_nmep_30: probability('wmax_04h_max_overlap_nmep_r013_t030', '4-h Updraft > 30 m/s · 40-km NMEP', 'storm_attributes'),
    spc_refs_updraft_4h_pb_20: paintballProduct('wmax_04h_max_overlap_pb_t020', '4-h Updraft > 20 m/s · Paintball'),
    spc_refs_updraft_24h_pb_20: paintballProduct('wmax_24h_max_overlap12h_pb_t020', '24-h Updraft > 20 m/s · Paintball'),
    spc_refs_updraft_24h_nmep_20: probability('wmax_24h_max_overlap12h_nmep_r013_t020', '24-h Updraft > 20 m/s · 40-km NMEP', 'storm_attributes'),
    spc_refs_updraft_24h_nmep_30: probability('wmax_24h_max_overlap12h_nmep_r013_t030', '24-h Updraft > 30 m/s · 40-km NMEP', 'storm_attributes'),
    spc_refs_sbcape_prob_500: probability('sbcape_prob_t>500', 'Probability Surface CAPE > 500 J/kg', 'instability'),
    spc_refs_sbcape_prob_1000: probability('sbcape_prob_t>1000', 'Probability Surface CAPE > 1000 J/kg', 'instability'),
    spc_refs_sbcape_prob_2000: probability('sbcape_prob_t>2000', 'Probability Surface CAPE > 2000 J/kg', 'instability'),
    spc_refs_stp_prob_1: probability('stp_fixed_prob_t>001', 'Probability Fixed-Layer STP > 1', 'composite'),
    spc_refs_stp_prob_3: probability('stp_fixed_prob_t>003', 'Probability Fixed-Layer STP > 3', 'composite'),
    spc_refs_fosberg_mean: scalarProduct('fosberg_mean', 'Mean Fosberg Fire Weather Index', 'fire_weather', COLORMAPS.pw_uh, 'index', [25, 50, 75, 100]),
    spc_refs_fosberg_min: scalarProduct('fosberg_min', 'Minimum Fosberg Fire Weather Index', 'fire_weather', COLORMAPS.pw_uh, 'index', [25, 50, 75, 100]),
    spc_refs_fosberg_max: scalarProduct('fosberg_max', 'Maximum Fosberg Fire Weather Index', 'fire_weather', COLORMAPS.pw_uh, 'index', [25, 50, 75, 100]),
    spc_refs_fosberg_prob_50: probability('fosberg_prob_t>050', 'Probability Fosberg Index > 50', 'fire_weather'),
    spc_refs_fosberg_prob_75: probability('fosberg_prob_t>075', 'Probability Fosberg Index > 75', 'fire_weather'),
    spc_refs_fire_rh10_wind30: probability('rh2m_s10m_prob_t<010_t>030', 'Probability RH < 10% and Wind > 30 mph', 'fire_weather'),
    spc_refs_fire_rh15_wind15: probability('rh2m_s10m_prob_t<015_t>015', 'Probability RH < 15% and Wind > 15 mph', 'fire_weather'),
    spc_refs_fire_rh15_wind20: probability('rh2m_s10m_prob_t<015_t>020', 'Probability RH < 15% and Wind > 20 mph', 'fire_weather'),
    spc_refs_fire_rh15_wind25: probability('rh2m_s10m_prob_t<015_t>025', 'Probability RH < 15% and Wind > 25 mph', 'fire_weather'),
    spc_refs_fire_rh20_wind15: probability('rh2m_s10m_prob_t<020_t>015', 'Probability RH < 20% and Wind > 15 mph', 'fire_weather'),
    spc_refs_fire_rh20_wind20: probability('rh2m_s10m_prob_t<020_t>020', 'Probability RH < 20% and Wind > 20 mph', 'fire_weather'),
    spc_refs_fire_rh20_wind25: probability('rh2m_s10m_prob_t<020_t>025', 'Probability RH < 20% and Wind > 25 mph', 'fire_weather'),
    spc_refs_fire_rh25_wind15: probability('rh2m_s10m_prob_t<025_t>015', 'Probability RH < 25% and Wind > 15 mph', 'fire_weather'),
    spc_refs_fire_rh25_wind20: probability('rh2m_s10m_prob_t<025_t>020', 'Probability RH < 25% and Wind > 20 mph', 'fire_weather'),
    spc_refs_fire_rh25_wind25: probability('rh2m_s10m_prob_t<025_t>025', 'Probability RH < 25% and Wind > 25 mph', 'fire_weather'),
    spc_refs_fire_rh30_wind15: probability('rh2m_s10m_prob_t<030_t>015', 'Probability RH < 30% and Wind > 15 mph', 'fire_weather'),
    spc_refs_fire_rh30_wind20: probability('rh2m_s10m_prob_t<030_t>020', 'Probability RH < 30% and Wind > 20 mph', 'fire_weather'),
    spc_refs_fire_rh35_wind10: probability('rh2m_s10m_prob_t<035_t>010', 'Probability RH < 35% and Wind > 10 mph', 'fire_weather'),
    spc_refs_fire_rh35_wind15: probability('rh2m_s10m_prob_t<035_t>015', 'Probability RH < 35% and Wind > 15 mph', 'fire_weather'),
    spc_refs_pwat_probability: probability('pwat_prob_t>0p500_t<0p800', 'Probability Precipitable Water 0.5–0.8 in', 'moisture'),
    spc_refs_qpf_1h_mean: qpf('qpf_01h_acc_mean', '1-h Mean QPF'),
    spc_refs_qpf_1h_prob_001: probability('qpf_01h_acc_prob_t>0p010', 'Probability 1-h QPF > 0.01 in'),
    spc_refs_qpf_1h_prob_1: probability('qpf_01h_acc_prob_t>001', 'Probability 1-h QPF > 1 in'),
    spc_refs_qpf_3h_mean: qpf('qpf_03h_acc_mean', '3-h Mean QPF'),
    spc_refs_qpf_3h_max: qpf('qpf_03h_acc_max', '3-h Maximum QPF'),
    spc_refs_qpf_3h_nmep_1: probability('qpf_03h_acc_nmep_r013_t>001', '3-h QPF > 1 in · 40-km NMEP'),
    spc_refs_qpf_3h_nmep_3: probability('qpf_03h_acc_nmep_r013_t>003', '3-h QPF > 3 in · 40-km NMEP'),
    spc_refs_qpf_6h_mean: qpf('qpf_06h_acc_mean', '6-h Mean QPF'),
    spc_refs_qpf_6h_max: qpf('qpf_06h_acc_max', '6-h Maximum QPF'),
    spc_refs_qpf_6h_prob_1: probability('qpf_06h_acc_prob_t>001', 'Probability 6-h QPF > 1 in'),
    spc_refs_qpf_6h_prob_2: probability('qpf_06h_acc_prob_t>002', 'Probability 6-h QPF > 2 in'),
    spc_refs_qpf_6h_prob_3: probability('qpf_06h_acc_prob_t>003', 'Probability 6-h QPF > 3 in'),
    spc_refs_qpf_6h_prob_001: probability('qpf_06h_acc_prob_t>0p010', 'Probability 6-h QPF > 0.01 in'),
    spc_refs_qpf_6h_nmep_01: probability('qpf_06h_acc_nmep_r013_t>0p100', '6-h QPF > 0.1 in · 40-km NMEP'),
    spc_refs_qpf_6h_nmep_025: probability('qpf_06h_acc_nmep_r013_t>0p250', '6-h QPF > 0.25 in · 40-km NMEP'),
    spc_refs_qpf_24h_mean: qpf('qpf_24h_acc_overlap12h_mean', '24-h Mean QPF'),
    spc_refs_qpf_24h_max: qpf('qpf_24h_acc_overlap12h_max', '24-h Maximum QPF'),
    spc_refs_qpf_48h_mean: qpf('qpf_48h_acc_overlap12h_mean', '48-h Mean QPF'),
    spc_refs_snow_1h_mean: snow('snow_01h_acc_mean', '1-h Mean Snowfall'),
    spc_refs_snow_1h_prob_1: probability('snow_01h_acc_prob_t>001', 'Probability 1-h Snowfall > 1 in', 'winter'),
    spc_refs_snow_1h_prob_2: probability('snow_01h_acc_prob_t>002', 'Probability 1-h Snowfall > 2 in', 'winter'),
    spc_refs_snow_12h_mean: snow('snow_12h_acc_mean', '12-h Mean Snowfall'),
    spc_refs_snow_12h_max: snow('snow_12h_acc_max', '12-h Maximum Snowfall'),
    spc_refs_snow_12h_prob_4: probability('snow_12h_acc_prob_t>004', 'Probability 12-h Snowfall > 4 in', 'winter'),
    spc_refs_snow_12h_prob_8: probability('snow_12h_acc_prob_t>008', 'Probability 12-h Snowfall > 8 in', 'winter'),
    spc_refs_snow_12h_prob_12: probability('snow_12h_acc_prob_t>012', 'Probability 12-h Snowfall > 12 in', 'winter'),
    spc_refs_snow_24h_mean: snow('snow_24h_acc_overlap12h_mean', '24-h Mean Snowfall'),
    spc_refs_snow_24h_max: snow('snow_24h_acc_overlap12h_max', '24-h Maximum Snowfall'),
    spc_refs_snow_24h_prob_4: probability('snow_24h_acc_overlap12h_prob_t>004', 'Probability 24-h Snowfall > 4 in', 'winter'),
    spc_refs_snow_24h_prob_8: probability('snow_24h_acc_overlap12h_prob_t>008', 'Probability 24-h Snowfall > 8 in', 'winter'),
    spc_refs_snow_24h_prob_12: probability('snow_24h_acc_overlap12h_prob_t>012', 'Probability 24-h Snowfall > 12 in', 'winter'),
    spc_refs_blizzard_quarter: probability('bliz_prob_t<0p250_t>035_t>0p010', 'Probability Visibility < 0.25 mi, Wind > 35 mph and Snow', 'winter'),
    spc_refs_blizzard_half: probability('bliz_prob_t<0p500_t>030_t>0p010', 'Probability Visibility < 0.5 mi, Wind > 30 mph and Snow', 'winter'),
    spc_refs_freezing_rain_3h_mean: qpf('frzr_qpf_03h_acc_mean', '3-h Mean Freezing Rain QPF'),
    spc_refs_freezing_rain_3h_fram: scalarProduct('frzr_fram_03h_acc_mean', '3-h Mean FRAM Ice Accretion', 'winter', COLORMAPS.href_qpf, 'in', [0.01, 0.1, 0.25, 0.5, 1, 2]),
    spc_refs_freezing_rain_3h_prob: probability('frzr_qpf_03h_acc_prob_t>0p060', 'Probability 3-h Freezing Rain QPF > 0.06 in', 'winter'),
    spc_refs_freezing_rain_24h_mean: qpf('frzr_qpf_24h_acc_overlap12h_mean', '24-h Mean Freezing Rain QPF'),
    spc_refs_freezing_rain_24h_fram: scalarProduct('frzr_fram_24h_acc_overlap12h_mean', '24-h Mean FRAM Ice Accretion', 'winter', COLORMAPS.href_qpf, 'in', [0.01, 0.1, 0.25, 0.5, 1, 2]),
    spc_refs_freezing_rain_24h_prob: probability('frzr_qpf_24h_acc_overlap12h_prob_t>0p060', 'Probability 24-h Freezing Rain QPF > 0.06 in', 'winter'),
};

for (const [family, hours, hazards] of [
    ['grefs-4hr', 4, ['hail', 'tor', 'wind']],
    ['grefs-24hr', 24, ['hail', 'tor', 'wind']],
    ['refsct-1hr', 1, ['thunder']],
    ['refsct-4hr', 4, ['thunder']],
]) {
    for (const hazard of hazards) {
        const name = {hail: 'Hail', tor: 'Tornado', wind: 'Wind', thunder: 'Thunder'}[hazard];
        products[`spc_refs_${family.replaceAll('-', '_')}_${hazard}_probability`] =
            guidanceProbability(family, `${hazard}_prob`, `${family.startsWith('grefs') ? 'GREFS' : 'REFSCT'} ${hours}-h ${name} Probability`, hours);
    }
}

products.spc_refs_ptype_qpf = {
    label: '1-h Mean QPF and Dominant Precipitation Type',
    group: 'winter', ensemble_tags: ['MN', 'MODE'], available_for: ['SPC_REFS'],
    sort_key: ['Precipitation type', 1, 0],
    data_keys: [refsField('qpf_01h_acc_mean'), refsField('ptype_consensus')],
    title: '{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 1-h Mean QPF and Dominant Precipitation Type',
    description: 'Mean 1-hour QPF shaded by the SPC consensus precipitation type.',
    make_layers(data) {
        const definitions = [
            ['Rain', [0.01, 0.1, 0.25, 1], ['#a0fc4e', '#73c139', '#478625'], '#1e4b10'],
            ['Snow', [0.01, 0.05, 0.1, 0.2], ['#75fbfd', '#4ba7f8', '#2254f5'], '#0000f5'],
            ['Freezing Rain', [0.01, 0.05, 0.1, 0.2], ['#ea3729', '#b92c1f', '#892214'], '#581b08'],
            ['Mix', [0.01, 0.05, 0.1, 0.2], ['#de9def', '#be6bcb', '#9e3caa'], '#801787'],
        ];
        const maps = definitions.map(([, levels, colors, overflow_color]) =>
            new apgl.ColorMap(levels, colors, {overflow_color, underflow_color: '#00000000'}));
        const colorbar = definitions.map(([label, levels], i) => apgl.makeColorBar(maps[i], {
            label: `${label} QPF (in)`, ticks: levels, orientation: 'horizontal',
            // Keep the original height independent of width so labels retain
            // their spacing while all four precipitation-type bars fit together.
            tick_direction: 'bottom', fontface: 'Trebuchet MS',
            size_long: 220, size_short: 550 / 9, ticklabelsize: 12
        }));
        const mask = data[refsField('ptype_consensus')].data;
        const field = data[refsField('qpf_01h_acc_mean')];
        return {layers: [new apgl.PlotLayer('spc_refs_ptype_qpf', new apgl.Raster(field, {cmap: maps, cmap_mask: mask}))],
            colorbar, sampler: (lon, lat) => ({'1-h QPF (in)': field.sampleField(lon, lat)})};
    },
};

export default products;
