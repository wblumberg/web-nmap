/** Dynamical.org surface plotting products.
 * Edit each product directly here. These plotting definitions are hand-maintained.
 */
import * as apgl from "autumnplot-gl";
import COLORMAPS from "../../config/colormaps.js";
import {SimplifiedContour} from 'autumnplot-gl-extensions/src/SimplifiedContour.js';

const MS_TO_KT = 3600 / 1852;

export default {

    "dynamical_suite_temperature_850hpa_mean": {
        label: "Mean 850-mb Temperature",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Mean 850-mb Temperature",
        group: "basic",
        ensemble_tags: ["MN"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["temperature_850hpa_mean"],
        make_layers(data, grid) {
            const field = data["temperature_850hpa_mean"].multiply(9 / 5).add(32);
            const cmap = COLORMAPS.pw_t2m;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Mean 850-mb Temperature (°F)", ticks: [-40, -20, 0, 20, 40, 60, 80, 100, 120],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_temperature_850hpa_mean", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "temperature_850hpa_mean": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_temperature_850hpa_max": {
        label: "Maximum 850-mb Temperature",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Maximum 850-mb Temperature",
        group: "basic",
        ensemble_tags: ["MX"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["temperature_850hpa_max"],
        make_layers(data, grid) {
            const field = data["temperature_850hpa_max"].multiply(9 / 5).add(32);
            const cmap = COLORMAPS.pw_t2m;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Maximum 850-mb Temperature (°F)", ticks: [-40, -20, 0, 20, 40, 60, 80, 100, 120],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_temperature_850hpa_max", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "temperature_850hpa_max": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_temperature_2m_mean": {
        label: "Mean 2-m Temperature",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Mean 2-m Temperature",
        group: "basic",
        ensemble_tags: ["MN"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["temperature_2m_mean"],
        make_layers(data, grid) {
            const field = data["temperature_2m_mean"].multiply(9 / 5).add(32);
            const cmap = COLORMAPS.pw_t2m;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Mean 2-m Temperature (°F)", ticks: [-40, -20, 0, 20, 40, 60, 80, 100, 120],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_temperature_2m_mean", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "temperature_2m_mean": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_temperature_2m_max": {
        label: "Maximum 2-m Temperature",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Maximum 2-m Temperature",
        group: "basic",
        ensemble_tags: ["MX"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["temperature_2m_max"],
        make_layers(data, grid) {
            const field = data["temperature_2m_max"].multiply(9 / 5).add(32);
            const cmap = COLORMAPS.pw_t2m;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Maximum 2-m Temperature (°F)", ticks: [-40, -20, 0, 20, 40, 60, 80, 100, 120],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_temperature_2m_max", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "temperature_2m_max": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_dewpoint_2m_mean": {
        label: "Mean 2-m Dewpoint",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Mean 2-m Dewpoint",
        group: "moisture",
        ensemble_tags: ["MN"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["dewpoint_2m_mean"],
        make_layers(data, grid) {
            const field = data["dewpoint_2m_mean"].multiply(9 / 5).add(32);
            const cmap = COLORMAPS.pw_td2m || COLORMAPS.pw_t2m;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Mean 2-m Dewpoint (°F)", ticks: [-20, 0, 20, 40, 60, 80],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_dewpoint_2m_mean", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "dewpoint_2m_mean": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_pressure_msl_mean": {
        label: "Mean Mean Sea Level Pressure",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Mean Mean Sea Level Pressure",
        group: "overlays",
        ensemble_tags: ["MN"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["pressure_msl_mean"],
        make_layers(data, grid) {
            const field = data["pressure_msl_mean"];
            const fieldContour = new apgl.Contour(field.renderCPU(), {
                interval: 4, color: "#ffffff", line_width: 2, line_style: "-",
            });
            const fieldLabels = new apgl.ContourLabels(fieldContour, {
                text_color: "#ffffff", halo: true, halo_color: "#000000",
                font_size: 14, density: 0.5,
                font_url_template: "/static/font/{fontstack}/{range}.pbf",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_pressure_msl_mean_contours", fieldContour),
                    new apgl.PlotLayer("dynamical_suite_pressure_msl_mean_labels", fieldLabels),
                ],
                colorbar: [],
                sampler: (lon, lat) => ({
                    "pressure_msl_mean": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_relative_humidity_2m_mean": {
        label: "Mean 2-m Relative Humidity",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Mean 2-m Relative Humidity",
        group: "moisture",
        ensemble_tags: ["MN"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["relative_humidity_2m_mean"],
        make_layers(data, grid) {
            const field = data["relative_humidity_2m_mean"];
            const cmap = new apgl.ColorMap(
                [0, 10, 20, 30, 40, 50, 60, 70, 85, 100],
                ["#ffffff", "#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#00000000", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Mean 2-m Relative Humidity (%)", ticks: [0, 20, 40, 60, 80, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_relative_humidity_2m_mean", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "relative_humidity_2m_mean": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_wind_10m_mean": {
        label: "Mean 10-m Winds",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Mean 10-m Winds",
        group: "overlays",
        ensemble_tags: ["MN"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["wind_u_10m_mean", "wind_v_10m_mean"],
        make_layers(data, grid) {
            // Keep knot conversion on the GPU so barbs thin the raw fields first.
            const u = data["wind_u_10m_mean"].multiply(MS_TO_KT);
            const v = data["wind_v_10m_mean"].multiply(MS_TO_KT);
            const wind = new apgl.ComputedVectorField(u, v, {relative_to: "earth"});
            const barbs = new apgl.Barbs(wind, {
                color: "#ffffff", thin_fac: grid.ni > 200 ? 256 : 128,
                line_width: 1.5, barb_size_multiplier: 0.8,
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_wind_10m_mean", barbs),
                ],
                colorbar: [],
                sampler: (lon, lat) => ({
                    "wind_u_10m_mean": u.sampleField(lon, lat),
                    "wind_v_10m_mean": v.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_temperature_925hpa": {
        label: "925-mb Temperature",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 925-mb Temperature",
        group: "basic",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS"],
        data_keys: ["temperature_925hpa"],
        make_layers(data, grid) {
            const field = data["temperature_925hpa"].multiply(9 / 5).add(32);
            const cmap = COLORMAPS.pw_t2m;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "925-mb Temperature (°F)", ticks: [-40, -20, 0, 20, 40, 60, 80, 100, 120],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_temperature_925hpa", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "temperature_925hpa": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_temperature_850hpa": {
        label: "850-mb Temperature",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 850-mb Temperature",
        group: "basic",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS"],
        data_keys: ["temperature_850hpa"],
        make_layers(data, grid) {
            const field = data["temperature_850hpa"].multiply(9 / 5).add(32);
            const cmap = COLORMAPS.pw_t2m;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "850-mb Temperature (°F)", ticks: [-40, -20, 0, 20, 40, 60, 80, 100, 120],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_temperature_850hpa", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "temperature_850hpa": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_temperature_700hpa": {
        label: "700-mb Temperature",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 700-mb Temperature",
        group: "basic",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS"],
        data_keys: ["temperature_700hpa"],
        make_layers(data, grid) {
            const field = data["temperature_700hpa"].multiply(9 / 5).add(32);
            const cmap = COLORMAPS.pw_t2m;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "700-mb Temperature (°F)", ticks: [-40, -20, 0, 20, 40, 60, 80, 100, 120],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_temperature_700hpa", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "temperature_700hpa": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_temperature_500hpa": {
        label: "500-mb Temperature",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 500-mb Temperature",
        group: "basic",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS"],
        data_keys: ["temperature_500hpa"],
        make_layers(data, grid) {
            const field = data["temperature_500hpa"].multiply(9 / 5).add(32);
            const cmap = COLORMAPS.pw_t2m;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "500-mb Temperature (°F)", ticks: [-40, -20, 0, 20, 40, 60, 80, 100, 120],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_temperature_500hpa", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "temperature_500hpa": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_temperature_300hpa": {
        label: "300-mb Temperature",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 300-mb Temperature",
        group: "basic",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS"],
        data_keys: ["temperature_300hpa"],
        make_layers(data, grid) {
            const field = data["temperature_300hpa"].multiply(9 / 5).add(32);
            const cmap = COLORMAPS.pw_t2m;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "300-mb Temperature (°F)", ticks: [-40, -20, 0, 20, 40, 60, 80, 100, 120],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_temperature_300hpa", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "temperature_300hpa": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_temperature_2m": {
        label: "2-m Temperature",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 2-m Temperature",
        group: "basic",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS", "DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48", "DYNAMICAL_RRFS", "DYNAMICAL_RRFS84", "DYNAMICAL_RRFS_SUBHOURLY"],
        data_keys: ["temperature_2m"],
        make_layers(data, grid) {
            const field = data["temperature_2m"].multiply(9 / 5).add(32);
            const cmap = COLORMAPS.pw_t2m;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "2-m Temperature (°F)", ticks: [-40, -20, 0, 20, 40, 60, 80, 100, 120],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_temperature_2m", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "temperature_2m": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_haines_index": {
        label: "Surface Haines Index",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Surface Haines Index",
        group: "fire_weather",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS"],
        data_keys: ["haines_index"],
        make_layers(data, grid) {
            const field = data["haines_index"];
            const cmap = new apgl.ColorMap(
                [1.5, 2.5, 3.5, 4.5, 5.5, 6.5],
                ["#8dd3c7", "#b3de69", "#ffffb3", "#fdb462", "#fb8072"],
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Surface Haines Index (index)", ticks: [2, 3, 4, 5, 6],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_haines_index", new apgl.Raster(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "haines_index": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_storm_motion": {
        label: "Storm Motion · 0–6 km",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Storm Motion · 0–6 km",
        group: "shear",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS"],
        data_keys: ["storm_motion_u", "storm_motion_v"],
        make_layers(data, grid) {
            // Keep knot conversion on the GPU so barbs thin the raw fields first.
            const u = data["storm_motion_u"].multiply(MS_TO_KT);
            const v = data["storm_motion_v"].multiply(MS_TO_KT);
            const wind = new apgl.ComputedVectorField(u, v, {relative_to: "earth"});
            const barbs = new apgl.Barbs(wind, {
                color: "#ffffff", thin_fac: grid.ni > 200 ? 256 : 128,
                line_width: 1.5, barb_size_multiplier: 0.8,
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_storm_motion", barbs),
                ],
                colorbar: [],
                sampler: (lon, lat) => ({
                    "storm_motion_u": u.sampleField(lon, lat),
                    "storm_motion_v": v.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_dewpoint_2m": {
        label: "2-m Dewpoint",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 2-m Dewpoint",
        group: "moisture",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS", "DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48", "DYNAMICAL_RRFS", "DYNAMICAL_RRFS84", "DYNAMICAL_RRFS_SUBHOURLY"],
        data_keys: ["dewpoint_2m"],
        make_layers(data, grid) {
            const field = data["dewpoint_2m"].multiply(9 / 5).add(32);
            const cmap = COLORMAPS.pw_td2m || COLORMAPS.pw_t2m;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "2-m Dewpoint (°F)", ticks: [-20, 0, 20, 40, 60, 80],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_dewpoint_2m", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "dewpoint_2m": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_surface_cape": {
        label: "Surface-based CAPE",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Surface-based CAPE",
        group: "instability",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS", "DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48", "DYNAMICAL_RRFS", "DYNAMICAL_RRFS84"],
        data_keys: ["surface_cape"],
        make_layers(data, grid) {
            const field = data["surface_cape"];
            const cmap = COLORMAPS.webnmap_cape;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Surface-based CAPE (J/kg)", ticks: [0, 500, 1000, 2000, 3000, 4000, 5000, 6000],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_surface_cape", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "surface_cape": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_precipitable_water": {
        label: "Precipitable Water",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Precipitable Water",
        group: "moisture",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS"],
        data_keys: ["precipitable_water"],
        make_layers(data, grid) {
            const field = data["precipitable_water"];
            const cmap = new apgl.ColorMap(
                [0, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3],
                ["#ffffff", "#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#00000000", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Precipitable Water (in)", ticks: [0, 0.5, 1, 1.5, 2, 2.5, 3],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_precipitable_water", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "precipitable_water": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_srh_0_3km": {
        label: "0–3 km SRH",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 0–3 km SRH",
        group: "shear",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS", "DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48", "DYNAMICAL_RRFS", "DYNAMICAL_RRFS84"],
        data_keys: ["srh_0_3km"],
        make_layers(data, grid) {
            const field = data["srh_0_3km"];
            const cmap = COLORMAPS.webnmap_srh;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "0–3 km SRH (m²/s²)", ticks: [-200, -100, 0, 100, 200, 300, 400, 600],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_srh_0_3km", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "srh_0_3km": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_pressure_msl": {
        label: "Mean Sea Level Pressure",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Mean Sea Level Pressure",
        group: "overlays",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS", "DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48", "DYNAMICAL_RRFS", "DYNAMICAL_RRFS84", "DYNAMICAL_RRFS_SUBHOURLY"],
        data_keys: ["pressure_msl"],
        make_layers(data, grid) {
            const field = data["pressure_msl"];
            const fieldContour = new SimplifiedContour(field.renderCPU(), {
                interval: 4, color: "#ffffff", line_width: 2, line_style: "-",
            });
            const fieldLabels = new apgl.ContourLabels({getContours: () => fieldContour.getLabelContours()}, {
                text_color: "#ffffff", halo: true, halo_color: "#000000",
                font_size: 14, density: 0.5,
                font_url_template: "/static/font/{fontstack}/{range}.pbf",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_pressure_msl_contours", fieldContour),
                    new apgl.PlotLayer("dynamical_suite_pressure_msl_labels", fieldLabels),
                ],
                colorbar: [],
                sampler: (lon, lat) => ({
                    "pressure_msl": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_relative_humidity_2m": {
        label: "2-m Relative Humidity",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 2-m Relative Humidity",
        group: "moisture",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS", "DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48", "DYNAMICAL_RRFS", "DYNAMICAL_RRFS84", "DYNAMICAL_RRFS_SUBHOURLY"],
        data_keys: ["relative_humidity_2m"],
        make_layers(data, grid) {
            const field = data["relative_humidity_2m"];
            const cmap = new apgl.ColorMap(
                [0, 10, 20, 30, 40, 50, 60, 70, 85, 100],
                ["#ffffff", "#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#00000000", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "2-m Relative Humidity (%)", ticks: [0, 20, 40, 60, 80, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_relative_humidity_2m", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "relative_humidity_2m": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_wind_10m": {
        label: "10-m Winds",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 10-m Winds",
        group: "overlays",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS"],
        data_keys: ["wind_u_10m", "wind_v_10m"],
        make_layers(data, grid) {
            // Keep knot conversion on the GPU so barbs thin the raw fields first.
            const u = data["wind_u_10m"].multiply(MS_TO_KT);
            const v = data["wind_v_10m"].multiply(MS_TO_KT);
            const wind = new apgl.ComputedVectorField(u, v, {relative_to: "earth"});
            const barbs = new apgl.Barbs(wind, {
                color: "#ffffff", thin_fac: grid.ni > 200 ? 256 : 128,
                line_width: 1.5, barb_size_multiplier: 0.8,
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_wind_10m", barbs),
                ],
                colorbar: [],
                sampler: (lon, lat) => ({
                    "wind_u_10m": u.sampleField(lon, lat),
                    "wind_v_10m": v.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_wind_gust": {
        label: "Surface Wind Gust",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Surface Wind Gust",
        group: 'storm_attributes',
        subgroup: 'surface_winds',
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS"],
        data_keys: ["wind_gust"],
        make_layers(data, grid) {
            const field = data["wind_gust"];
            const cmap = COLORMAPS.scatterometer_wind_speed || COLORMAPS.pw_speed500mb;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Surface Wind Gust (kt)", ticks: [0, 10, 20, 30, 40, 50, 75, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_wind_gust", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "wind_gust": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_pbl_height": {
        label: "Planetary Boundary Layer Height",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Planetary Boundary Layer Height",
        group: "basic",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48", "DYNAMICAL_RRFS", "DYNAMICAL_RRFS84"],
        data_keys: ["pbl_height"],
        make_layers(data, grid) {
            const field = data["pbl_height"];
            const cmap = new apgl.ColorMap(
                [0, 100, 250, 500, 750, 1000, 1500, 2000, 3000, 5000],
                ["#ffffff", "#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#00000000", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Planetary Boundary Layer Height (m AGL)", ticks: [0, 250, 500, 1000, 2000, 3000, 5000],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_pbl_height", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "pbl_height": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_aerosol_optical_thickness": {
        label: "Aerosol Optical Thickness",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Aerosol Optical Thickness",
        group: "composite",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48", "DYNAMICAL_RRFS", "DYNAMICAL_RRFS84"],
        data_keys: ["aerosol_optical_thickness"],
        make_layers(data, grid) {
            const field = data["aerosol_optical_thickness"];
            const cmap = COLORMAPS.webnmap_aot;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Aerosol Optical Thickness (AOT)", ticks: [0, 0.1, 0.2, 0.4, 0.6, 1, 1.5, 2, 3],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_aerosol_optical_thickness", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "aerosol_optical_thickness": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_column_integrated_mass_density": {
        label: "Column Integrated Smoke Mass Density",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Column Integrated Smoke Mass Density",
        group: "composite",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48"],
        data_keys: ["column_integrated_mass_density"],
        make_layers(data, grid) {
            const field = data["column_integrated_mass_density"].multiply(1e6);
            const cmap = COLORMAPS.webnmap_column_smoke;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Column Integrated Smoke Mass Density (mg/m²)", ticks: [0, 1, 2, 3.5, 5, 6.5, 8, 10],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_column_integrated_mass_density", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "column_integrated_mass_density": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_smoke_mass_density_8m": {
        label: "8-m Smoke Concentration",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 8-m Smoke Concentration",
        group: "composite",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48"],
        data_keys: ["smoke_mass_density_8m"],
        make_layers(data, grid) {
            const field = data["smoke_mass_density_8m"];
            const cmap = COLORMAPS.webnmap_smoke_concentration;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "8-m Smoke Concentration (µg/m³)", ticks: [0, 5, 10, 20, 35, 55, 100, 150, 250],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_smoke_mass_density_8m", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "smoke_mass_density_8m": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_most_unstable_cape": {
        label: "Most-unstable CAPE · Lowest 300 hPa",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Most-unstable CAPE · Lowest 300 hPa",
        group: "instability",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48", "DYNAMICAL_RRFS", "DYNAMICAL_RRFS84"],
        data_keys: ["most_unstable_cape"],
        make_layers(data, grid) {
            const field = data["most_unstable_cape"];
            const cmap = COLORMAPS.webnmap_cape;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Most-unstable CAPE · Lowest 300 hPa (J/kg)", ticks: [0, 500, 1000, 2000, 3000, 4000, 5000, 6000],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_most_unstable_cape", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "most_unstable_cape": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_mixed_layer_cape": {
        label: "Mixed-layer CAPE · Lowest 90 hPa",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Mixed-layer CAPE · Lowest 90 hPa",
        group: "instability",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48", "DYNAMICAL_RRFS", "DYNAMICAL_RRFS84"],
        data_keys: ["mixed_layer_cape"],
        make_layers(data, grid) {
            const field = data["mixed_layer_cape"];
            const cmap = COLORMAPS.webnmap_cape;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Mixed-layer CAPE · Lowest 90 hPa (J/kg)", ticks: [0, 500, 1000, 2000, 3000, 4000, 5000, 6000],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_mixed_layer_cape", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "mixed_layer_cape": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_cape_0_3km": {
        label: "0–3 km CAPE",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 0–3 km CAPE",
        group: "instability",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48", "DYNAMICAL_RRFS", "DYNAMICAL_RRFS84"],
        data_keys: ["cape_0_3km"],
        make_layers(data, grid) {
            const field = data["cape_0_3km"];
            const cmap = COLORMAPS.webnmap_cape;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "0–3 km CAPE (J/kg)", ticks: [0, 500, 1000, 2000, 3000, 4000, 5000, 6000],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_cape_0_3km", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "cape_0_3km": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_srh_0_1km": {
        label: "0–1 km SRH",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 0–1 km SRH",
        group: "shear",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48", "DYNAMICAL_RRFS", "DYNAMICAL_RRFS84"],
        data_keys: ["srh_0_1km"],
        make_layers(data, grid) {
            const field = data["srh_0_1km"];
            const cmap = COLORMAPS.webnmap_srh;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "0–1 km SRH (m²/s²)", ticks: [-200, -100, 0, 100, 200, 300, 400, 600],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_srh_0_1km", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "srh_0_1km": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_effective_layer_srh": {
        label: "Effective Layer Storm Relative Helicity",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Effective Layer Storm Relative Helicity",
        group: "shear",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48", "DYNAMICAL_RRFS", "DYNAMICAL_RRFS84"],
        data_keys: ["effective_layer_srh"],
        make_layers(data, grid) {
            const field = data["effective_layer_srh"];
            const cmap = COLORMAPS.webnmap_srh;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Effective Layer Storm Relative Helicity (m²/s²)", ticks: [-200, -100, 0, 100, 200, 300, 400, 600],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_effective_layer_srh", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "effective_layer_srh": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_maximum_downward_velocity": {
        label: "Hourly Maximum Downward Velocity · 100–1000 hPa",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Hourly Maximum Downward Velocity · 100–1000 hPa",
        group: 'storm_attributes',
        subgroup: 'downdraft_speed',
        ensemble_tags: [],
        available_for: ["DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48", "DYNAMICAL_RRFS", "DYNAMICAL_RRFS84"],
        data_keys: ["maximum_downward_velocity"],
        make_layers(data, grid) {
            const field = data["maximum_downward_velocity"];
            const cmap = new apgl.ColorMap(
                [-100, -50, -25, -10, -2, 2, 10, 25, 50, 100],
                ["#ffffff", "#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#00000000", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Hourly Maximum Downward Velocity · 100–1000 hPa (m/s)", ticks: [-100, -50, -25, 0, 25, 50, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_maximum_downward_velocity", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "maximum_downward_velocity": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_maximum_upward_velocity": {
        label: "Hourly Maximum Upward Velocity · 100–1000 hPa",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Hourly Maximum Upward Velocity · 100–1000 hPa",
        group: 'storm_attributes',
        subgroup: 'updraft_speed',
        ensemble_tags: [],
        available_for: ["DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48", "DYNAMICAL_RRFS", "DYNAMICAL_RRFS84"],
        data_keys: ["maximum_upward_velocity"],
        make_layers(data, grid) {
            const field = data["maximum_upward_velocity"];
            const cmap = new apgl.ColorMap(
                [-100, -50, -25, -10, -2, 2, 10, 25, 50, 100],
                ["#ffffff", "#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#00000000", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Hourly Maximum Upward Velocity · 100–1000 hPa (m/s)", ticks: [-100, -50, -25, 0, 25, 50, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_maximum_upward_velocity", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "maximum_upward_velocity": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_max_min_updraft_helicity_0_2km": {
        label: "Hourly Max and Min Updraft Helicity · 0–2km",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Hourly Max and Min Updraft Helicity · 0–2km",
        group: 'storm_attributes',
        subgroup: 'updraft_helicity',
        ensemble_tags: [],
        available_for: ["DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48"],
        data_keys: ["maximum_updraft_helicity_0_2km", "minimum_updraft_helicity_0_2km"],
        make_layers(data, grid) {
            const field0 = data["maximum_updraft_helicity_0_2km"];
            const cmap0 = COLORMAPS.href_maxuh;
            const colorbar0 = apgl.makeColorBar(cmap0, {
                label: "Hourly Max and Min Updraft Helicity · 0–2km · Max (m²/s²)", ticks: [25, 50, 100, 200, 300, 500, 1000],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            const field1 = data["minimum_updraft_helicity_0_2km"];
            const cmap1 = COLORMAPS.href_minuh;
            const colorbar1 = apgl.makeColorBar(cmap1, {
                label: "Hourly Max and Min Updraft Helicity · 0–2km · Min (m²/s²)", ticks: [-250, -200, -150, -100, -75, -50, -25, -12.5],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_max_min_updraft_helicity_0_2km_0", new apgl.ContourFill(field0, {cmap: cmap0})),
                    new apgl.PlotLayer("dynamical_suite_max_min_updraft_helicity_0_2km_1", new apgl.ContourFill(field1, {cmap: cmap1})),
                ],
                colorbar: [colorbar0, colorbar1],
                sampler: (lon, lat) => ({
                    "maximum_updraft_helicity_0_2km": field0.sampleField(lon, lat),
                    "minimum_updraft_helicity_0_2km": field1.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_max_min_updraft_helicity_0_3km": {
        label: "Hourly Max and Min Updraft Helicity · 0–3km",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Hourly Max and Min Updraft Helicity · 0–3km",
        group: 'storm_attributes',
        subgroup: 'updraft_helicity',
        ensemble_tags: [],
        available_for: ["DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48", "DYNAMICAL_RRFS", "DYNAMICAL_RRFS84"],
        data_keys: ["maximum_updraft_helicity_0_3km", "minimum_updraft_helicity_0_3km"],
        make_layers(data, grid) {
            const field0 = data["maximum_updraft_helicity_0_3km"];
            const cmap0 = COLORMAPS.href_maxuh;
            const colorbar0 = apgl.makeColorBar(cmap0, {
                label: "Hourly Max and Min Updraft Helicity · 0–3km · Max (m²/s²)", ticks: [25, 50, 100, 200, 300, 500, 1000],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            const field1 = data["minimum_updraft_helicity_0_3km"];
            const cmap1 = COLORMAPS.href_minuh;
            const colorbar1 = apgl.makeColorBar(cmap1, {
                label: "Hourly Max and Min Updraft Helicity · 0–3km · Min (m²/s²)", ticks: [-250, -200, -150, -100, -75, -50, -25, -12.5],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_max_min_updraft_helicity_0_3km_0", new apgl.ContourFill(field0, {cmap: cmap0})),
                    new apgl.PlotLayer("dynamical_suite_max_min_updraft_helicity_0_3km_1", new apgl.ContourFill(field1, {cmap: cmap1})),
                ],
                colorbar: [colorbar0, colorbar1],
                sampler: (lon, lat) => ({
                    "maximum_updraft_helicity_0_3km": field0.sampleField(lon, lat),
                    "minimum_updraft_helicity_0_3km": field1.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_max_min_updraft_helicity_2_5km": {
        label: "Hourly Max and Min Updraft Helicity · 2–5km",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Hourly Max and Min Updraft Helicity · 2–5km",
        group: 'storm_attributes',
        subgroup: 'updraft_helicity',
        ensemble_tags: [],
        available_for: ["DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48", "DYNAMICAL_RRFS", "DYNAMICAL_RRFS84"],
        data_keys: ["maximum_updraft_helicity_2_5km", "minimum_updraft_helicity_2_5km"],
        make_layers(data, grid) {
            const field0 = data["maximum_updraft_helicity_2_5km"];
            const cmap0 = COLORMAPS.href_maxuh;
            const colorbar0 = apgl.makeColorBar(cmap0, {
                label: "Hourly Max and Min Updraft Helicity · 2–5km · Max (m²/s²)", ticks: [25, 50, 100, 200, 300, 500, 1000],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            const field1 = data["minimum_updraft_helicity_2_5km"];
            const cmap1 = COLORMAPS.href_minuh;
            const colorbar1 = apgl.makeColorBar(cmap1, {
                label: "Hourly Max and Min Updraft Helicity · 2–5km · Min (m²/s²)", ticks: [-250, -200, -150, -100, -75, -50, -25, -12.5],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_max_min_updraft_helicity_2_5km_0", new apgl.ContourFill(field0, {cmap: cmap0})),
                    new apgl.PlotLayer("dynamical_suite_max_min_updraft_helicity_2_5km_1", new apgl.ContourFill(field1, {cmap: cmap1})),
                ],
                colorbar: [colorbar0, colorbar1],
                sampler: (lon, lat) => ({
                    "maximum_updraft_helicity_2_5km": field0.sampleField(lon, lat),
                    "minimum_updraft_helicity_2_5km": field1.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_maximum_wind_speed_10m": {
        label: "Hourly Maximum 10-m Wind Speed",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Hourly Maximum 10-m Wind Speed",
        group: 'storm_attributes',
        subgroup: 'surface_winds',
        ensemble_tags: [],
        available_for: ["DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48", "DYNAMICAL_RRFS", "DYNAMICAL_RRFS84"],
        data_keys: ["maximum_wind_speed_10m"],
        make_layers(data, grid) {
            const field = data["maximum_wind_speed_10m"];
            const cmap = COLORMAPS.scatterometer_wind_speed || COLORMAPS.pw_speed500mb;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Hourly Maximum 10-m Wind Speed (kt)", ticks: [0, 10, 20, 30, 40, 50, 75, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_maximum_wind_speed_10m", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "maximum_wind_speed_10m": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_column_mass_dust_dry_below_2p5um": {
        label: "Column Mass · Dust <2.5 µm",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Column Mass · Dust <2.5 µm",
        group: "composite",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_RRFS", "DYNAMICAL_RRFS84"],
        data_keys: ["column_mass_dust_dry_below_2p5um"],
        make_layers(data, grid) {
            const field = data["column_mass_dust_dry_below_2p5um"].multiply(1e6);
            const cmap = COLORMAPS.webnmap_column_smoke;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Column Mass · Dust <2.5 µm (mg/m²)", ticks: [0, 1, 2, 3.5, 5, 6.5, 8, 10],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_column_mass_dust_dry_below_2p5um", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "column_mass_dust_dry_below_2p5um": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_column_mass_dust_dry_from_2p5_to_10um": {
        label: "Column Mass · Dust 2.5–10 µm",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Column Mass · Dust 2.5–10 µm",
        group: "composite",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_RRFS", "DYNAMICAL_RRFS84"],
        data_keys: ["column_mass_dust_dry_from_2p5_to_10um"],
        make_layers(data, grid) {
            const field = data["column_mass_dust_dry_from_2p5_to_10um"].multiply(1e6);
            const cmap = COLORMAPS.webnmap_column_smoke;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Column Mass · Dust 2.5–10 µm (mg/m²)", ticks: [0, 1, 2, 3.5, 5, 6.5, 8, 10],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_column_mass_dust_dry_from_2p5_to_10um", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "column_mass_dust_dry_from_2p5_to_10um": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_column_mass_dust_dry_below_10um": {
        label: "Column Mass · Dust <10 µm",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Column Mass · Dust <10 µm",
        group: "composite",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_RRFS", "DYNAMICAL_RRFS84"],
        data_keys: ["column_mass_dust_dry_below_10um"],
        make_layers(data, grid) {
            const field = data["column_mass_dust_dry_below_10um"].multiply(1e6);
            const cmap = COLORMAPS.webnmap_column_smoke;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Column Mass · Dust <10 µm (mg/m²)", ticks: [0, 1, 2, 3.5, 5, 6.5, 8, 10],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_column_mass_dust_dry_below_10um", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "column_mass_dust_dry_below_10um": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_column_mass_particulate_organic_matter_dry_below_2p5um": {
        label: "Column Mass · Organic Matter <2.5 µm",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Column Mass · Organic Matter <2.5 µm",
        group: "composite",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_RRFS", "DYNAMICAL_RRFS84"],
        data_keys: ["column_mass_particulate_organic_matter_dry_below_2p5um"],
        make_layers(data, grid) {
            const field = data["column_mass_particulate_organic_matter_dry_below_2p5um"].multiply(1e6);
            const cmap = COLORMAPS.webnmap_column_smoke;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Column Mass · Organic Matter <2.5 µm (mg/m²)", ticks: [0, 1, 2, 3.5, 5, 6.5, 8, 10],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_column_mass_particulate_organic_matter_dry_below_2p5um", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "column_mass_particulate_organic_matter_dry_below_2p5um": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_organic_matter_8m": {
        label: "8-m Organic Matter <2.5 µm",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 8-m Organic Matter <2.5 µm",
        group: "composite",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_RRFS", "DYNAMICAL_RRFS84"],
        data_keys: ["organic_matter_8m"],
        make_layers(data, grid) {
            const field = data["organic_matter_8m"];
            const cmap = COLORMAPS.webnmap_smoke_concentration;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "8-m Organic Matter <2.5 µm (µg/m³)", ticks: [0, 5, 10, 20, 35, 55, 100, 150, 250],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_organic_matter_8m", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "organic_matter_8m": field.sampleField(lon, lat),
                }),
            };
        },
    },
};
