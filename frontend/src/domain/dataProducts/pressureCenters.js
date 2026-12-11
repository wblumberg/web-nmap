/** Trial pressure-center products; all analysis and labels use hPa. */
import * as apgl from 'autumnplot-gl';
import {ExtremaLabels, extremaRadiusForKm, findGridExtremaAsync, BicubicContours} from 'autumnplot-gl-extensions';
import {scalarField} from './sfcoaHrrrStyles.js';

function product(key, sources, scale = 1, analysis = false, dark = false) {
    return {
        label: dark ? 'MSLP Overlay · Small Dark Grey H/L' : 'MSLP with High / Low Centers',
        group: dark ? 'overlays' : 'basic', available_for: sources,
        title: analysis ? '{source} MSLP High / Low Centers [hPa]'
            : '{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} MSLP High / Low Centers [hPa]',
        description: 'Pressure contours with H/L centers and rounded pressure in hPa. Centers must dominate a roughly 200-km square-window radius and span more than 2 hPa locally. Grid edges and missing-data neighborhoods are excluded.',
        data_keys: [key],
        async prepare_data(data, grid) {
            const field = analysis ? scalarField(data[key], grid, {scale, smooth: true}) : data[key].renderCPU();
            const extrema = await findGridExtremaAsync(field.data, grid.ni, grid.nj, {
                radius: extremaRadiusForKm(grid, 200), minRange: 2, maxCount: 30,
            });
            return {...data, _pressureCenters: {field, extrema}};
        },
        make_layers(data, grid) {
            // Convert Pa before materializing half-precision SFCOA fields.
            const field = data._pressureCenters?.field ?? (analysis ? scalarField(data[key], grid, {scale, smooth: true}) : data[key].renderCPU());
            const contour = new BicubicContours(field, {interval: 4, color: dark ? '#454545' : '#908e80',
                line_width: dark ? 1.5 : 2, ...(dark ? {label_size: 12, halo: false} : {})});
            return {layers: [
                new apgl.PlotLayer('pressure_centers_contours', contour),
                new apgl.PlotLayer('pressure_centers', new ExtremaLabels(field, {
                    radius: extremaRadiusForKm(grid, 200), minRange: 2, maxCount: 30,
                    extrema: data._pressureCenters?.extrema,
                    ...(dark ? {highColor: '#454545', lowColor: '#454545', fontSize: 16,
                        valueFontSize: 11, valueOffsetY: -18, halo: false} : {}),
                })),
            ], colorbar: [], sampler: (lon,lat) => ({'MSLP (hPa)': field.sampleField(lon,lat)})};
        },
    };
}
export default {
    pressure_centers_forecast: product('pressure_msl', ['DYNAMICAL_GFS', 'DYNAMICAL_HRRR', 'DYNAMICAL_HRRR18', 'DYNAMICAL_HRRR48',
        'DYNAMICAL_RRFS', 'DYNAMICAL_RRFS84', 'DYNAMICAL_RRFS_SUBHOURLY']),
    pressure_centers_ensemble: product('pressure_msl_mean', ['DYNAMICAL_GEFS050', 'DYNAMICAL_IFS_ENS']),
    pressure_centers_sfcoa: product('pres_msl', ['SPC_SFCOA_HRRR'], 0.01, true),
    pressure_centers_grey_forecast: product('pressure_msl', ['DYNAMICAL_GFS', 'DYNAMICAL_HRRR', 'DYNAMICAL_HRRR18',
        'DYNAMICAL_HRRR48', 'DYNAMICAL_RRFS', 'DYNAMICAL_RRFS84', 'DYNAMICAL_RRFS_SUBHOURLY'], 1, false, true),
    pressure_centers_grey_ensemble: product('pressure_msl_mean', ['DYNAMICAL_GEFS050', 'DYNAMICAL_IFS_ENS'], 1, false, true),
    pressure_centers_grey_sfcoa: product('pres_msl', ['SPC_SFCOA_HRRR'], 0.01, true, true),
};
