/** Native SPC SfcOA-HRRR analysis plotting products.
 * Edit each product directly here. These plotting definitions are hand-maintained.
 */
import * as apgl from "autumnplot-gl";
import COLORMAPS from "../../config/colormaps.js";
import { ContourFill, StyledContour, StyledContourLabels } from 'autumnplot-gl-extensions';
import {spcContourField} from './sfcoaHrrrStyles.js';


export default {

    "sfcoa_hrrr_sb_cape": {
        label: "Surface Based Parcel Convective Available Potential Energy",
        group: "instability",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["sb_cape"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Surface Based Parcel Convective Available Potential Energy",
        make_layers(data, grid) {
            const field = data["sb_cape"];
            const cmap = COLORMAPS.webnmap_cape;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Surface Based Parcel Convective Available Potential Energy (J/kg)", ticks: [0, 500, 1000, 2000, 3000, 4000, 5000, 6000],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_sb_cape_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "sb_cape": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_ml_cape": {
        label: "Mixed Layer Parcel Convective Available Potential Energy",
        group: "instability",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["ml_cape"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Mixed Layer Parcel Convective Available Potential Energy",
        make_layers(data, grid) {
            const field = data["ml_cape"];
            const cmap = COLORMAPS.webnmap_cape;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Mixed Layer Parcel Convective Available Potential Energy (J/kg)", ticks: [0, 500, 1000, 2000, 3000, 4000, 5000, 6000],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_ml_cape_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "ml_cape": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_mu_cape": {
        label: "Most Unstable Parcel Convective Available Potential Energy",
        group: "instability",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["mu_cape"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Most Unstable Parcel Convective Available Potential Energy",
        make_layers(data, grid) {
            const field = data["mu_cape"];
            const cmap = COLORMAPS.webnmap_cape;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Most Unstable Parcel Convective Available Potential Energy (J/kg)", ticks: [0, 500, 1000, 2000, 3000, 4000, 5000, 6000],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_mu_cape_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "mu_cape": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_ml_cape_0_3km": {
        label: "0 - 3 km AGL Mixed Layer Convective Available Potential Energy",
        group: "instability",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["ml_cape_0_3km"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · 0 - 3 km AGL Mixed Layer Convective Available Potential Energy",
        make_layers(data, grid) {
            const field = data["ml_cape_0_3km"];
            const cmap = COLORMAPS.webnmap_cape;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "0 - 3 km AGL Mixed Layer Convective Available Potential Energy (J/kg)", ticks: [0, 500, 1000, 2000, 3000, 4000, 5000, 6000],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_ml_cape_0_3km_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "ml_cape_0_3km": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_dcape": {
        label: "Downdraft Convective Available Potential Energy",
        group: "instability",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["dcape"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Downdraft Convective Available Potential Energy",
        make_layers(data, grid) {
            const field = data["dcape"];
            const cmap = COLORMAPS.webnmap_cape;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Downdraft Convective Available Potential Energy (J/kg)", ticks: [0, 500, 1000, 2000, 3000, 4000, 5000, 6000],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_dcape_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "dcape": field.sampleField(lon, lat),
                }),
            };
        },
    },


    'sfcoa_hrrr_mlcape_contour': {
        label: 'MLCAPE and MLCIN',
        title: '{valid_YYYY}-{valid_MM}-{valid_DD}  {valid_HH}{valid_mm} UTC  SPC SfcOA-HRRR Mixed-Layer CAPE and CIN [J kg⁻¹]',
        group: 'instability',
        available_for: ['SPC_SFCOA_HRRR'],
        data_keys: ['ml_cape', 'ml_cinh'],
        make_layers(data, grid) {
            const cape = spcContourField(data.ml_cape.data, grid);
            //                1    2    3   4     5     6     7     8     9     10    11    12    13    14
            const levels = [100, 250, 500, 1000, 1500, 2000, 2500, 3000, 3500, 4000, 4500, 5000, 5500, 6000];
            const colors = ['#FFB6C1', '#FFB6C1',  '#e83a4b', '#e83a4b', '#e83a4b', '#e83a4b', '#9c222e', '#9c222e', '#9c222e', '#b83c8f', '#b83c8f', '#b83c8f', '#b83c8f'];
            
            const colorByLevel = new Map(levels.map((level, index) => [level, colors[Math.min(index, colors.length - 1)]]));
            const contours = new StyledContour(cape, {
                levels, color: level => colorByLevel.get(level),
                contourConcurrency: 2,
                line_width: level => level < 1000 ? 1.0 : 2.5,
            });
            const labels = new StyledContourLabels(contours, {
                halo: true, halo_color: '#080808',
                font_url_template: '/static/font/{fontstack}/{range}.pbf',
                label_formatter: value => Math.round(value).toString(),
            });

            // Keep the underlying field transparent; only the requested CIN
            // interval is visible through the procedural hatch overlay.
            const transparent = new apgl.ColorMap(
                [-10000, 10000],
                ['#00000000'],
                {underflow_color: '#00000000', overflow_color: '#00000000'},
            );
            const fill = new ContourFill(data.ml_cinh, {
                cmap: transparent,
                patterns: [{
                    range: [-100, -50],
                    type: 'hatch',
                    color: '#43bddc',
                    opacity: 0.9,
                    spacing: 9,
                    width: 1.5,
                    angle: 45,
                }, {
                    range: [-Infinity, -100],
                    type: 'hatch',
                    color: '#4380dc',
                    opacity: 0.9,
                    spacing: 9,
                    width: 1.5,
                    angle: 45,
                }],
            });

            return {
                layers: [new apgl.PlotLayer('sfcoa_hrrr_mlcin_fill', fill),
                         new apgl.PlotLayer('sfcoa_hrrr_mlcape_contour', contours),
                         new apgl.PlotLayer('sfcoa_hrrr_mlcape_labels', labels)],
                colorbar: [],
                sampler: null,
            };
        },
    },

    "sfcoa_hrrr_sb_cinh": {
        label: "Surface Based Parcel Convective Inhibition",
        group: "instability",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["sb_cinh"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Surface Based Parcel Convective Inhibition",
        make_layers(data, grid) {
            const field = data["sb_cinh"];
            const cmap = new apgl.ColorMap(
                [-1000, -250, -150, -100, -75, -50, -25, -10, 0],
                ["#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#d7eaf7", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Surface Based Parcel Convective Inhibition (J kg-1)", ticks: [-1000, -250, -150, -100, -75, -50, -25, -10, 0],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_sb_cinh_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "sb_cinh": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_ml_cinh": {
        label: "Mixed Layer Parcel Convective Inhibition",
        group: "instability",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["ml_cinh"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Mixed Layer Parcel Convective Inhibition",
        make_layers(data, grid) {
            const field = data["ml_cinh"];
            const cmap = new apgl.ColorMap(
                [-1000, -250, -150, -100, -75, -50, -25, -10, 0],
                ["#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#d7eaf7", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Mixed Layer Parcel Convective Inhibition (J kg-1)", ticks: [-1000, -250, -150, -100, -75, -50, -25, -10, 0],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_ml_cinh_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "ml_cinh": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_mu_cinh": {
        label: "Most Unstable Parcel Convective Inhibition",
        group: "instability",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["mu_cinh"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Most Unstable Parcel Convective Inhibition",
        make_layers(data, grid) {
            const field = data["mu_cinh"];
            const cmap = new apgl.ColorMap(
                [-1000, -250, -150, -100, -75, -50, -25, -10, 0],
                ["#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#d7eaf7", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Most Unstable Parcel Convective Inhibition (J kg-1)", ticks: [-1000, -250, -150, -100, -75, -50, -25, -10, 0],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_mu_cinh_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "mu_cinh": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_sb_li": {
        label: "Surface Based Parcel Lifted Index",
        group: "instability",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["sb_li"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Surface Based Parcel Lifted Index",
        make_layers(data, grid) {
            const field = data["sb_li"];
            const cmap = new apgl.ColorMap(
                [-12, -9, -6, -3, 0, 3, 6, 9, 12],
                ["#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#d7eaf7", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Surface Based Parcel Lifted Index (K)", ticks: [-12, -9, -6, -3, 0, 3, 6, 9, 12],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_sb_li_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "sb_li": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_ml_li": {
        label: "Mixed Layer Parcel Lifted Index",
        group: "instability",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["ml_li"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Mixed Layer Parcel Lifted Index",
        make_layers(data, grid) {
            const field = data["ml_li"];
            const cmap = new apgl.ColorMap(
                [-12, -9, -6, -3, 0, 3, 6, 9, 12],
                ["#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#d7eaf7", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Mixed Layer Parcel Lifted Index (K)", ticks: [-12, -9, -6, -3, 0, 3, 6, 9, 12],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_ml_li_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "ml_li": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_mu_li": {
        label: "Most Unstable Parcel Lifted Index",
        group: "instability",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["mu_li"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Most Unstable Parcel Lifted Index",
        make_layers(data, grid) {
            const field = data["mu_li"];
            const cmap = new apgl.ColorMap(
                [-12, -9, -6, -3, 0, 3, 6, 9, 12],
                ["#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#d7eaf7", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Most Unstable Parcel Lifted Index (K)", ticks: [-12, -9, -6, -3, 0, 3, 6, 9, 12],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_mu_li_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "mu_li": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_srh_0_500m": {
        label: "Storm Relative Helicity (0 - 500m AGL)",
        group: "shear",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["srh_0_500m"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Storm Relative Helicity (0 - 500m AGL)",
        make_layers(data, grid) {
            const field = data["srh_0_500m"];
            const cmap = COLORMAPS.webnmap_srh;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Storm Relative Helicity (0 - 500m AGL) (m²/s²)", ticks: [-200, -100, 0, 100, 200, 300, 400, 600],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_srh_0_500m_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "srh_0_500m": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_srh_0_1km": {
        label: "Storm Relative Helicity (0 - 1km AGL)",
        group: "shear",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["srh_0_1km"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Storm Relative Helicity (0 - 1km AGL)",
        make_layers(data, grid) {
            const field = data["srh_0_1km"];
            const cmap = COLORMAPS.webnmap_srh;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Storm Relative Helicity (0 - 1km AGL) (m²/s²)", ticks: [-200, -100, 0, 100, 200, 300, 400, 600],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_srh_0_1km_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "srh_0_1km": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_srh_0_3km": {
        label: "Storm Relative Helicity (0 - 3km AGL)",
        group: "shear",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["srh_0_3km"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Storm Relative Helicity (0 - 3km AGL)",
        make_layers(data, grid) {
            const field = data["srh_0_3km"];
            const cmap = COLORMAPS.webnmap_srh;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Storm Relative Helicity (0 - 3km AGL) (m²/s²)", ticks: [-200, -100, 0, 100, 200, 300, 400, 600],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_srh_0_3km_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "srh_0_3km": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_srh_eff": {
        label: "Effective Storm Relative Helicity",
        group: "shear",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["srh_eff"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Effective Storm Relative Helicity",
        make_layers(data, grid) {
            const field = data["srh_eff"];
            const cmap = COLORMAPS.webnmap_srh;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Effective Storm Relative Helicity (m²/s²)", ticks: [-200, -100, 0, 100, 200, 300, 400, 600],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_srh_eff_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "srh_eff": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_stp_fix": {
        label: "Significant Tornado Parameter (Fixed Layer)",
        group: "composite",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["stp_fix"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Significant Tornado Parameter (Fixed Layer)",
        make_layers(data, grid) {
            const field = data["stp_fix"];
            const cmap = new apgl.ColorMap(
                [-10, 0, 0.5, 1, 2, 3, 5, 8, 15],
                ["#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#d7eaf7", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Significant Tornado Parameter (Fixed Layer) (1)", ticks: [-10, 0, 0.5, 1, 2, 3, 5, 8, 15],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_stp_fix_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "stp_fix": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_stp_eff": {
        label: "Significant Tornado Parameter (Effective Layer)",
        group: "composite",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["stp_eff"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Significant Tornado Parameter (Effective Layer)",
        make_layers(data, grid) {
            const field = data["stp_eff"];
            const cmap = new apgl.ColorMap(
                [-10, 0, 0.5, 1, 2, 3, 5, 8, 15],
                ["#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#d7eaf7", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Significant Tornado Parameter (Effective Layer) (1)", ticks: [-10, 0, 0.5, 1, 2, 3, 5, 8, 15],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_stp_eff_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "stp_eff": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_scp": {
        label: "(Right-moving) Supercell Composite Parameter",
        group: "composite",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["scp"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · (Right-moving) Supercell Composite Parameter",
        make_layers(data, grid) {
            const field = data["scp"];
            const cmap = new apgl.ColorMap(
                [-10, 0, 0.5, 1, 2, 3, 5, 8, 15],
                ["#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#d7eaf7", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "(Right-moving) Supercell Composite Parameter (1)", ticks: [-10, 0, 0.5, 1, 2, 3, 5, 8, 15],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_scp_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "scp": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_scp_left": {
        label: "(Left-moving) Supercell Composite Parameter",
        group: "composite",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["scp_left"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · (Left-moving) Supercell Composite Parameter",
        make_layers(data, grid) {
            const field = data["scp_left"];
            const cmap = new apgl.ColorMap(
                [-10, 0, 0.5, 1, 2, 3, 5, 8, 15],
                ["#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#d7eaf7", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "(Left-moving) Supercell Composite Parameter (1)", ticks: [-10, 0, 0.5, 1, 2, 3, 5, 8, 15],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_scp_left_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "scp_left": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_shp": {
        label: "Significant Hail Parameter",
        group: "composite",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["shp"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Significant Hail Parameter",
        make_layers(data, grid) {
            const field = data["shp"];
            const cmap = new apgl.ColorMap(
                [-10, 0, 0.5, 1, 2, 3, 5, 8, 15],
                ["#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#d7eaf7", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Significant Hail Parameter (1)", ticks: [-10, 0, 0.5, 1, 2, 3, 5, 8, 15],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_shp_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "shp": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_lhp": {
        label: "Large Hail Parameter",
        group: "composite",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["lhp"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Large Hail Parameter",
        make_layers(data, grid) {
            const field = data["lhp"];
            const cmap = new apgl.ColorMap(
                [-10, 0, 0.5, 1, 2, 3, 5, 8, 15],
                ["#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#d7eaf7", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Large Hail Parameter (1)", ticks: [-10, 0, 0.5, 1, 2, 3, 5, 8, 15],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_lhp_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "lhp": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_dcp": {
        label: "Derecho Composite Parameter",
        group: "composite",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["dcp"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Derecho Composite Parameter",
        make_layers(data, grid) {
            const field = data["dcp"];
            const cmap = new apgl.ColorMap(
                [-10, 0, 0.5, 1, 2, 3, 5, 8, 15],
                ["#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#d7eaf7", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Derecho Composite Parameter (1)", ticks: [-10, 0, 0.5, 1, 2, 3, 5, 8, 15],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_dcp_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "dcp": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_ehi_0_1km": {
        label: "Energy Helicity Index (0 - 1 km)",
        group: "composite",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["ehi_0_1km"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Energy Helicity Index (0 - 1 km)",
        make_layers(data, grid) {
            const field = data["ehi_0_1km"];
            const cmap = new apgl.ColorMap(
                [-10, 0, 0.5, 1, 2, 3, 5, 8, 15],
                ["#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#d7eaf7", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Energy Helicity Index (0 - 1 km) (1)", ticks: [-10, 0, 0.5, 1, 2, 3, 5, 8, 15],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_ehi_0_1km_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "ehi_0_1km": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_ehi_0_3km": {
        label: "Energy Helicity Index (0 - 3 km)",
        group: "composite",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["ehi_0_3km"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Energy Helicity Index (0 - 3 km)",
        make_layers(data, grid) {
            const field = data["ehi_0_3km"];
            const cmap = new apgl.ColorMap(
                [-10, 0, 0.5, 1, 2, 3, 5, 8, 15],
                ["#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#d7eaf7", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Energy Helicity Index (0 - 3 km) (1)", ticks: [-10, 0, 0.5, 1, 2, 3, 5, 8, 15],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_ehi_0_3km_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "ehi_0_3km": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_tmpk_2m": {
        label: "2m Air Temperature",
        group: "basic",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["tmpk_2m"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · 2m Air Temperature",
        make_layers(data, grid) {
            const field = data["tmpk_2m"].add(-273.15).multiply(9 / 5).add(32);
            const cmap = COLORMAPS.pw_t2m;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "2m Air Temperature (°F)", ticks: [-20, 0, 20, 40, 60, 80, 100, 120],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_tmpk_2m_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "tmpk_2m": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_dwpk_2m": {
        label: "2m Dewpoint Temperature",
        group: "moisture",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["dwpk_2m"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · 2m Dewpoint Temperature",
        make_layers(data, grid) {
            const field = data["dwpk_2m"].add(-273.15).multiply(9 / 5).add(32);
            const cmap = COLORMAPS.pw_t2m;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "2m Dewpoint Temperature (°F)", ticks: [-20, 0, 20, 40, 60, 80, 100, 120],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_dwpk_2m_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "dwpk_2m": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_tmwk_2m": {
        label: "2m Wetbulb Temperature",
        group: "basic",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["tmwk_2m"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · 2m Wetbulb Temperature",
        make_layers(data, grid) {
            const field = data["tmwk_2m"].add(-273.15).multiply(9 / 5).add(32);
            const cmap = COLORMAPS.pw_t2m;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "2m Wetbulb Temperature (°F)", ticks: [-20, 0, 20, 40, 60, 80, 100, 120],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_tmwk_2m_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "tmwk_2m": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_convective_tmpk": {
        label: "Convective Temperature",
        group: "basic",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["convective_tmpk"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Convective Temperature",
        make_layers(data, grid) {
            const field = data["convective_tmpk"].add(-273.15).multiply(9 / 5).add(32);
            const cmap = COLORMAPS.pw_t2m;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Convective Temperature (°F)", ticks: [-20, 0, 20, 40, 60, 80, 100, 120],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_convective_tmpk_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "convective_tmpk": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_relh_2m": {
        label: "2m Relative Humidity",
        group: "moisture",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["relh_2m"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · 2m Relative Humidity",
        make_layers(data, grid) {
            const field = data["relh_2m"];
            const cmap = new apgl.ColorMap(
                [0, 20, 40, 50, 60, 70, 80, 90, 100],
                ["#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#d7eaf7", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "2m Relative Humidity (%)", ticks: [0, 20, 40, 50, 60, 70, 80, 90, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_relh_2m_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "relh_2m": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_pwat": {
        label: "Precipitable Water",
        group: "moisture",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["pwat"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Precipitable Water",
        make_layers(data, grid) {
            const field = data["pwat"].multiply(1 / 25.4);
            const cmap = new apgl.ColorMap(
                [0, 0.25, 0.5, 0.75, 1, 1.5, 2, 2.5, 3],
                ["#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#d7eaf7", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Precipitable Water (in)", ticks: [0, 0.25, 0.5, 0.75, 1, 1.5, 2, 2.5, 3],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_pwat_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "pwat": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_pres_msl": {
        label: "Mean Sea Level Pressure",
        group: "basic",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["pres_msl"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Mean Sea Level Pressure",
        make_layers(data, grid) {
            const field = data["pres_msl"].multiply(0.01);
            const contour = new apgl.Contour(field.renderCPU(), {interval: 4, color: "#ffffff", line_width: 2});
            const labels = new apgl.ContourLabels(contour, {
                text_color: "#ffffff", halo: true, halo_color: "#000000",
                font_size: 14, density: 0.5,
                font_url_template: "/static/font/{fontstack}/{range}.pbf",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_pres_msl_0", contour),
                    new apgl.PlotLayer("sfcoa_hrrr_pres_msl_1", labels),
                ],
                colorbar: [],
                sampler: (lon, lat) => ({
                    "pres_msl": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_lapse_rate_0_1km": {
        label: "Air Temperature Lapse Rate (0 - 1 km AGL)",
        group: "lift",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["lapse_rate_0_1km"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Air Temperature Lapse Rate (0 - 1 km AGL)",
        make_layers(data, grid) {
            const field = data["lapse_rate_0_1km"];
            const cmap = new apgl.ColorMap(
                [0, 3, 4, 5, 6, 7, 8, 9, 12],
                ["#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#d7eaf7", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Air Temperature Lapse Rate (0 - 1 km AGL) (K km-1)", ticks: [0, 3, 4, 5, 6, 7, 8, 9, 12],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_lapse_rate_0_1km_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "lapse_rate_0_1km": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_lapse_rate_0_3km": {
        label: "Air Temperature Lapse Rate (0 - 3 km AGL)",
        group: "lift",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["lapse_rate_0_3km"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Air Temperature Lapse Rate (0 - 3 km AGL)",
        make_layers(data, grid) {
            const field = data["lapse_rate_0_3km"];
            const cmap = new apgl.ColorMap(
                [0, 3, 4, 5, 6, 7, 8, 9, 12],
                ["#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#d7eaf7", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Air Temperature Lapse Rate (0 - 3 km AGL) (K km-1)", ticks: [0, 3, 4, 5, 6, 7, 8, 9, 12],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_lapse_rate_0_3km_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "lapse_rate_0_3km": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_lapse_rate_3_6km": {
        label: "Air Temperature Lapse Rate (3 - 6 km AGL)",
        group: "lift",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["lapse_rate_3_6km"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Air Temperature Lapse Rate (3 - 6 km AGL)",
        make_layers(data, grid) {
            const field = data["lapse_rate_3_6km"];
            const cmap = new apgl.ColorMap(
                [0, 3, 4, 5, 6, 7, 8, 9, 12],
                ["#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#d7eaf7", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Air Temperature Lapse Rate (3 - 6 km AGL) (K km-1)", ticks: [0, 3, 4, 5, 6, 7, 8, 9, 12],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_lapse_rate_3_6km_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "lapse_rate_3_6km": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_lapse_rate_700_500hPa": {
        label: "Air Temperature Lapse Rate (700 - 500 hPa)",
        group: "lift",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["lapse_rate_700_500hPa"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Air Temperature Lapse Rate (700 - 500 hPa)",
        make_layers(data, grid) {
            const field = data["lapse_rate_700_500hPa"];
            const cmap = new apgl.ColorMap(
                [0, 3, 4, 5, 6, 7, 8, 9, 12],
                ["#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#d7eaf7", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Air Temperature Lapse Rate (700 - 500 hPa) (K km-1)", ticks: [0, 3, 4, 5, 6, 7, 8, 9, 12],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_lapse_rate_700_500hPa_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "lapse_rate_700_500hPa": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_lapse_rate_2_6km_max": {
        label: "Maximum 2km Lapse Rate in the 2 - 6 km Layer (AGL)",
        group: "lift",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["lapse_rate_2_6km_max"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Maximum 2km Lapse Rate in the 2 - 6 km Layer (AGL)",
        make_layers(data, grid) {
            const field = data["lapse_rate_2_6km_max"];
            const cmap = new apgl.ColorMap(
                [0, 3, 4, 5, 6, 7, 8, 9, 12],
                ["#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#d7eaf7", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Maximum 2km Lapse Rate in the 2 - 6 km Layer (AGL) (K km-1)", ticks: [0, 3, 4, 5, 6, 7, 8, 9, 12],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_lapse_rate_2_6km_max_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "lapse_rate_2_6km_max": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_sb_lcl_hght_agl": {
        label: "Surface Based Parcel Lifted Condensation Level Height (AGL)",
        group: "basic",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["sb_lcl_hght_agl"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Surface Based Parcel Lifted Condensation Level Height (AGL)",
        make_layers(data, grid) {
            const field = data["sb_lcl_hght_agl"];
            const cmap = new apgl.ColorMap(
                [0, 250, 500, 1000, 1500, 2000, 3000, 6000, 16000],
                ["#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#d7eaf7", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Surface Based Parcel Lifted Condensation Level Height (AGL) (m)", ticks: [0, 250, 500, 1000, 1500, 2000, 3000, 6000, 16000],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_sb_lcl_hght_agl_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "sb_lcl_hght_agl": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_ml_lcl_hght_agl": {
        label: "Mixed Layer Parcel Lifted Condensation Level Height (AGL)",
        group: "basic",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["ml_lcl_hght_agl"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Mixed Layer Parcel Lifted Condensation Level Height (AGL)",
        make_layers(data, grid) {
            const field = data["ml_lcl_hght_agl"];
            const cmap = new apgl.ColorMap(
                [0, 250, 500, 1000, 1500, 2000, 3000, 6000, 16000],
                ["#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#d7eaf7", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Mixed Layer Parcel Lifted Condensation Level Height (AGL) (m)", ticks: [0, 250, 500, 1000, 1500, 2000, 3000, 6000, 16000],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_ml_lcl_hght_agl_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "ml_lcl_hght_agl": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_mu_lcl_hght_agl": {
        label: "Most Unstable Parcel Lifted Condensation Level Height (AGL)",
        group: "basic",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["mu_lcl_hght_agl"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Most Unstable Parcel Lifted Condensation Level Height (AGL)",
        make_layers(data, grid) {
            const field = data["mu_lcl_hght_agl"];
            const cmap = new apgl.ColorMap(
                [0, 250, 500, 1000, 1500, 2000, 3000, 6000, 16000],
                ["#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#d7eaf7", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Most Unstable Parcel Lifted Condensation Level Height (AGL) (m)", ticks: [0, 250, 500, 1000, 1500, 2000, 3000, 6000, 16000],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_mu_lcl_hght_agl_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "mu_lcl_hght_agl": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_ml_lfc_hght_agl": {
        label: "Mixed Layer Parcel Level of Free Convection Height (AGL)",
        group: "basic",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["ml_lfc_hght_agl"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Mixed Layer Parcel Level of Free Convection Height (AGL)",
        make_layers(data, grid) {
            const field = data["ml_lfc_hght_agl"];
            const cmap = new apgl.ColorMap(
                [0, 250, 500, 1000, 1500, 2000, 3000, 6000, 16000],
                ["#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#d7eaf7", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Mixed Layer Parcel Level of Free Convection Height (AGL) (m)", ticks: [0, 250, 500, 1000, 1500, 2000, 3000, 6000, 16000],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_ml_lfc_hght_agl_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "ml_lfc_hght_agl": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_mu_lfc_hght_agl": {
        label: "Most Unstable Parcel Level of Free Convection Height (AGL)",
        group: "basic",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["mu_lfc_hght_agl"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Most Unstable Parcel Level of Free Convection Height (AGL)",
        make_layers(data, grid) {
            const field = data["mu_lfc_hght_agl"];
            const cmap = new apgl.ColorMap(
                [0, 250, 500, 1000, 1500, 2000, 3000, 6000, 16000],
                ["#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#d7eaf7", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Most Unstable Parcel Level of Free Convection Height (AGL) (m)", ticks: [0, 250, 500, 1000, 1500, 2000, 3000, 6000, 16000],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_mu_lfc_hght_agl_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "mu_lfc_hght_agl": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_ml_el_hght_agl": {
        label: "Mixed Layer Parcel Equilibrium Level Height (AGL)",
        group: "basic",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["ml_el_hght_agl"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Mixed Layer Parcel Equilibrium Level Height (AGL)",
        make_layers(data, grid) {
            const field = data["ml_el_hght_agl"];
            const cmap = new apgl.ColorMap(
                [0, 250, 500, 1000, 1500, 2000, 3000, 6000, 16000],
                ["#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#d7eaf7", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Mixed Layer Parcel Equilibrium Level Height (AGL) (m)", ticks: [0, 250, 500, 1000, 1500, 2000, 3000, 6000, 16000],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_ml_el_hght_agl_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "ml_el_hght_agl": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_mu_el_hght_agl": {
        label: "Most Unstable Parcel Equilibrium Level Height (AGL)",
        group: "basic",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["mu_el_hght_agl"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Most Unstable Parcel Equilibrium Level Height (AGL)",
        make_layers(data, grid) {
            const field = data["mu_el_hght_agl"];
            const cmap = new apgl.ColorMap(
                [0, 250, 500, 1000, 1500, 2000, 3000, 6000, 16000],
                ["#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#d7eaf7", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Most Unstable Parcel Equilibrium Level Height (AGL) (m)", ticks: [0, 250, 500, 1000, 1500, 2000, 3000, 6000, 16000],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_mu_el_hght_agl_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "mu_el_hght_agl": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_eil_bottom_hght_agl": {
        label: "Effective Inflow Layer Bottom Height (AGL)",
        group: "shear",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["eil_bottom_hght_agl"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Effective Inflow Layer Bottom Height (AGL)",
        make_layers(data, grid) {
            const field = data["eil_bottom_hght_agl"];
            const cmap = new apgl.ColorMap(
                [0, 250, 500, 1000, 1500, 2000, 3000, 6000, 16000],
                ["#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#d7eaf7", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Effective Inflow Layer Bottom Height (AGL) (m)", ticks: [0, 250, 500, 1000, 1500, 2000, 3000, 6000, 16000],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_eil_bottom_hght_agl_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "eil_bottom_hght_agl": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_eil_top_hght_agl": {
        label: "Effective Inflow Layer Top Height (AGL)",
        group: "shear",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["eil_top_hght_agl"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Effective Inflow Layer Top Height (AGL)",
        make_layers(data, grid) {
            const field = data["eil_top_hght_agl"];
            const cmap = new apgl.ColorMap(
                [0, 250, 500, 1000, 1500, 2000, 3000, 6000, 16000],
                ["#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#d7eaf7", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Effective Inflow Layer Top Height (AGL) (m)", ticks: [0, 250, 500, 1000, 1500, 2000, 3000, 6000, 16000],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_eil_top_hght_agl_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "eil_top_hght_agl": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_eil_depth": {
        label: "Effective Inflow Layer Depth",
        group: "shear",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["eil_depth"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Effective Inflow Layer Depth",
        make_layers(data, grid) {
            const field = data["eil_depth"];
            const cmap = new apgl.ColorMap(
                [0, 250, 500, 1000, 1500, 2000, 3000, 6000, 16000],
                ["#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#d7eaf7", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Effective Inflow Layer Depth (m)", ticks: [0, 250, 500, 1000, 1500, 2000, 3000, 6000, 16000],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_eil_depth_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "eil_depth": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_fzl_hght_agl": {
        label: "Freezing Level Height (AGL)",
        group: "basic",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["fzl_hght_agl"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Freezing Level Height (AGL)",
        make_layers(data, grid) {
            const field = data["fzl_hght_agl"];
            const cmap = new apgl.ColorMap(
                [0, 250, 500, 1000, 1500, 2000, 3000, 6000, 16000],
                ["#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#d7eaf7", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Freezing Level Height (AGL) (m)", ticks: [0, 250, 500, 1000, 1500, 2000, 3000, 6000, 16000],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_fzl_hght_agl_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "fzl_hght_agl": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_dgz_depth": {
        label: "Dendritic Growth Zone Depth",
        group: "basic",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["dgz_depth"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Dendritic Growth Zone Depth",
        make_layers(data, grid) {
            const field = data["dgz_depth"];
            const cmap = new apgl.ColorMap(
                [0, 250, 500, 1000, 1500, 2000, 3000, 6000, 16000],
                ["#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#d7eaf7", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Dendritic Growth Zone Depth (m)", ticks: [0, 250, 500, 1000, 1500, 2000, 3000, 6000, 16000],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_dgz_depth_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "dgz_depth": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_hgz_depth": {
        label: "Hail Growth Zone Layer Depth",
        group: "basic",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["hgz_depth"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Hail Growth Zone Layer Depth",
        make_layers(data, grid) {
            const field = data["hgz_depth"];
            const cmap = new apgl.ColorMap(
                [0, 250, 500, 1000, 1500, 2000, 3000, 6000, 16000],
                ["#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#d7eaf7", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Hail Growth Zone Layer Depth (m)", ticks: [0, 250, 500, 1000, 1500, 2000, 3000, 6000, 16000],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_hgz_depth_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "hgz_depth": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "sfcoa_hrrr_hght_pbl": {
        label: "Planetary Boundary Layer Height",
        group: "basic",
        available_for: ["SPC_SFCOA_HRRR"],
        data_keys: ["hght_pbl"],
        title: "{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC · SPC SFCOA-HRRR · Planetary Boundary Layer Height",
        make_layers(data, grid) {
            const field = data["hght_pbl"];
            const cmap = new apgl.ColorMap(
                [0, 250, 500, 1000, 1500, 2000, 3000, 6000, 16000],
                ["#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#d7eaf7", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Planetary Boundary Layer Height (m)", ticks: [0, 250, 500, 1000, 1500, 2000, 3000, 6000, 16000],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("sfcoa_hrrr_hght_pbl_0", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "hght_pbl": field.sampleField(lon, lat),
                }),
            };
        },
    },
};
