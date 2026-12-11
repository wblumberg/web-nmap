import {ISOBARIC_COLORS, isobaricBarbThinFactor, makeIsobaricTemperatureContour, makeIsobaricTemperatureLabels} from './isobaricStyles.js';
/** Native SPC adaptations of supported MESOANALYSIS_GRID recipes.
 * Inputs use native catalog names; unit conversion and earth-relative vectors
 * are explicit rather than aliases to the legacy GEMPAK fields.
 */
import * as apgl from 'autumnplot-gl';
import COLORMAPS from '../../config/colormaps.js';
import {prepareShear} from '../../services/shearPreparation.js';
import {
    ANALYSIS_TITLE, scalarField, sampleFields, capeContours, coloredContours,
    labeledContours, windField, shearMap, colorbar, spcContourField,
} from './sfcoaHrrrStyles.js';

function temperatureLayers(field, prefix) {
    const contour = makeIsobaricTemperatureContour(field, {interval: 2, line_width: 2, line_style: '--'});
    const labels = makeIsobaricTemperatureLabels(contour, {
        halo: true, halo_color: '#080808', font_url_template: '/static/font/{fontstack}/{range}.pbf',
    });
    return [new apgl.PlotLayer(`${prefix}_contour`, contour), new apgl.PlotLayer(`${prefix}_labels`, labels)];
}

function upperAir(data, grid, prefix, level) {
    const height = scalarField(data[`hght_${level}mb`], grid, {smooth: true});
    const temperature = scalarField(data[`tmpk_${level}mb`], grid, {offset: -273.15, smooth: true});
    const wind = windField(data[`uwin_${level}mb`], data[`vwin_${level}mb`], grid);
    return {
        layers: [...labeledContours(height, `${prefix}_height`, {interval: 60, color: ISOBARIC_COLORS.height, line_width: 3}, {text_color: ISOBARIC_COLORS.height}),
            ...temperatureLayers(temperature, `${prefix}_temperature`),
            new apgl.PlotLayer(`${prefix}_barbs`, new apgl.Barbs(wind, {color: ISOBARIC_COLORS.wind, thin_fac: isobaricBarbThinFactor(grid)}))],
        colorbar: [], sampler: sampleFields(data, [`hght_${level}mb`, `tmpk_${level}mb`, `uwin_${level}mb`, `vwin_${level}mb`]),
    };
}

function shearLayers(data, grid, prefix, uKey, vKey, levels, contourLevels, label) {
    const prepared = data._preparedShear;
    const wind = prepared ? new apgl.RawVectorField(grid, prepared.u, prepared.v, {relative_to: 'earth'})
        : windField(data[uKey], data[vKey], grid, levels[0]);
    const cmap = shearMap(levels);
    // Contour the complete magnitude field; thresholding applies only to barbs.
    const magnitude = prepared ? spcContourField(prepared.magnitude, grid)
        : scalarField(windField(data[uKey], data[vKey], grid).magnitude().renderCPU(), grid, {smooth: true});
    return {
        layers: [new apgl.PlotLayer(`${prefix}_barbs`, new apgl.Barbs(wind, {cmap, thin_fac: 256})),
            ...labeledContours(magnitude, prefix,
                {levels: contourLevels, cmap, line_width: 2}, {text_color: '#d6d6d6'})],
        colorbar: [colorbar(cmap, `${label} [kt]`, levels)], sampler: sampleFields(data, [uKey, vKey]),
    };
}

async function prepareShearData(data, grid, uKey, vKey, minimumKnots) {
    return {...data, _preparedShear: await prepareShear(data[uKey], data[vKey], grid.ni * grid.nj, minimumKnots)};
}

function crossover(data, grid, prefix, pairs) {
    const layers = pairs.map(({u, v, color}, i) => new apgl.PlotLayer(`${prefix}_${i}_barbs`,
        new apgl.Barbs(windField(data[u], data[v], grid), {color, thin_fac: 256})));
    return {layers, colorbar: [apgl.makePaintballKey(pairs.map(p => p.color), pairs.map(p => p.label),
        {fontface: 'Trebuchet MS', n_cols: pairs.length})], sampler: sampleFields(data, pairs.flatMap(p => [p.u, p.v]))};
}

