/** Legacy dynamical.org CONUS temperature products. Input temperatures are Celsius.
 * Edit each product directly here. These plotting definitions are hand-maintained.
 */
import * as apgl from "autumnplot-gl";
import COLORMAPS from "../../config/colormaps.js";

export default {

    "dynamical_t2m_mean": {
        label: "2m Temperature · mean",
        legacy_dynamical: true,
        ensemble_tags: ["MN"],
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 2m Temperature · mean",
        group: "basic",
        available_for: ["DYNAMICAL_GEFS025", "DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS", "DYNAMICAL_AIFS_ENS"],
        data_keys: ["temperature_2m_mean"],
        make_layers(data, grid) {
            const field = data["temperature_2m_mean"].multiply(9 / 5).add(32);
            const cmap = COLORMAPS.pw_t2m;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "2m Temperature · mean (°F)", ticks: [-40, -20, 0, 20, 40, 60, 80, 100, 120],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("temperature_2m_mean", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "temperature_2m_mean": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_t2m_min": {
        label: "2m Temperature · min",
        legacy_dynamical: true,
        ensemble_tags: ["MI"],
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 2m Temperature · min",
        group: "basic",
        available_for: ["DYNAMICAL_GEFS025", "DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS", "DYNAMICAL_AIFS_ENS"],
        data_keys: ["temperature_2m_min"],
        make_layers(data, grid) {
            const field = data["temperature_2m_min"].multiply(9 / 5).add(32);
            const cmap = COLORMAPS.pw_t2m;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "2m Temperature · min (°F)", ticks: [-40, -20, 0, 20, 40, 60, 80, 100, 120],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("temperature_2m_min", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "temperature_2m_min": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_t2m_max": {
        label: "2m Temperature · max",
        legacy_dynamical: true,
        ensemble_tags: ["MX"],
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 2m Temperature · max",
        group: "basic",
        available_for: ["DYNAMICAL_GEFS025", "DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS", "DYNAMICAL_AIFS_ENS"],
        data_keys: ["temperature_2m_max"],
        make_layers(data, grid) {
            const field = data["temperature_2m_max"].multiply(9 / 5).add(32);
            const cmap = COLORMAPS.pw_t2m;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "2m Temperature · max (°F)", ticks: [-40, -20, 0, 20, 40, 60, 80, 100, 120],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("temperature_2m_max", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "temperature_2m_max": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_t2m_p10": {
        label: "2m Temperature · p10",
        legacy_dynamical: true,
        ensemble_tags: ["P10"],
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 2m Temperature · p10",
        group: "basic",
        available_for: ["DYNAMICAL_GEFS025", "DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS", "DYNAMICAL_AIFS_ENS"],
        data_keys: ["temperature_2m_p10"],
        make_layers(data, grid) {
            const field = data["temperature_2m_p10"].multiply(9 / 5).add(32);
            const cmap = COLORMAPS.pw_t2m;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "2m Temperature · p10 (°F)", ticks: [-40, -20, 0, 20, 40, 60, 80, 100, 120],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("temperature_2m_p10", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "temperature_2m_p10": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_t2m_p50": {
        label: "2m Temperature · p50",
        legacy_dynamical: true,
        ensemble_tags: ["P50"],
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 2m Temperature · p50",
        group: "basic",
        available_for: ["DYNAMICAL_GEFS025", "DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS", "DYNAMICAL_AIFS_ENS"],
        data_keys: ["temperature_2m_p50"],
        make_layers(data, grid) {
            const field = data["temperature_2m_p50"].multiply(9 / 5).add(32);
            const cmap = COLORMAPS.pw_t2m;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "2m Temperature · p50 (°F)", ticks: [-40, -20, 0, 20, 40, 60, 80, 100, 120],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("temperature_2m_p50", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "temperature_2m_p50": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_t2m_p90": {
        label: "2m Temperature · p90",
        legacy_dynamical: true,
        ensemble_tags: ["P90"],
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 2m Temperature · p90",
        group: "basic",
        available_for: ["DYNAMICAL_GEFS025", "DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS", "DYNAMICAL_AIFS_ENS"],
        data_keys: ["temperature_2m_p90"],
        make_layers(data, grid) {
            const field = data["temperature_2m_p90"].multiply(9 / 5).add(32);
            const cmap = COLORMAPS.pw_t2m;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "2m Temperature · p90 (°F)", ticks: [-40, -20, 0, 20, 40, 60, 80, 100, 120],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("temperature_2m_p90", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "temperature_2m_p90": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_t2m_spread": {
        label: "2m Temperature · spread",
        legacy_dynamical: true,
        ensemble_tags: ["SD"],
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 2m Temperature · spread",
        group: "basic",
        available_for: ["DYNAMICAL_GEFS025", "DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS", "DYNAMICAL_AIFS_ENS"],
        data_keys: ["temperature_2m_spread"],
        make_layers(data, grid) {
            const field = data["temperature_2m_spread"].multiply(9 / 5);
            const cmap = new apgl.ColorMap(
                [0, 2, 4, 6, 8, 10, 15, 20],
                ["#00000000", "#d4e6f1", "#7fb3d5", "#2980b9", "#f7dc6f", "#e67e22", "#c0392b"],
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "2m Temperature · spread (°F difference)", ticks: [0, 4, 8, 12, 16, 20],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("temperature_2m_spread", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "temperature_2m_spread": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_t2m_hot_probability": {
        label: "Probability 2m Temperature > 30°C",
        legacy_dynamical: true,
        ensemble_tags: ["PR"],
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Probability 2m Temperature > 30°C",
        group: "basic",
        available_for: ["DYNAMICAL_GEFS025", "DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS", "DYNAMICAL_AIFS_ENS"],
        data_keys: ["temperature_2m_prob_gt_30c"],
        make_layers(data, grid) {
            const field = data["temperature_2m_prob_gt_30c"];
            const cmap = COLORMAPS.webnmap_probability;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Probability 2m Temperature > 30°C (%)", ticks: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("temperature_2m_prob_gt_30c", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "temperature_2m_prob_gt_30c": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_t2m_deterministic": {
        label: "2m Temperature",
        legacy_dynamical: true,
        ensemble_tags: [],
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 2m Temperature",
        group: "basic",
        available_for: ["DYNAMICAL_GFS"],
        data_keys: ["temperature_2m"],
        make_layers(data, grid) {
            const field = data["temperature_2m"].multiply(9 / 5).add(32);
            const cmap = COLORMAPS.pw_t2m;
            const colorbar = apgl.makeColorBar(cmap, {
                label: "2m Temperature (°F)", ticks: [-40, -20, 0, 20, 40, 60, 80, 100, 120],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("temperature_2m", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "temperature_2m": field.sampleField(lon, lat),
                }),
            };
        },
    },
};
