/** Dynamical.org precipitation plotting products.
 * Edit each product directly here. These plotting definitions are hand-maintained.
 */
import * as apgl from "autumnplot-gl";
import COLORMAPS from "../../config/colormaps.js";

export default {

    "dynamical_suite_precipitation_type_dominant": {
        label: "Dominant Precipitation Type · Precipitating Members",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Dominant Precipitation Type · Precipitating Members",
        group: "winter",
        ensemble_tags: ["MODE"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["precipitation_type_dominant"],
        make_layers(data, grid) {
            const field = data["precipitation_type_dominant"];
            const cmap = new apgl.ColorMap(
                [-0.5, 0.5, 1.5, 2.5, 3.5, 4.5, 5.5],
                ["#00000000", "#36bc45", "#66ccff", "#e357b8", "#a78aec", "#f5b84c"],
            );
            const colorbar = apgl.makePaintballKey(
                ["#707070", "#36bc45", "#66ccff", "#e357b8", "#a78aec", "#f5b84c"],
                ["Dry", "Rain", "Snow", "Freezing rain", "Sleet", "Mixed / other / tie"],
                {n_cols: 3, swatch_text_space: 165, fontface: "Trebuchet MS"},
            );
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_precipitation_type_dominant", new apgl.Raster(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "precipitation_type_dominant": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_snow_depth_mean": {
        label: "Mean Snow Depth",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Mean Snow Depth",
        group: "winter",
        ensemble_tags: ["MN"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["snow_depth_mean"],
        make_layers(data, grid) {
            const field = data["snow_depth_mean"].multiply(1000 / 25.4);
            const cmap = COLORMAPS.pw_snow || COLORMAPS.pw_qpf;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Mean Snow Depth (in snow)", ticks: [0, 1, 2, 4, 8, 12, 24, 36],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_snow_depth_mean", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "snow_depth_mean": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_snow_water_equivalent_mean": {
        label: "Mean Snow Water Equivalent",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Mean Snow Water Equivalent",
        group: "winter",
        ensemble_tags: ["MN"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["snow_water_equivalent_mean"],
        make_layers(data, grid) {
            const field = data["snow_water_equivalent_mean"].multiply(1000 / 25.4);
            const cmap = COLORMAPS.pw_snow || COLORMAPS.pw_qpf;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Mean Snow Water Equivalent (in water equivalent)", ticks: [0, 1, 2, 4, 8, 12, 24, 36],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_snow_water_equivalent_mean", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "snow_water_equivalent_mean": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_precipitation_run_total_mean": {
        label: "Mean Total Precipitation · Since Initialization",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Mean Total Precipitation · Since Initialization",
        group: "precipitation",
        ensemble_tags: ["MN"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["precipitation_run_total_mean"],
        make_layers(data, grid) {
            const field = data["precipitation_run_total_mean"].multiply(1 / 25.4);
            const cmap = COLORMAPS.pw_qpf;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Mean Total Precipitation · Since Initialization (in)", ticks: [0.01, 0.1, 0.25, 0.5, 1, 2, 4, 8],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_precipitation_run_total_mean", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "precipitation_run_total_mean": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_precipitation_run_total_max": {
        label: "Maximum Total Precipitation · Since Initialization",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Maximum Total Precipitation · Since Initialization",
        group: "precipitation",
        ensemble_tags: ["MX"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["precipitation_run_total_max"],
        make_layers(data, grid) {
            const field = data["precipitation_run_total_max"].multiply(1 / 25.4);
            const cmap = COLORMAPS.pw_qpf;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Maximum Total Precipitation · Since Initialization (in)", ticks: [0.01, 0.1, 0.25, 0.5, 1, 2, 4, 8],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_precipitation_run_total_max", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "precipitation_run_total_max": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_precipitation_interval_mean": {
        label: "Mean Precipitation · Native Interval",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Mean Precipitation · Native Interval",
        group: "precipitation",
        ensemble_tags: ["MN"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["precipitation_interval_mean"],
        make_layers(data, grid) {
            const field = data["precipitation_interval_mean"].multiply(1 / 25.4);
            const cmap = COLORMAPS.pw_qpf;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Mean Precipitation · Native Interval (in)", ticks: [0.01, 0.1, 0.25, 0.5, 1, 2, 4, 8],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_precipitation_interval_mean", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "precipitation_interval_mean": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_precipitation_interval_max": {
        label: "Maximum Precipitation · Native Interval",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Maximum Precipitation · Native Interval",
        group: "precipitation",
        ensemble_tags: ["MX"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["precipitation_interval_max"],
        make_layers(data, grid) {
            const field = data["precipitation_interval_max"].multiply(1 / 25.4);
            const cmap = COLORMAPS.pw_qpf;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Maximum Precipitation · Native Interval (in)", ticks: [0.01, 0.1, 0.25, 0.5, 1, 2, 4, 8],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_precipitation_interval_max", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "precipitation_interval_max": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_precipitation_rate_mean": {
        label: "Mean Precipitation Rate · Native-period Average",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Mean Precipitation Rate · Native-period Average",
        group: "precipitation",
        ensemble_tags: ["MN"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["precipitation_rate_mean"],
        make_layers(data, grid) {
            const field = data["precipitation_rate_mean"];
            const cmap = new apgl.ColorMap(
                [0, 0.1, 0.5, 1, 2, 5, 10, 20, 50, 100],
                ["#00000000", "#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#00000000", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Mean Precipitation Rate · Native-period Average (mm/h)", ticks: [0, 0.5, 1, 2, 5, 10, 20, 50],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_precipitation_rate_mean", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "precipitation_rate_mean": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_composite_reflectivity": {
        label: "Composite Reflectivity",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Composite Reflectivity",
        group: 'storm_attributes',
        subgroup: 'reflectivity',
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS", "DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48", "DYNAMICAL_RRFS", "DYNAMICAL_RRFS84", "DYNAMICAL_RRFS_SUBHOURLY"],
        data_keys: ["composite_reflectivity"],
        make_layers(data, grid) {
            const field = data["composite_reflectivity"];
            const cmap = COLORMAPS.pw_refl;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Composite Reflectivity (dBZ)", ticks: [0, 10, 20, 30, 40, 50, 60, 70],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_composite_reflectivity", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "composite_reflectivity": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_derived_radar_reflectivity_1000m": {
        label: "Derived Reflectivity · 1000 m",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Derived Reflectivity · 1000 m",
        group: 'storm_attributes',
        subgroup: 'reflectivity',
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS", "DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48", "DYNAMICAL_RRFS", "DYNAMICAL_RRFS84", "DYNAMICAL_RRFS_SUBHOURLY"],
        data_keys: ["derived_radar_reflectivity_1000m"],
        make_layers(data, grid) {
            const field = data["derived_radar_reflectivity_1000m"];
            const cmap = COLORMAPS.pw_refl;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Derived Reflectivity · 1000 m (dBZ)", ticks: [0, 10, 20, 30, 40, 50, 60, 70],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_derived_radar_reflectivity_1000m", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "derived_radar_reflectivity_1000m": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_precipitation_type": {
        label: "Precipitation Type",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Precipitation Type",
        group: "winter",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS", "DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48", "DYNAMICAL_RRFS", "DYNAMICAL_RRFS84", "DYNAMICAL_RRFS_SUBHOURLY"],
        data_keys: ["precipitation_type"],
        make_layers(data, grid) {
            const field = data["precipitation_type"];
            const cmap = new apgl.ColorMap(
                [-0.5, 0.5, 1.5, 2.5, 3.5, 4.5, 5.5],
                ["#00000000", "#36bc45", "#66ccff", "#e357b8", "#a78aec", "#f5b84c"],
            );
            const colorbar = apgl.makePaintballKey(
                ["#707070", "#36bc45", "#66ccff", "#e357b8", "#a78aec", "#f5b84c"],
                ["Dry", "Rain", "Snow", "Freezing rain", "Sleet", "Mixed / other / tie"],
                {n_cols: 3, swatch_text_space: 165, fontface: "Trebuchet MS"},
            );
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_precipitation_type", new apgl.Raster(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "precipitation_type": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_snow_depth": {
        label: "Snow Depth",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Snow Depth",
        group: "winter",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS", "DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48", "DYNAMICAL_RRFS", "DYNAMICAL_RRFS84"],
        data_keys: ["snow_depth"],
        make_layers(data, grid) {
            const field = data["snow_depth"].multiply(1000 / 25.4);
            const cmap = COLORMAPS.pw_snow || COLORMAPS.pw_qpf;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Snow Depth (in snow)", ticks: [0, 1, 2, 4, 8, 12, 24, 36],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_snow_depth", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "snow_depth": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_snow_water_equivalent": {
        label: "Snow Water Equivalent",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Snow Water Equivalent",
        group: "winter",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS", "DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48", "DYNAMICAL_RRFS", "DYNAMICAL_RRFS84"],
        data_keys: ["snow_water_equivalent"],
        make_layers(data, grid) {
            const field = data["snow_water_equivalent"].multiply(1000 / 25.4);
            const cmap = COLORMAPS.pw_snow || COLORMAPS.pw_qpf;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Snow Water Equivalent (in water equivalent)", ticks: [0, 1, 2, 4, 8, 12, 24, 36],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_snow_water_equivalent", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "snow_water_equivalent": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_precipitation_run_total": {
        label: "Total Precipitation · Since Initialization",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Total Precipitation · Since Initialization",
        group: "precipitation",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS", "DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48", "DYNAMICAL_RRFS", "DYNAMICAL_RRFS84", "DYNAMICAL_RRFS_SUBHOURLY"],
        data_keys: ["precipitation_run_total"],
        make_layers(data, grid) {
            const field = data["precipitation_run_total"].multiply(1 / 25.4);
            const cmap = COLORMAPS.pw_qpf;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Total Precipitation · Since Initialization (in)", ticks: [0.01, 0.1, 0.25, 0.5, 1, 2, 4, 8],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_precipitation_run_total", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "precipitation_run_total": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_precipitation_interval": {
        label: "Precipitation · Native Interval",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Precipitation · Native Interval",
        group: "precipitation",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS"],
        data_keys: ["precipitation_interval"],
        make_layers(data, grid) {
            const field = data["precipitation_interval"].multiply(1 / 25.4);
            const cmap = COLORMAPS.pw_qpf;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Precipitation · Native Interval (in)", ticks: [0.01, 0.1, 0.25, 0.5, 1, 2, 4, 8],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_precipitation_interval", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "precipitation_interval": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_precipitation_rate": {
        label: "Precipitation Rate · Instantaneous",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Precipitation Rate · Instantaneous",
        group: "precipitation",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS", "DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48", "DYNAMICAL_RRFS", "DYNAMICAL_RRFS84", "DYNAMICAL_RRFS_SUBHOURLY"],
        data_keys: ["precipitation_rate"],
        make_layers(data, grid) {
            const field = data["precipitation_rate"];
            const cmap = new apgl.ColorMap(
                [0, 0.1, 0.5, 1, 2, 5, 10, 20, 50, 100],
                ["#00000000", "#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#00000000", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Precipitation Rate · Instantaneous (mm/h)", ticks: [0, 0.5, 1, 2, 5, 10, 20, 50],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_precipitation_rate", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "precipitation_rate": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_total_snowfall": {
        label: "Total Snowfall · Since Initialization",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Total Snowfall · Since Initialization",
        group: "winter",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48", "DYNAMICAL_RRFS", "DYNAMICAL_RRFS84", "DYNAMICAL_RRFS_SUBHOURLY"],
        data_keys: ["total_snowfall"],
        make_layers(data, grid) {
            const field = data["total_snowfall"].multiply(1000 / 25.4);
            const cmap = COLORMAPS.pw_snow || COLORMAPS.pw_qpf;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Total Snowfall · Since Initialization (in snow)", ticks: [0, 1, 2, 4, 8, 12, 24, 36],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_total_snowfall", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "total_snowfall": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_snowfall_water_equivalent": {
        label: "Snowfall Water Equivalent · Preceding Hour",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Snowfall Water Equivalent · Preceding Hour",
        group: "winter",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48", "DYNAMICAL_RRFS", "DYNAMICAL_RRFS84"],
        data_keys: ["snowfall_water_equivalent"],
        make_layers(data, grid) {
            const field = data["snowfall_water_equivalent"].multiply(1000 / 25.4);
            const cmap = COLORMAPS.pw_snow || COLORMAPS.pw_qpf;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Snowfall Water Equivalent · Preceding Hour (in water equivalent)", ticks: [0, 1, 2, 4, 8, 12, 24, 36],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_snowfall_water_equivalent", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "snowfall_water_equivalent": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_snowfall_water_equivalent_run_total": {
        label: "Snowfall Water Equivalent · Since Initialization",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Snowfall Water Equivalent · Since Initialization",
        group: "winter",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48", "DYNAMICAL_RRFS", "DYNAMICAL_RRFS84", "DYNAMICAL_RRFS_SUBHOURLY"],
        data_keys: ["snowfall_water_equivalent_run_total"],
        make_layers(data, grid) {
            const field = data["snowfall_water_equivalent_run_total"].multiply(1000 / 25.4);
            const cmap = COLORMAPS.pw_snow || COLORMAPS.pw_qpf;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Snowfall Water Equivalent · Since Initialization (in water equivalent)", ticks: [0, 1, 2, 4, 8, 12, 24, 36],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_snowfall_water_equivalent_run_total", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "snowfall_water_equivalent_run_total": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_hourly_maximum_reflectivity_1km": {
        label: "Hourly Maximum Reflectivity · 1 km",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Hourly Maximum Reflectivity · 1 km",
        group: 'storm_attributes',
        subgroup: 'reflectivity',
        ensemble_tags: [],
        available_for: ["DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48", "DYNAMICAL_RRFS", "DYNAMICAL_RRFS84"],
        data_keys: ["hourly_maximum_reflectivity_1km"],
        make_layers(data, grid) {
            const field = data["hourly_maximum_reflectivity_1km"];
            const cmap = COLORMAPS.pw_refl;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Hourly Maximum Reflectivity · 1 km (dBZ)", ticks: [0, 10, 20, 30, 40, 50, 60, 70],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_hourly_maximum_reflectivity_1km", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "hourly_maximum_reflectivity_1km": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_maximum_hail_diameter_surface": {
        label: "Hourly Maximum Hail Diameter · Surface",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Hourly Maximum Hail Diameter · Surface",
        group: 'storm_attributes',
        subgroup: 'hail',
        ensemble_tags: [],
        available_for: ["DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48", "DYNAMICAL_RRFS", "DYNAMICAL_RRFS84"],
        data_keys: ["maximum_hail_diameter_surface"],
        make_layers(data, grid) {
            const field = data["maximum_hail_diameter_surface"];
            const cmap = new apgl.ColorMap(
                [0, 0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 5],
                ["#00000000", "#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#00000000", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Hourly Maximum Hail Diameter · Surface (in)", ticks: [0, 0.25, 0.5, 1, 1.5, 2, 3, 5],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_maximum_hail_diameter_surface", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "maximum_hail_diameter_surface": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_maximum_hail_diameter_atmosphere": {
        label: "Hourly Maximum Hail Diameter · Column",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Hourly Maximum Hail Diameter · Column",
        group: 'storm_attributes',
        subgroup: 'hail',
        ensemble_tags: [],
        available_for: ["DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48"],
        data_keys: ["maximum_hail_diameter_atmosphere"],
        make_layers(data, grid) {
            const field = data["maximum_hail_diameter_atmosphere"];
            const cmap = new apgl.ColorMap(
                [0, 0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 5],
                ["#00000000", "#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#00000000", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Hourly Maximum Hail Diameter · Column (in)", ticks: [0, 0.25, 0.5, 1, 1.5, 2, 3, 5],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_maximum_hail_diameter_atmosphere", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "maximum_hail_diameter_atmosphere": field.sampleField(lon, lat),
                }),
            };
        },
    },
};