function overlay(data, grid, prefix, key, interval, color, labelColor, scale = 1) {
    return {layers: labeledContours(scalarField(data[key], grid, {scale, smooth: true}), prefix,
        {interval, color, line_width: 3}, {text_color: labelColor, font_size: 16}),
    colorbar: [], sampler: sampleFields(data, [key])};
}

export default {
    sfcoa_hrrr_500mb_map: {
        label: '500 mb Height, Temperature and Winds',
        group: 'basic', available_for: ['SPC_SFCOA_HRRR'],
        title: ANALYSIS_TITLE + '500 mb Height [m], Temperature [°C] and Winds [kt]',
        data_keys: ['hght_500mb', 'tmpk_500mb', 'uwin_500mb', 'vwin_500mb'],
        make_layers(data, grid) { return upperAir(data, grid, 'sfcoa_hrrr_500mb_map', 500); },
    },
    sfcoa_hrrr_700mb_map: {
        label: '700 mb Height, Temperature and Winds',
        group: 'basic', available_for: ['SPC_SFCOA_HRRR'],
        title: ANALYSIS_TITLE + '700 mb Height [m], Temperature [°C] and Winds [kt]',
        data_keys: ['hght_700mb', 'tmpk_700mb', 'uwin_700mb', 'vwin_700mb'],
        make_layers(data, grid) { return upperAir(data, grid, 'sfcoa_hrrr_700mb_map', 700); },
    },
    sfcoa_hrrr_850mb_map: {
        label: '850 mb Height, Temperature and Winds',
        group: 'basic', available_for: ['SPC_SFCOA_HRRR'],
        title: ANALYSIS_TITLE + '850 mb Height [m], Temperature [°C] and Winds [kt]',
        data_keys: ['hght_850mb', 'tmpk_850mb', 'uwin_850mb', 'vwin_850mb'],
        make_layers(data, grid) { return upperAir(data, grid, 'sfcoa_hrrr_850mb_map', 850); },
    },
    sfcoa_hrrr_01_shear: {
        label: '0–1 km Bulk Shear',
        group: 'shear', available_for: ['SPC_SFCOA_HRRR'],
        title: ANALYSIS_TITLE + '0–1 km Bulk Shear [kt]',
        data_keys: ['shear_0_1km_u', 'shear_0_1km_v'],
        prepare_data(data, grid) {return prepareShearData(data, grid, 'shear_0_1km_u', 'shear_0_1km_v', 10);},
        make_layers(data, grid) {
            return shearLayers(data, grid, 'sfcoa_hrrr_01_shear', 'shear_0_1km_u', 'shear_0_1km_v',
                [10, 15, 20, 25, 30], [10, 15, 20, 25, 30], '0–1 km Bulk Shear');
        },
    },
    sfcoa_hrrr_03_shear: {
        label: '0–3 km Bulk Shear',
        group: 'shear', available_for: ['SPC_SFCOA_HRRR'],
        title: ANALYSIS_TITLE + '0–3 km Bulk Shear [kt]',
        data_keys: ['shear_0_3km_u', 'shear_0_3km_v'],
        prepare_data(data, grid) {return prepareShearData(data, grid, 'shear_0_3km_u', 'shear_0_3km_v', 20);},
        make_layers(data, grid) {
            return shearLayers(data, grid, 'sfcoa_hrrr_03_shear', 'shear_0_3km_u', 'shear_0_3km_v',
                [20, 25, 30, 35, 40], [20, 25, 30, 35, 40], '0–3 km Bulk Shear');
        },
    },
    sfcoa_hrrr_06_shear: {
        label: '0–6 km Bulk Shear',
        group: 'shear', available_for: ['SPC_SFCOA_HRRR'],
        title: ANALYSIS_TITLE + '0–6 km Bulk Shear [kt]',
        data_keys: ['shear_0_6km_u', 'shear_0_6km_v'],
        prepare_data(data, grid) {return prepareShearData(data, grid, 'shear_0_6km_u', 'shear_0_6km_v', 30);},
        make_layers(data, grid) {
            return shearLayers(data, grid, 'sfcoa_hrrr_06_shear', 'shear_0_6km_u', 'shear_0_6km_v',
                [30, 40, 50, 60, 70], [30, 40, 50, 60, 70], '0–6 km Bulk Shear');
        },
    },
    sfcoa_hrrr_eff_shear: {
        label: 'Effective Bulk Wind Difference',
        group: 'shear', available_for: ['SPC_SFCOA_HRRR'],
        title: ANALYSIS_TITLE + 'Effective Bulk Wind Difference [kt]',
        data_keys: ['effective_shear_u', 'effective_shear_v'],
        prepare_data(data, grid) {return prepareShearData(data, grid, 'effective_shear_u', 'effective_shear_v', 20);},
        make_layers(data, grid) {
            return shearLayers(data, grid, 'sfcoa_hrrr_eff_shear', 'effective_shear_u', 'effective_shear_v',
                [20, 30, 40, 50, 60], [20, 25, 30, 35, 40, 45, 50, 55, 60], 'Effective Bulk Wind Difference');
        },
    },
    sfcoa_hrrr_shear_crossover: {
        label: '1, 3, 6 km Shear Crossover',
        group: 'shear', available_for: ['SPC_SFCOA_HRRR'],
        title: ANALYSIS_TITLE + '1, 3, 6 km Shear Crossover [kt]',
        data_keys: ['shear_0_1km_u', 'shear_0_1km_v', 'shear_0_3km_u', 'shear_0_3km_v', 'shear_0_6km_u', 'shear_0_6km_v'],
        make_layers(data, grid) {
            return crossover(data, grid, 'sfcoa_hrrr_shear_crossover', [
                {u: 'shear_0_1km_u', v: 'shear_0_1km_v', color: '#8d3939', label: '1 km shear [kt]'},
                {u: 'shear_0_3km_u', v: 'shear_0_3km_v', color: '#598d39', label: '3 km shear [kt]'},
                {u: 'shear_0_6km_u', v: 'shear_0_6km_v', color: '#398d79', label: '6 km shear [kt]'},
            ]);
        },
    },
    sfcoa_hrrr_wind_crossover: {
        label: '850–500 mb Wind Crossover',
        group: 'shear', available_for: ['SPC_SFCOA_HRRR'],
        title: ANALYSIS_TITLE + '850–500 mb Wind Crossover [kt]',
        data_keys: ['uwin_850mb', 'vwin_850mb', 'uwin_500mb', 'vwin_500mb'],
        make_layers(data, grid) {
            return crossover(data, grid, 'sfcoa_hrrr_wind_crossover', [
                {u: 'uwin_850mb', v: 'vwin_850mb', color: '#8d3939', label: '850 mb wind [kt]'},
                {u: 'uwin_500mb', v: 'vwin_500mb', color: '#598d39', label: '500 mb wind [kt]'},
            ]);
        },
    },
    sfcoa_hrrr_sbcape_contour: {
        label: 'Surface-Based CAPE (Contours)',
        group: 'instability', available_for: ['SPC_SFCOA_HRRR'],
        title: ANALYSIS_TITLE + 'Surface-Based CAPE [J kg⁻¹]',
        data_keys: ['sb_cape'],
        make_layers(data, grid) {
            return {layers: capeContours(data.sb_cape, grid, 'sfcoa_hrrr_sbcape_contour'), colorbar: [], sampler: sampleFields(data, ['sb_cape'])};
        },
    },
    sfcoa_hrrr_mucape_contour: {
        label: 'Most-Unstable CAPE (Contours)',
        group: 'instability', available_for: ['SPC_SFCOA_HRRR'],
        title: ANALYSIS_TITLE + 'Most-Unstable CAPE [J kg⁻¹]',
        data_keys: ['mu_cape'],
        make_layers(data, grid) {
            return {layers: capeContours(data.mu_cape, grid, 'sfcoa_hrrr_mucape_contour'), colorbar: [], sampler: sampleFields(data, ['mu_cape'])};
        },
    },
    sfcoa_hrrr_sfc_dwpt_contour: {
        label: '2 m Dewpoint (Contours)',
        group: 'moisture', available_for: ['SPC_SFCOA_HRRR'],
        title: ANALYSIS_TITLE + '2 m Dewpoint [°F]',
        data_keys: ['dwpk_2m'],
        make_layers(data, grid) {
            const dewpoint = scalarField(data.dwpk_2m, grid, {scale: 9 / 5, offset: 32 - 273.15 * 9 / 5, smooth: true});
            const cmap = COLORMAPS.pw_td2m;
            const levels = [40, 45, 50, 55, 60, 65, 70, 75, 80, 85];
            return {layers: coloredContours(dewpoint, 'sfcoa_hrrr_sfc_dwpt', levels, levels.map(level => cmap.getColor(level)), 2),
                colorbar: [colorbar(cmap, '2 m Dewpoint [°F]', [-40, -20, 0, 20, 40, 60, 80])],
                sampler: (lon, lat) => ({dewpoint_f: dewpoint.sampleField(lon, lat)})};
        },
    },
    sfcoa_hrrr_500mb_hght_yellow: {
        label: '500 mb Height (Yellow; Δz=60 m)',
        group: 'overlays', available_for: ['SPC_SFCOA_HRRR'],
        title: ANALYSIS_TITLE + '500 mb Height (Yellow; Δz=60 m)',
        data_keys: ['hght_500mb'],
        make_layers(data, grid) {
            return overlay(data, grid, 'sfcoa_hrrr_500mb_hght_yellow', 'hght_500mb', 60, '#e7f800', '#eaff00', 1);
        },
    },
    sfcoa_hrrr_500mb_hght_purple: {
        label: '500 mb Height (Purple; Δz=60 m)',
        group: 'overlays', available_for: ['SPC_SFCOA_HRRR'],
        title: ANALYSIS_TITLE + '500 mb Height (Purple; Δz=60 m)',
        data_keys: ['hght_500mb'],
        make_layers(data, grid) {
            return overlay(data, grid, 'sfcoa_hrrr_500mb_hght_purple', 'hght_500mb', 60, '#9900f8', '#b700ff', 1);
        },
    },
    sfcoa_hrrr_mslp_yellow: {
        label: 'MSLP (Yellow; Δp=4 hPa)',
        group: 'overlays', available_for: ['SPC_SFCOA_HRRR'],
        title: ANALYSIS_TITLE + 'MSLP (Yellow; Δp=4 hPa)',
        data_keys: ['pres_msl'],
        make_layers(data, grid) {
            return overlay(data, grid, 'sfcoa_hrrr_mslp_yellow', 'pres_msl', 4, '#ffff00', '#f2ff00', 0.01);
        },
    },
    sfcoa_hrrr_mslp_pink: {
        label: 'MSLP (Pink; Δp=4 hPa)',
        group: 'overlays', available_for: ['SPC_SFCOA_HRRR'],
        title: ANALYSIS_TITLE + 'MSLP (Pink; Δp=4 hPa)',
        data_keys: ['pres_msl'],
        make_layers(data, grid) {
            return overlay(data, grid, 'sfcoa_hrrr_mslp_pink', 'pres_msl', 4, '#e96fe7', '#d27edd', 0.01);
        },
    },
    sfcoa_hrrr_mslp_yellow_2mb: {
        label: 'MSLP (Yellow; Δp=2 hPa)',
        group: 'overlays', available_for: ['SPC_SFCOA_HRRR'],
        title: ANALYSIS_TITLE + 'MSLP (Yellow; Δp=2 hPa)',
        data_keys: ['pres_msl'],
        make_layers(data, grid) {
            return overlay(data, grid, 'sfcoa_hrrr_mslp_yellow_2mb', 'pres_msl', 2, '#ffff00', '#f2ff00', 0.01);
        },
    },
    sfcoa_hrrr_mslp_pink_2mb: {
        label: 'MSLP (Pink; Δp=2 hPa)',
        group: 'overlays', available_for: ['SPC_SFCOA_HRRR'],
        title: ANALYSIS_TITLE + 'MSLP (Pink; Δp=2 hPa)',
        data_keys: ['pres_msl'],
        make_layers(data, grid) {
            return overlay(data, grid, 'sfcoa_hrrr_mslp_pink_2mb', 'pres_msl', 2, '#e96fe7', '#d27edd', 0.01);
        },
    },
};
