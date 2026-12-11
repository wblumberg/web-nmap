/** Native SPC versions of the line/barb composites in composite.js. */
import * as apgl from 'autumnplot-gl';
import {
    ANALYSIS_TITLE, STORM_MOTION_COLOR, capeContours, indexContours, windField,
    shearMap, colorbar, cinHatching, cinLegend, sampleFields,
} from './sfcoaHrrrStyles.js';

export default {
    sfcoa_hrrr_eff_shear_and_mlcape: {
        label: 'MLCAPE and Effective Bulk Wind Difference',
        group: 'composite', available_for: ['SPC_SFCOA_HRRR'],
        title: ANALYSIS_TITLE + 'MLCAPE [J kg⁻¹] and Effective Bulk Wind Difference [kt]',
        data_keys: ['ml_cape', 'effective_shear_u', 'effective_shear_v'],
        make_layers(data, grid) {
            const wind = windField(data.effective_shear_u, data.effective_shear_v, grid, 20);
            const cmap = shearMap([20, 30, 40, 50, 60]);
            return {
                layers: [new apgl.PlotLayer('sfcoa_hrrr_eff_shear_mlcape_barbs', new apgl.Barbs(wind, {cmap, thin_fac: 256})),
                    ...capeContours(data.ml_cape, grid, 'sfcoa_hrrr_eff_shear_mlcape')],
                colorbar: [colorbar(cmap, 'Effective Bulk Wind Difference [kt]', [20, 30, 40, 50, 60])],
                sampler: sampleFields(data, this.data_keys),
            };
        },
    },
    sfcoa_hrrr_scp_storm_motion_cin: {
        label: 'SCP, Bunkers Storm Motion and MLCIN',
        group: 'composite', available_for: ['SPC_SFCOA_HRRR'],
        title: ANALYSIS_TITLE + 'SCP, Bunkers Right-Moving Storm Motion [kt] and MLCIN [J kg⁻¹]',
        data_keys: ['scp', 'supercell_right_mover_u', 'supercell_right_mover_v', 'ml_cinh'],
        make_layers(data, grid) {
            const wind = windField(data.supercell_right_mover_u, data.supercell_right_mover_v, grid);
            return {
                layers: [...cinHatching(data.ml_cinh, grid, 'sfcoa_hrrr_scp', 'red'),
                    ...indexContours(data.scp, grid, 'sfcoa_hrrr_scp_composite'),
                    new apgl.PlotLayer('sfcoa_hrrr_scp_storm_motion_barbs', new apgl.Barbs(wind, {color: STORM_MOTION_COLOR, thin_fac: 256}))],
                colorbar: [cinLegend('red'), apgl.makePaintballKey([STORM_MOTION_COLOR], ['Bunkers right-moving storm motion [kt]'],
                    {fontface: 'Trebuchet MS', n_cols: 1})],
                sampler: sampleFields(data, this.data_keys),
            };
        },
    },
    sfcoa_hrrr_stp_cin: {
        label: 'STP (Effective) and MLCIN',
        group: 'composite', available_for: ['SPC_SFCOA_HRRR'],
        title: ANALYSIS_TITLE + 'Effective-Layer STP and MLCIN [J kg⁻¹]',
        data_keys: ['stp_eff', 'ml_cinh'],
        make_layers(data, grid) {
            return {
                layers: [...cinHatching(data.ml_cinh, grid, 'sfcoa_hrrr_stp'),
                    ...indexContours(data.stp_eff, grid, 'sfcoa_hrrr_stp_composite')],
                colorbar: [cinLegend()], sampler: sampleFields(data, this.data_keys),
            };
        },
    },
};
