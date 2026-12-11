/** Dynamical.org ensemble plotting products.
 * Edit each product directly here. These plotting definitions are hand-maintained.
 */
import * as apgl from "autumnplot-gl";
import COLORMAPS from "../../config/colormaps.js";

export default {

    "dynamical_suite_temperature_850hpa_mean_spread": {
        label: "850-mb Temperature · Mean and Spread",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 850-mb Temperature · Mean and Spread",
        group: "basic",
        ensemble_tags: ["MNSD"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["temperature_850hpa_mean", "temperature_850hpa_spread"],
        make_layers(data, grid) {
            const field = data["temperature_850hpa_spread"].multiply(9 / 5);
            const cmap = new apgl.ColorMap(
                [0, 2, 4, 6, 8, 10, 15, 20, 30, 40],
                ["#00000000", "#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#00000000", overflow_color: "#7b2866"},
            );
            const mean = data["temperature_850hpa_mean"].multiply(9 / 5).add(32);
            const meanContour = new apgl.Contour(mean.renderCPU(), {
                interval: 5, color: "#242424", line_width: 2, line_style: "-",
            });
            const meanLabels = new apgl.ContourLabels(meanContour, {
                text_color: "#242424", halo: true, halo_color: "#ffffff",
                font_size: 14, density: 0.5,
                font_url_template: "/static/font/{fontstack}/{range}.pbf",
            });
            const colorbar = apgl.makeColorBar(cmap, {
                label: "850-mb Temperature · Mean and Spread (°F difference)", ticks: [0, 4, 8, 12, 20, 30, 40],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_temperature_850hpa_mean_spread", new apgl.ContourFill(field, {cmap})),
                    new apgl.PlotLayer("dynamical_suite_temperature_850hpa_mean_spread_mean_contours", meanContour),
                    new apgl.PlotLayer("dynamical_suite_temperature_850hpa_mean_spread_mean_labels", meanLabels),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "temperature_850hpa_spread": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_precipitation_type_prob_freezing_rain": {
        label: "Probability of Freezing Rain",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Probability of Freezing Rain",
        group: "winter",
        ensemble_tags: ["PR"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["precipitation_type_prob_freezing_rain"],
        make_layers(data, grid) {
            const field = data["precipitation_type_prob_freezing_rain"];
            const cmap = COLORMAPS.webnmap_probability;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Probability of Freezing Rain (%)", ticks: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_precipitation_type_prob_freezing_rain", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "precipitation_type_prob_freezing_rain": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_precipitation_type_prob_snow": {
        label: "Probability of Snow",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Probability of Snow",
        group: "winter",
        ensemble_tags: ["PR"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["precipitation_type_prob_snow"],
        make_layers(data, grid) {
            const field = data["precipitation_type_prob_snow"];
            const cmap = COLORMAPS.webnmap_probability;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Probability of Snow (%)", ticks: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_precipitation_type_prob_snow", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "precipitation_type_prob_snow": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_precipitation_type_prob_rain": {
        label: "Probability of Rain",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Probability of Rain",
        group: "winter",
        ensemble_tags: ["PR"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["precipitation_type_prob_rain"],
        make_layers(data, grid) {
            const field = data["precipitation_type_prob_rain"];
            const cmap = COLORMAPS.webnmap_probability;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Probability of Rain (%)", ticks: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_precipitation_type_prob_rain", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "precipitation_type_prob_rain": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_precipitation_type_prob_sleet": {
        label: "Probability of Sleet",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Probability of Sleet",
        group: "winter",
        ensemble_tags: ["PR"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["precipitation_type_prob_sleet"],
        make_layers(data, grid) {
            const field = data["precipitation_type_prob_sleet"];
            const cmap = COLORMAPS.webnmap_probability;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Probability of Sleet (%)", ticks: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_precipitation_type_prob_sleet", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "precipitation_type_prob_sleet": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_surface_cape_prob_gt_1000jkg": {
        label: "Probability Surface-based CAPE > 1000 J/kg",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Probability Surface-based CAPE > 1000 J/kg",
        group: "instability",
        ensemble_tags: ["PR"],
        available_for: ["DYNAMICAL_GEFS050"],
        data_keys: ["surface_cape_prob_gt_1000jkg"],
        make_layers(data, grid) {
            const field = data["surface_cape_prob_gt_1000jkg"];
            const cmap = COLORMAPS.webnmap_probability;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Probability Surface-based CAPE > 1000 J/kg (%)", ticks: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_surface_cape_prob_gt_1000jkg", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "surface_cape_prob_gt_1000jkg": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_surface_cape_prob_gt_2000jkg": {
        label: "Probability Surface-based CAPE > 2000 J/kg",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Probability Surface-based CAPE > 2000 J/kg",
        group: "instability",
        ensemble_tags: ["PR"],
        available_for: ["DYNAMICAL_GEFS050"],
        data_keys: ["surface_cape_prob_gt_2000jkg"],
        make_layers(data, grid) {
            const field = data["surface_cape_prob_gt_2000jkg"];
            const cmap = COLORMAPS.webnmap_probability;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Probability Surface-based CAPE > 2000 J/kg (%)", ticks: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_surface_cape_prob_gt_2000jkg", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "surface_cape_prob_gt_2000jkg": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_surface_cape_prob_gt_3000jkg": {
        label: "Probability Surface-based CAPE > 3000 J/kg",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Probability Surface-based CAPE > 3000 J/kg",
        group: "instability",
        ensemble_tags: ["PR"],
        available_for: ["DYNAMICAL_GEFS050"],
        data_keys: ["surface_cape_prob_gt_3000jkg"],
        make_layers(data, grid) {
            const field = data["surface_cape_prob_gt_3000jkg"];
            const cmap = COLORMAPS.webnmap_probability;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Probability Surface-based CAPE > 3000 J/kg (%)", ticks: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_surface_cape_prob_gt_3000jkg", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "surface_cape_prob_gt_3000jkg": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_surface_cape_prob_gt_4000jkg": {
        label: "Probability Surface-based CAPE > 4000 J/kg",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Probability Surface-based CAPE > 4000 J/kg",
        group: "instability",
        ensemble_tags: ["PR"],
        available_for: ["DYNAMICAL_GEFS050"],
        data_keys: ["surface_cape_prob_gt_4000jkg"],
        make_layers(data, grid) {
            const field = data["surface_cape_prob_gt_4000jkg"];
            const cmap = COLORMAPS.webnmap_probability;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Probability Surface-based CAPE > 4000 J/kg (%)", ticks: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_surface_cape_prob_gt_4000jkg", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "surface_cape_prob_gt_4000jkg": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_precipitable_water_prob_gt_1in": {
        label: "Probability Precipitable Water > 1 in",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Probability Precipitable Water > 1 in",
        group: "moisture",
        ensemble_tags: ["PR"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["precipitable_water_prob_gt_1in"],
        make_layers(data, grid) {
            const field = data["precipitable_water_prob_gt_1in"];
            const cmap = COLORMAPS.webnmap_probability;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Probability Precipitable Water > 1 in (%)", ticks: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_precipitable_water_prob_gt_1in", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "precipitable_water_prob_gt_1in": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_precipitable_water_prob_gt_2in": {
        label: "Probability Precipitable Water > 2 in",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Probability Precipitable Water > 2 in",
        group: "moisture",
        ensemble_tags: ["PR"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["precipitable_water_prob_gt_2in"],
        make_layers(data, grid) {
            const field = data["precipitable_water_prob_gt_2in"];
            const cmap = COLORMAPS.webnmap_probability;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Probability Precipitable Water > 2 in (%)", ticks: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_precipitable_water_prob_gt_2in", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "precipitable_water_prob_gt_2in": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_bulk_wind_difference_10m_500hpa_prob_gt_30kt": {
        label: "Probability 10-m to 500-mb Wind Difference > 30 kt",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Probability 10-m to 500-mb Wind Difference > 30 kt",
        group: "shear",
        ensemble_tags: ["PR"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["bulk_wind_difference_10m_500hpa_prob_gt_30kt"],
        make_layers(data, grid) {
            const field = data["bulk_wind_difference_10m_500hpa_prob_gt_30kt"];
            const cmap = COLORMAPS.webnmap_probability;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Probability 10-m to 500-mb Wind Difference > 30 kt (%)", ticks: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_bulk_wind_difference_10m_500hpa_prob_gt_30kt", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "bulk_wind_difference_10m_500hpa_prob_gt_30kt": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_bulk_wind_difference_10m_500hpa_prob_gt_40kt": {
        label: "Probability 10-m to 500-mb Wind Difference > 40 kt",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Probability 10-m to 500-mb Wind Difference > 40 kt",
        group: "shear",
        ensemble_tags: ["PR"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["bulk_wind_difference_10m_500hpa_prob_gt_40kt"],
        make_layers(data, grid) {
            const field = data["bulk_wind_difference_10m_500hpa_prob_gt_40kt"];
            const cmap = COLORMAPS.webnmap_probability;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Probability 10-m to 500-mb Wind Difference > 40 kt (%)", ticks: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_bulk_wind_difference_10m_500hpa_prob_gt_40kt", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "bulk_wind_difference_10m_500hpa_prob_gt_40kt": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_bulk_wind_difference_10m_500hpa_prob_gt_50kt": {
        label: "10-m to 500-mb Wind Difference > 50 kt",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 10-m to 500-mb Wind Difference > 50 kt",
        group: "shear",
        ensemble_tags: ["PR"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["bulk_wind_difference_10m_500hpa_prob_gt_50kt"],
        make_layers(data, grid) {
            const field = data["bulk_wind_difference_10m_500hpa_prob_gt_50kt"];
            const cmap = COLORMAPS.webnmap_probability;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "10-m to 500-mb Wind Difference > 50 kt (%)", ticks: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_bulk_wind_difference_10m_500hpa_prob_gt_50kt", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "bulk_wind_difference_10m_500hpa_prob_gt_50kt": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_srh_0_3km_prob_gt_100m2s2": {
        label: "Probability 0–3 km SRH > 100 m²/s²",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Probability 0–3 km SRH > 100 m²/s²",
        group: "shear",
        ensemble_tags: ["PR"],
        available_for: ["DYNAMICAL_GEFS050"],
        data_keys: ["srh_0_3km_prob_gt_100m2s2"],
        make_layers(data, grid) {
            const field = data["srh_0_3km_prob_gt_100m2s2"];
            const cmap = COLORMAPS.webnmap_probability;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Probability 0–3 km SRH > 100 m²/s² (%)", ticks: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_srh_0_3km_prob_gt_100m2s2", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "srh_0_3km_prob_gt_100m2s2": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_srh_0_3km_prob_gt_200m2s2": {
        label: "Probability 0–3 km SRH > 200 m²/s²",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Probability 0–3 km SRH > 200 m²/s²",
        group: "shear",
        ensemble_tags: ["PR"],
        available_for: ["DYNAMICAL_GEFS050"],
        data_keys: ["srh_0_3km_prob_gt_200m2s2"],
        make_layers(data, grid) {
            const field = data["srh_0_3km_prob_gt_200m2s2"];
            const cmap = COLORMAPS.webnmap_probability;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Probability 0–3 km SRH > 200 m²/s² (%)", ticks: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_srh_0_3km_prob_gt_200m2s2", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "srh_0_3km_prob_gt_200m2s2": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_srh_0_3km_prob_gt_300m2s2": {
        label: "Probability 0–3 km SRH > 300 m²/s²",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Probability 0–3 km SRH > 300 m²/s²",
        group: "shear",
        ensemble_tags: ["PR"],
        available_for: ["DYNAMICAL_GEFS050"],
        data_keys: ["srh_0_3km_prob_gt_300m2s2"],
        make_layers(data, grid) {
            const field = data["srh_0_3km_prob_gt_300m2s2"];
            const cmap = COLORMAPS.webnmap_probability;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Probability 0–3 km SRH > 300 m²/s² (%)", ticks: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_srh_0_3km_prob_gt_300m2s2", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "srh_0_3km_prob_gt_300m2s2": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_pressure_msl_spread": {
        label: "Spread Mean Sea Level Pressure",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Spread Mean Sea Level Pressure",
        group: "basic",
        ensemble_tags: ["SD"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["pressure_msl_spread"],
        make_layers(data, grid) {
            const field = data["pressure_msl_spread"];
            const cmap = new apgl.ColorMap(
                [0, 1, 2, 3, 4, 6, 8, 10, 15, 20],
                ["#00000000", "#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#00000000", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Spread Mean Sea Level Pressure (hPa)", ticks: [0, 2, 4, 6, 10, 15, 20],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_pressure_msl_spread", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "pressure_msl_spread": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_pressure_msl_mean_spread": {
        label: "Mean Sea Level Pressure · Mean and Spread",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Mean Sea Level Pressure · Mean and Spread",
        group: "basic",
        ensemble_tags: ["MNSD"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["pressure_msl_mean", "pressure_msl_spread"],
        make_layers(data, grid) {
            const field = data["pressure_msl_spread"];
            const cmap = new apgl.ColorMap(
                [0, 1, 2, 3, 4, 6, 8, 10, 15, 20],
                ["#00000000", "#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#00000000", overflow_color: "#7b2866"},
            );
            const mean = data["pressure_msl_mean"];
            const meanContour = new apgl.Contour(mean.renderCPU(), {
                interval: 4, color: "#242424", line_width: 2, line_style: "-",
            });
            const meanLabels = new apgl.ContourLabels(meanContour, {
                text_color: "#242424", halo: true, halo_color: "#ffffff",
                font_size: 14, density: 0.5,
                font_url_template: "/static/font/{fontstack}/{range}.pbf",
            });
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Mean Sea Level Pressure · Mean and Spread (hPa)", ticks: [0, 2, 4, 6, 10, 15, 20],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_pressure_msl_mean_spread", new apgl.ContourFill(field, {cmap})),
                    new apgl.PlotLayer("dynamical_suite_pressure_msl_mean_spread_mean_contours", meanContour),
                    new apgl.PlotLayer("dynamical_suite_pressure_msl_mean_spread_mean_labels", meanLabels),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "pressure_msl_spread": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_wind_gust_prob_gt_30kt": {
        label: "Probability Surface Wind Gust > 30 kt",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Probability Surface Wind Gust > 30 kt",
        group: "basic",
        ensemble_tags: ["PR"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["wind_gust_prob_gt_30kt"],
        make_layers(data, grid) {
            const field = data["wind_gust_prob_gt_30kt"];
            const cmap = COLORMAPS.webnmap_probability;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Probability Surface Wind Gust > 30 kt (%)", ticks: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_wind_gust_prob_gt_30kt", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "wind_gust_prob_gt_30kt": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_wind_gust_prob_gt_40kt": {
        label: "Probability Surface Wind Gust > 40 kt",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Probability Surface Wind Gust > 40 kt",
        group: "basic",
        ensemble_tags: ["PR"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["wind_gust_prob_gt_40kt"],
        make_layers(data, grid) {
            const field = data["wind_gust_prob_gt_40kt"];
            const cmap = COLORMAPS.webnmap_probability;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Probability Surface Wind Gust > 40 kt (%)", ticks: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_wind_gust_prob_gt_40kt", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "wind_gust_prob_gt_40kt": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_wind_gust_prob_gt_50kt": {
        label: "Probability Surface Wind Gust > 50 kt",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Probability Surface Wind Gust > 50 kt",
        group: "basic",
        ensemble_tags: ["PR"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["wind_gust_prob_gt_50kt"],
        make_layers(data, grid) {
            const field = data["wind_gust_prob_gt_50kt"];
            const cmap = COLORMAPS.webnmap_probability;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Probability Surface Wind Gust > 50 kt (%)", ticks: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_wind_gust_prob_gt_50kt", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "wind_gust_prob_gt_50kt": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_most_unstable_cape_prob_gt_1000jkg": {
        label: "MUCAPE > 1000 J/kg",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} MUCAPE > 1000 J/kg",
        group: "instability",
        ensemble_tags: ["PR"],
        available_for: ["DYNAMICAL_IFS_ENS"],
        data_keys: ["most_unstable_cape_prob_gt_1000jkg"],
        make_layers(data, grid) {
            const field = data["most_unstable_cape_prob_gt_1000jkg"];
            const cmap = COLORMAPS.webnmap_probability;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "MUCAPE > 1000 J/kg (%)", ticks: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_most_unstable_cape_prob_gt_1000jkg", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "most_unstable_cape_prob_gt_1000jkg": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_most_unstable_cape_prob_gt_2000jkg": {
        label: "MUCAPE > 2000 J/kg",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} MUCAPE > 2000 J/kg",
        group: "instability",
        ensemble_tags: ["PR"],
        available_for: ["DYNAMICAL_IFS_ENS"],
        data_keys: ["most_unstable_cape_prob_gt_2000jkg"],
        make_layers(data, grid) {
            const field = data["most_unstable_cape_prob_gt_2000jkg"];
            const cmap = COLORMAPS.webnmap_probability;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "MUCAPE > 2000 J/kg (%)", ticks: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_most_unstable_cape_prob_gt_2000jkg", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "most_unstable_cape_prob_gt_2000jkg": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_most_unstable_cape_prob_gt_3000jkg": {
        label: "MUCAPE > 3000 J/kg",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} MUCAPE > 3000 J/kg",
        group: "instability",
        ensemble_tags: ["PR"],
        available_for: ["DYNAMICAL_IFS_ENS"],
        data_keys: ["most_unstable_cape_prob_gt_3000jkg"],
        make_layers(data, grid) {
            const field = data["most_unstable_cape_prob_gt_3000jkg"];
            const cmap = COLORMAPS.webnmap_probability;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "MUCAPE > 3000 J/kg (%)", ticks: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_most_unstable_cape_prob_gt_3000jkg", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "most_unstable_cape_prob_gt_3000jkg": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_most_unstable_cape_prob_gt_4000jkg": {
        label: "MUCAPE > 4000 J/kg",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} MUCAPE > 4000 J/kg",
        group: "instability",
        ensemble_tags: ["PR"],
        available_for: ["DYNAMICAL_IFS_ENS"],
        data_keys: ["most_unstable_cape_prob_gt_4000jkg"],
        make_layers(data, grid) {
            const field = data["most_unstable_cape_prob_gt_4000jkg"];
            const cmap = COLORMAPS.webnmap_probability;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "MUCAPE > 4000 J/kg (%)", ticks: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_most_unstable_cape_prob_gt_4000jkg", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "most_unstable_cape_prob_gt_4000jkg": field.sampleField(lon, lat),
                }),
            };
        },
    },
};
