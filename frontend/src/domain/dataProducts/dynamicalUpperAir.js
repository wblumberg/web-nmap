/** Dynamical.org upper-air plotting products.
 * Edit each product directly here. These plotting definitions are hand-maintained.
 */
import * as apgl from "autumnplot-gl";
import COLORMAPS from "../../config/colormaps.js";
import {createSharedBarbs} from 'autumnplot-gl-extensions/src/SharedBarbs.js';

import {ISOBARIC_COLORS, isobaricBarbThinFactor, makeIsobaricTemperatureContour, makeIsobaricTemperatureLabels} from './isobaricStyles.js';

const MS_TO_KT = 3600 / 1852;

/** Independent preparation groups, with stable map stacking and shared inputs. */
export function make500mbComponentPlan(grid, {
    id = 'dynamical_suite_upper_air_500hpa_grid', windScale = MS_TO_KT, windShading = false,
} = {}) {
    const heightKey = 'geopotential_height_500hpa';
    const temperatureKey = 'temperature_500hpa';
    const windKeys = ['wind_u_500hpa', 'wind_v_500hpa'];
    const humidityKey = 'relative_humidity_500hpa';
    const layerIds = ['fill', 'height_contours', 'height_labels', 'temperature_contours', 'temperature_labels', 'barbs']
        .map(suffix => `${id}_${suffix}`);
    const cmap = windShading ? COLORMAPS.webnmap_wind300mb : COLORMAPS.webnmap_moisture_mid;
    const makeWind = data => {
        // Keep knot conversion on the GPU so barbs thin the raw fields first.
        const u = windScale === 1 ? data[windKeys[0]] : data[windKeys[0]].multiply(windScale);
        const v = windScale === 1 ? data[windKeys[1]] : data[windKeys[1]].multiply(windScale);
        return new apgl.ComputedVectorField(u, v, {relative_to: 'grid'});
    };
    const components = [
        {
            id: 'height', dataKeys: [heightKey], layerIds: layerIds.slice(1, 3),
            make_layers(data) {
                const contour = new apgl.Contour(data[heightKey].renderCPU(), {
                    interval: 60, color: ISOBARIC_COLORS.height, line_width: 2, line_style: '-',
                });
                const labels = new apgl.ContourLabels(contour, {
                    text_color: ISOBARIC_COLORS.height, halo: true, halo_color: '#000000',
                    font_size: 14, density: 0.5,
                    font_url_template: '/static/font/{fontstack}/{range}.pbf',
                });
                return [new apgl.PlotLayer(layerIds[1], contour), new apgl.PlotLayer(layerIds[2], labels)];
            },
        },
        {
            id: 'temperature', dataKeys: [temperatureKey], layerIds: layerIds.slice(3, 5),
            make_layers(data) {
                const contour = makeIsobaricTemperatureContour(data[temperatureKey].renderCPU(), {
                    interval: 2, line_width: 2, line_style: '--',
                });
                const labels = makeIsobaricTemperatureLabels(contour, {
                    halo: true, halo_color: '#000000',
                    font_size: 14, density: 0.5,
                    label_formatter: value => `${value}°C`,
                    font_url_template: '/static/font/{fontstack}/{range}.pbf',
                });
                return [new apgl.PlotLayer(layerIds[3], contour), new apgl.PlotLayer(layerIds[4], labels)];
            },
        },
        {
            id: 'shading', dataKeys: windShading ? windKeys : [humidityKey], layerIds: [layerIds[0]],
            make_layers(data) {
                const field = windShading ? makeWind(data).magnitude() : data[humidityKey];
                return [new apgl.PlotLayer(layerIds[0], new apgl.ContourFill(field, {cmap}))];
            },
        },
        {
            id: 'wind', dataKeys: windKeys, layerIds: [layerIds[5]],
            make_layers(data) {
                const barbs = createSharedBarbs(makeWind(data), {
                    color: ISOBARIC_COLORS.wind, thin_fac: isobaricBarbThinFactor(grid),
                    line_width: 1.5, barb_size_multiplier: 0.8,
                });
                return [new apgl.PlotLayer(layerIds[5], barbs)];
            },
        },
    ];
    return {
        components, layerIds,
        colorbar: [apgl.makeColorBar(cmap, {
            label: windShading ? '500-mb Wind Speed (kt)' : '500-mb Relative Humidity (%)',
            ticks: windShading ? [20, 40, 60, 80, 100, 120, 140, 160, 180] : [70, 80, 90, 100],
            orientation: 'horizontal', tick_direction: 'bottom', fontface: 'Trebuchet MS',
        })],
        make_sampler(data) {
            const wind = makeWind(data);
            const shading = windShading ? wind.magnitude() : data[humidityKey];
            return (lon, lat) => ({
                [heightKey]: data[heightKey].sampleField(lon, lat),
                [windKeys[0]]: wind.u.sampleField(lon, lat),
                [windKeys[1]]: wind.v.sampleField(lon, lat),
                [temperatureKey]: data[temperatureKey].sampleField(lon, lat),
                [windShading ? 'wind_speed_500hpa' : humidityKey]: shading.sampleField(lon, lat),
            });
        },
    };
}

/** The original whole-frame API uses the same builders as the prototype. */
export function make500mbLayers(data, grid, options) {
    const plan = make500mbComponentPlan(grid, options);
    const layers = new Map(plan.components.flatMap(component => component.make_layers(data)
        .map((layer, index) => [component.layerIds[index], layer])));
    return {layers: plan.layerIds.map(id => layers.get(id)), colorbar: plan.colorbar, sampler: plan.make_sampler(data)};
}

export default {

    "dynamical_suite_geopotential_height_500hpa_mean": {
        label: "Mean 500-mb Heights",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Mean 500-mb Heights",
        group: "overlays",
        ensemble_tags: ["MN"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["geopotential_height_500hpa_mean"],
        make_layers(data, grid) {
            const field = data["geopotential_height_500hpa_mean"].multiply(0.1);
            const fieldContour = new apgl.Contour(field.renderCPU(), {
                interval: 6, color: "#ffffff", line_width: 2, line_style: "-",
            });
            const fieldLabels = new apgl.ContourLabels(fieldContour, {
                text_color: "#ffffff", halo: true, halo_color: "#000000",
                font_size: 14, density: 0.5,
                font_url_template: "/static/font/{fontstack}/{range}.pbf",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_geopotential_height_500hpa_mean_contours", fieldContour),
                    new apgl.PlotLayer("dynamical_suite_geopotential_height_500hpa_mean_labels", fieldLabels),
                ],
                colorbar: [],
                sampler: (lon, lat) => ({
                    "geopotential_height_500hpa_mean": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_geopotential_height_500hpa_mean_spread": {
        label: "500-mb Heights · Mean and Spread",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 500-mb Heights · Mean and Spread",
        group: "basic",
        ensemble_tags: ["MNSD"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["geopotential_height_500hpa_mean", "geopotential_height_500hpa_spread"],
        make_layers(data, grid) {
            const field = data["geopotential_height_500hpa_spread"];
            const cmap = new apgl.ColorMap(
                [20, 30, 50, 75, 100, 150, 200, 300],
                ["#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {overflow_color: "#7b2866"},
            );
            const mean = data["geopotential_height_500hpa_mean"].multiply(0.1);
            const meanContour = new apgl.Contour(mean.renderCPU(), {
                interval: 6, color: "#FFF995", line_width: 2, line_style: "-",
            });
            const meanLabels = new apgl.ContourLabels(meanContour, {
                text_color: "#242424", halo: true, halo_color: "#ffffff",
                font_size: 14, density: 0.5,
                font_url_template: "/static/font/{fontstack}/{range}.pbf",
            });
            const colorbar = apgl.makeColorBar(cmap, {
                label: "500-mb Heights · Mean and Spread (m)", ticks: [0, 20, 50, 100, 150, 200, 300],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_geopotential_height_500hpa_mean_spread", new apgl.ContourFill(field, {cmap})),
                    new apgl.PlotLayer("dynamical_suite_geopotential_height_500hpa_mean_spread_mean_contours", meanContour),
                    new apgl.PlotLayer("dynamical_suite_geopotential_height_500hpa_mean_spread_mean_labels", meanLabels),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "geopotential_height_500hpa_spread": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_geopotential_height_850hpa_mean": {
        label: "Mean 850-mb Heights",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Mean 850-mb Heights",
        group: "overlays",
        ensemble_tags: ["MN"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["geopotential_height_850hpa_mean"],
        make_layers(data, grid) {
            const field = data["geopotential_height_850hpa_mean"].multiply(0.1);
            const fieldContour = new apgl.Contour(field.renderCPU(), {
                interval: 3, color: "#ffffff", line_width: 2, line_style: "-",
            });
            const fieldLabels = new apgl.ContourLabels(fieldContour, {
                text_color: "#ffffff", halo: true, halo_color: "#000000",
                font_size: 14, density: 0.5,
                font_url_template: "/static/font/{fontstack}/{range}.pbf",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_geopotential_height_850hpa_mean_contours", fieldContour),
                    new apgl.PlotLayer("dynamical_suite_geopotential_height_850hpa_mean_labels", fieldLabels),
                ],
                colorbar: [],
                sampler: (lon, lat) => ({
                    "geopotential_height_850hpa_mean": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_geopotential_height_850hpa_mean_spread": {
        label: "850-mb Heights · Mean and Spread",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 850-mb Heights · Mean and Spread",
        group: "basic",
        ensemble_tags: ["MNSD"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["geopotential_height_850hpa_mean", "geopotential_height_850hpa_spread"],
        make_layers(data, grid) {
            const field = data["geopotential_height_850hpa_spread"];
            const cmap = new apgl.ColorMap(
                [0, 10, 20, 30, 50, 75, 100, 150, 200, 300],
                ["#00000000", "#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#00000000", overflow_color: "#7b2866"},
            );
            const mean = data["geopotential_height_850hpa_mean"].multiply(0.1);
            const meanContour = new apgl.Contour(mean.renderCPU(), {
                interval: 3, color: "#242424", line_width: 2, line_style: "-",
            });
            const meanLabels = new apgl.ContourLabels(meanContour, {
                text_color: "#242424", halo: true, halo_color: "#ffffff",
                font_size: 14, density: 0.5,
                font_url_template: "/static/font/{fontstack}/{range}.pbf",
            });
            const colorbar = apgl.makeColorBar(cmap, {
                label: "850-mb Heights · Mean and Spread (m)", ticks: [0, 20, 50, 100, 150, 200, 300],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_geopotential_height_850hpa_mean_spread", new apgl.ContourFill(field, {cmap})),
                    new apgl.PlotLayer("dynamical_suite_geopotential_height_850hpa_mean_spread_mean_contours", meanContour),
                    new apgl.PlotLayer("dynamical_suite_geopotential_height_850hpa_mean_spread_mean_labels", meanLabels),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "geopotential_height_850hpa_spread": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_geopotential_height_700hpa_mean": {
        label: "Mean 700-mb Heights",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Mean 700-mb Heights",
        group: "overlays",
        ensemble_tags: ["MN"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["geopotential_height_700hpa_mean"],
        make_layers(data, grid) {
            const field = data["geopotential_height_700hpa_mean"].multiply(0.1);
            const fieldContour = new apgl.Contour(field.renderCPU(), {
                interval: 3, color: "#ffffff", line_width: 2, line_style: "-",
            });
            const fieldLabels = new apgl.ContourLabels(fieldContour, {
                text_color: "#ffffff", halo: true, halo_color: "#000000",
                font_size: 14, density: 0.5,
                font_url_template: "/static/font/{fontstack}/{range}.pbf",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_geopotential_height_700hpa_mean_contours", fieldContour),
                    new apgl.PlotLayer("dynamical_suite_geopotential_height_700hpa_mean_labels", fieldLabels),
                ],
                colorbar: [],
                sampler: (lon, lat) => ({
                    "geopotential_height_700hpa_mean": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_geopotential_height_700hpa_mean_spread": {
        label: "700-mb Heights · Mean and Spread",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 700-mb Heights · Mean and Spread",
        group: "basic",
        ensemble_tags: ["MNSD"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["geopotential_height_700hpa_mean", "geopotential_height_700hpa_spread"],
        make_layers(data, grid) {
            const field = data["geopotential_height_700hpa_spread"];
            const cmap = new apgl.ColorMap(
                [0, 10, 20, 30, 50, 75, 100, 150, 200, 300],
                ["#00000000", "#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#00000000", overflow_color: "#7b2866"},
            );
            const mean = data["geopotential_height_700hpa_mean"].multiply(0.1);
            const meanContour = new apgl.Contour(mean.renderCPU(), {
                interval: 3, color: "#242424", line_width: 2, line_style: "-",
            });
            const meanLabels = new apgl.ContourLabels(meanContour, {
                text_color: "#242424", halo: true, halo_color: "#ffffff",
                font_size: 14, density: 0.5,
                font_url_template: "/static/font/{fontstack}/{range}.pbf",
            });
            const colorbar = apgl.makeColorBar(cmap, {
                label: "700-mb Heights · Mean and Spread (m)", ticks: [0, 20, 50, 100, 150, 200, 300],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_geopotential_height_700hpa_mean_spread", new apgl.ContourFill(field, {cmap})),
                    new apgl.PlotLayer("dynamical_suite_geopotential_height_700hpa_mean_spread_mean_contours", meanContour),
                    new apgl.PlotLayer("dynamical_suite_geopotential_height_700hpa_mean_spread_mean_labels", meanLabels),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "geopotential_height_700hpa_spread": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_tropopause_pressure_mean": {
        label: "Tropopause Pressure",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Tropopause Pressure",
        group: "basic",
        ensemble_tags: ["MN"],
        available_for: ["DYNAMICAL_GEFS050"],
        data_keys: ["tropopause_pressure_mean"],
        make_layers(data, grid) {
            const field = data["tropopause_pressure_mean"];
            const cmap = new apgl.ColorMap(
                [50, 100, 150, 200, 250, 300, 350, 400, 450, 500],
                ["#ffffff", "#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#00000000", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Tropopause Pressure (hPa)", ticks: [50, 100, 200, 300, 400, 500],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_tropopause_pressure_mean", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "tropopause_pressure_mean": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_upper_air_850hpa_mean": {
        label: "Mean 850-mb Heights / Temperature / Winds / RH ≥70%",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Mean 850-mb Heights / Temperature / Winds / RH ≥70%",
        group: "basic",
        ensemble_tags: ["MN"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["geopotential_height_850hpa_mean", "wind_u_850hpa_mean", "wind_v_850hpa_mean", "temperature_850hpa_mean", "relative_humidity_850hpa_mean"],
        make_layers(data, grid) {
            // Keep knot conversion on the GPU so barbs thin the raw fields first.
            const u = data["wind_u_850hpa_mean"].multiply(MS_TO_KT);
            const v = data["wind_v_850hpa_mean"].multiply(MS_TO_KT);
            const wind = new apgl.ComputedVectorField(u, v, {relative_to: "earth"});
            const barbs = new apgl.Barbs(wind, {
                color: ISOBARIC_COLORS.wind, thin_fac: isobaricBarbThinFactor(grid),
                line_width: 1.5, barb_size_multiplier: 0.8,
            });
            const cmap = COLORMAPS.webnmap_moisture_low;
            const humidity = data["relative_humidity_850hpa_mean"];
            const fill = new apgl.ContourFill(humidity, {cmap});
            const heightContour = new apgl.Contour(data["geopotential_height_850hpa_mean"].renderCPU(), {
                interval: 30, color: ISOBARIC_COLORS.height, line_width: 2, line_style: "-",
            });
            const heightLabels = new apgl.ContourLabels(heightContour, {
                text_color: ISOBARIC_COLORS.height, halo: true, halo_color: "#000000",
                font_size: 14, density: 0.5,
                font_url_template: "/static/font/{fontstack}/{range}.pbf",
            });
            const temperatureContour = makeIsobaricTemperatureContour(data["temperature_850hpa_mean"].renderCPU(), {
                interval: 2, line_width: 2, line_style: "--",
            });
            const temperatureLabels = makeIsobaricTemperatureLabels(temperatureContour, {
                halo: true, halo_color: "#000000",
                font_size: 14, density: 0.5,
                label_formatter: value => `${value}°C`,
                font_url_template: "/static/font/{fontstack}/{range}.pbf",
            });
            const colorbar = apgl.makeColorBar(cmap, {
                label: "850-mb Relative Humidity (%)", ticks: [70, 80, 90, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_upper_air_850hpa_mean_fill", fill),
                    new apgl.PlotLayer("dynamical_suite_upper_air_850hpa_mean_height_contours", heightContour),
                    new apgl.PlotLayer("dynamical_suite_upper_air_850hpa_mean_height_labels", heightLabels),
                    new apgl.PlotLayer("dynamical_suite_upper_air_850hpa_mean_temperature_contours", temperatureContour),
                    new apgl.PlotLayer("dynamical_suite_upper_air_850hpa_mean_temperature_labels", temperatureLabels),
                    new apgl.PlotLayer("dynamical_suite_upper_air_850hpa_mean_barbs", barbs),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "geopotential_height_850hpa_mean": data["geopotential_height_850hpa_mean"].sampleField(lon, lat),
                    "wind_u_850hpa_mean": u.sampleField(lon, lat),
                    "wind_v_850hpa_mean": v.sampleField(lon, lat),
                    "temperature_850hpa_mean": data["temperature_850hpa_mean"].sampleField(lon, lat),
                    "relative_humidity_850hpa_mean": humidity.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_upper_air_700hpa_mean": {
        label: "Mean 700-mb Heights / Temperature / Winds / RH ≥70%",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Mean 700-mb Heights / Temperature / Winds / RH ≥70%",
        group: "basic",
        ensemble_tags: ["MN"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["geopotential_height_700hpa_mean", "wind_u_700hpa_mean", "wind_v_700hpa_mean", "temperature_700hpa_mean", "relative_humidity_700hpa_mean"],
        make_layers(data, grid) {
            // Keep knot conversion on the GPU so barbs thin the raw fields first.
            const u = data["wind_u_700hpa_mean"].multiply(MS_TO_KT);
            const v = data["wind_v_700hpa_mean"].multiply(MS_TO_KT);
            const wind = new apgl.ComputedVectorField(u, v, {relative_to: "earth"});
            const barbs = new apgl.Barbs(wind, {
                color: ISOBARIC_COLORS.wind, thin_fac: isobaricBarbThinFactor(grid),
                line_width: 1.5, barb_size_multiplier: 0.8,
            });
            const cmap = COLORMAPS.webnmap_moisture_low;
            const humidity = data["relative_humidity_700hpa_mean"];
            const fill = new apgl.ContourFill(humidity, {cmap});
            const heightContour = new apgl.Contour(data["geopotential_height_700hpa_mean"].renderCPU(), {
                interval: 30, color: ISOBARIC_COLORS.height, line_width: 2, line_style: "-",
            });
            const heightLabels = new apgl.ContourLabels(heightContour, {
                text_color: ISOBARIC_COLORS.height, halo: true, halo_color: "#000000",
                font_size: 14, density: 0.5,
                font_url_template: "/static/font/{fontstack}/{range}.pbf",
            });
            const temperatureContour = makeIsobaricTemperatureContour(data["temperature_700hpa_mean"].renderCPU(), {
                interval: 2, line_width: 2, line_style: "--",
            });
            const temperatureLabels = makeIsobaricTemperatureLabels(temperatureContour, {
                halo: true, halo_color: "#000000",
                font_size: 14, density: 0.5,
                label_formatter: value => `${value}°C`,
                font_url_template: "/static/font/{fontstack}/{range}.pbf",
            });
            const colorbar = apgl.makeColorBar(cmap, {
                label: "700-mb Relative Humidity (%)", ticks: [70, 80, 90, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_upper_air_700hpa_mean_fill", fill),
                    new apgl.PlotLayer("dynamical_suite_upper_air_700hpa_mean_height_contours", heightContour),
                    new apgl.PlotLayer("dynamical_suite_upper_air_700hpa_mean_height_labels", heightLabels),
                    new apgl.PlotLayer("dynamical_suite_upper_air_700hpa_mean_temperature_contours", temperatureContour),
                    new apgl.PlotLayer("dynamical_suite_upper_air_700hpa_mean_temperature_labels", temperatureLabels),
                    new apgl.PlotLayer("dynamical_suite_upper_air_700hpa_mean_barbs", barbs),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "geopotential_height_700hpa_mean": data["geopotential_height_700hpa_mean"].sampleField(lon, lat),
                    "wind_u_700hpa_mean": u.sampleField(lon, lat),
                    "wind_v_700hpa_mean": v.sampleField(lon, lat),
                    "temperature_700hpa_mean": data["temperature_700hpa_mean"].sampleField(lon, lat),
                    "relative_humidity_700hpa_mean": humidity.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_upper_air_500hpa_mean": {
        label: "Mean 500-mb Heights / Temperature / Winds / RH ≥70%",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Mean 500-mb Heights / Temperature / Winds / RH ≥70%",
        group: "basic",
        ensemble_tags: ["MN"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["geopotential_height_500hpa_mean", "wind_u_500hpa_mean", "wind_v_500hpa_mean", "temperature_500hpa_mean", "relative_humidity_500hpa_mean"],
        make_layers(data, grid) {
            // Keep knot conversion on the GPU so barbs thin the raw fields first.
            const u = data["wind_u_500hpa_mean"].multiply(MS_TO_KT);
            const v = data["wind_v_500hpa_mean"].multiply(MS_TO_KT);
            const wind = new apgl.ComputedVectorField(u, v, {relative_to: "earth"});
            const barbs = new apgl.Barbs(wind, {
                color: ISOBARIC_COLORS.wind, thin_fac: isobaricBarbThinFactor(grid),
                line_width: 1.5, barb_size_multiplier: 0.8,
            });
            const cmap = COLORMAPS.webnmap_moisture_mid;
            const humidity = data["relative_humidity_500hpa_mean"];
            const fill = new apgl.ContourFill(humidity, {cmap});
            const heightContour = new apgl.Contour(data["geopotential_height_500hpa_mean"].renderCPU(), {
                interval: 60, color: ISOBARIC_COLORS.height, line_width: 2, line_style: "-",
            });
            const heightLabels = new apgl.ContourLabels(heightContour, {
                text_color: ISOBARIC_COLORS.height, halo: true, halo_color: "#000000",
                font_size: 14, density: 0.5,
                font_url_template: "/static/font/{fontstack}/{range}.pbf",
            });
            const temperatureContour = makeIsobaricTemperatureContour(data["temperature_500hpa_mean"].renderCPU(), {
                interval: 2, line_width: 2, line_style: "--",
            });
            const temperatureLabels = makeIsobaricTemperatureLabels(temperatureContour, {
                halo: true, halo_color: "#000000",
                font_size: 14, density: 0.5,
                label_formatter: value => `${value}°C`,
                font_url_template: "/static/font/{fontstack}/{range}.pbf",
            });
            const colorbar = apgl.makeColorBar(cmap, {
                label: "500-mb Relative Humidity (%)", ticks: [70, 80, 90, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_upper_air_500hpa_mean_fill", fill),
                    new apgl.PlotLayer("dynamical_suite_upper_air_500hpa_mean_height_contours", heightContour),
                    new apgl.PlotLayer("dynamical_suite_upper_air_500hpa_mean_height_labels", heightLabels),
                    new apgl.PlotLayer("dynamical_suite_upper_air_500hpa_mean_temperature_contours", temperatureContour),
                    new apgl.PlotLayer("dynamical_suite_upper_air_500hpa_mean_temperature_labels", temperatureLabels),
                    new apgl.PlotLayer("dynamical_suite_upper_air_500hpa_mean_barbs", barbs),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "geopotential_height_500hpa_mean": data["geopotential_height_500hpa_mean"].sampleField(lon, lat),
                    "wind_u_500hpa_mean": u.sampleField(lon, lat),
                    "wind_v_500hpa_mean": v.sampleField(lon, lat),
                    "temperature_500hpa_mean": data["temperature_500hpa_mean"].sampleField(lon, lat),
                    "relative_humidity_500hpa_mean": humidity.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_upper_air_300hpa_mean": {
        label: "Mean 300-mb Heights / Winds and Wind Speed",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Mean 300-mb Heights / Winds and Wind Speed",
        group: "basic",
        ensemble_tags: ["MN"],
        available_for: ["DYNAMICAL_GEFS050", "DYNAMICAL_IFS_ENS"],
        data_keys: ["geopotential_height_300hpa_mean", "wind_u_300hpa_mean", "wind_v_300hpa_mean"],
        make_layers(data, grid) {
            // Keep knot conversion on the GPU so barbs thin the raw fields first.
            const u = data["wind_u_300hpa_mean"].multiply(MS_TO_KT);
            const v = data["wind_v_300hpa_mean"].multiply(MS_TO_KT);
            const wind = new apgl.ComputedVectorField(u, v, {relative_to: "earth"});
            const barbs = new apgl.Barbs(wind, {
                color: "#b8f3ff", thin_fac: isobaricBarbThinFactor(grid),
                line_width: 1.5, barb_size_multiplier: 0.8,
            });
            const cmap = COLORMAPS.webnmap_wind300mb;
            const speed = wind.magnitude();
            const fill = new apgl.ContourFill(speed, {cmap});
            const heightContour = new apgl.Contour(data["geopotential_height_300hpa_mean"].renderCPU(), {
                interval: 120, color: "#ffffff", line_width: 2, line_style: "-",
            });
            const heightLabels = new apgl.ContourLabels(heightContour, {
                text_color: "#ffffff", halo: true, halo_color: "#000000",
                font_size: 14, density: 0.5,
                font_url_template: "/static/font/{fontstack}/{range}.pbf",
            });
            const colorbar = apgl.makeColorBar(cmap, {
                label: "300-mb Wind Speed (kt)", ticks: [20, 40, 60, 80, 100, 120, 140, 160, 180],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_upper_air_300hpa_mean_fill", fill),
                    new apgl.PlotLayer("dynamical_suite_upper_air_300hpa_mean_height_contours", heightContour),
                    new apgl.PlotLayer("dynamical_suite_upper_air_300hpa_mean_height_labels", heightLabels),
                    new apgl.PlotLayer("dynamical_suite_upper_air_300hpa_mean_barbs", barbs),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "geopotential_height_300hpa_mean": data["geopotential_height_300hpa_mean"].sampleField(lon, lat),
                    "wind_u_300hpa_mean": u.sampleField(lon, lat),
                    "wind_v_300hpa_mean": v.sampleField(lon, lat),
                    "wind_speed_300hpa": speed.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_geopotential_height_925hpa": {
        label: "925-mb Heights",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 925-mb Heights",
        group: "overlays",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS"],
        data_keys: ["geopotential_height_925hpa"],
        make_layers(data, grid) {
            const field = data["geopotential_height_925hpa"].multiply(0.1);
            const fieldContour = new apgl.Contour(field.renderCPU(), {
                interval: 3, color: "#ffffff", line_width: 2, line_style: "-",
            });
            const fieldLabels = new apgl.ContourLabels(fieldContour, {
                text_color: "#ffffff", halo: true, halo_color: "#000000",
                font_size: 14, density: 0.5,
                font_url_template: "/static/font/{fontstack}/{range}.pbf",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_geopotential_height_925hpa_contours", fieldContour),
                    new apgl.PlotLayer("dynamical_suite_geopotential_height_925hpa_labels", fieldLabels),
                ],
                colorbar: [],
                sampler: (lon, lat) => ({
                    "geopotential_height_925hpa": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_wind_925hpa": {
        label: "925-mb Winds",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 925-mb Winds",
        group: "overlays",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS"],
        data_keys: ["wind_u_925hpa", "wind_v_925hpa"],
        make_layers(data, grid) {
            // Keep knot conversion on the GPU so barbs thin the raw fields first.
            const u = data["wind_u_925hpa"].multiply(MS_TO_KT);
            const v = data["wind_v_925hpa"].multiply(MS_TO_KT);
            const wind = new apgl.ComputedVectorField(u, v, {relative_to: "earth"});
            const barbs = new apgl.Barbs(wind, {
                color: "#ffffff", thin_fac: isobaricBarbThinFactor(grid),
                line_width: 1.5, barb_size_multiplier: 0.8,
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_wind_925hpa", barbs),
                ],
                colorbar: [],
                sampler: (lon, lat) => ({
                    "wind_u_925hpa": u.sampleField(lon, lat),
                    "wind_v_925hpa": v.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_geopotential_height_850hpa": {
        label: "850-mb Heights",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 850-mb Heights",
        group: "overlays",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS"],
        data_keys: ["geopotential_height_850hpa"],
        make_layers(data, grid) {
            const field = data["geopotential_height_850hpa"].multiply(0.1);
            const fieldContour = new apgl.Contour(field.renderCPU(), {
                interval: 3, color: "#ffffff", line_width: 2, line_style: "-",
            });
            const fieldLabels = new apgl.ContourLabels(fieldContour, {
                text_color: "#ffffff", halo: true, halo_color: "#000000",
                font_size: 14, density: 0.5,
                font_url_template: "/static/font/{fontstack}/{range}.pbf",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_geopotential_height_850hpa_contours", fieldContour),
                    new apgl.PlotLayer("dynamical_suite_geopotential_height_850hpa_labels", fieldLabels),
                ],
                colorbar: [],
                sampler: (lon, lat) => ({
                    "geopotential_height_850hpa": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_wind_850hpa": {
        label: "850-mb Winds",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 850-mb Winds",
        group: "overlays",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS"],
        data_keys: ["wind_u_850hpa", "wind_v_850hpa"],
        make_layers(data, grid) {
            // Keep knot conversion on the GPU so barbs thin the raw fields first.
            const u = data["wind_u_850hpa"].multiply(MS_TO_KT);
            const v = data["wind_v_850hpa"].multiply(MS_TO_KT);
            const wind = new apgl.ComputedVectorField(u, v, {relative_to: "earth"});
            const barbs = new apgl.Barbs(wind, {
                color: "#ffffff", thin_fac: isobaricBarbThinFactor(grid),
                line_width: 1.5, barb_size_multiplier: 0.8,
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_wind_850hpa", barbs),
                ],
                colorbar: [],
                sampler: (lon, lat) => ({
                    "wind_u_850hpa": u.sampleField(lon, lat),
                    "wind_v_850hpa": v.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_geopotential_height_700hpa": {
        label: "700-mb Heights",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 700-mb Heights",
        group: "overlays",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS"],
        data_keys: ["geopotential_height_700hpa"],
        make_layers(data, grid) {
            const field = data["geopotential_height_700hpa"].multiply(0.1);
            const fieldContour = new apgl.Contour(field.renderCPU(), {
                interval: 3, color: "#ffffff", line_width: 2, line_style: "-",
            });
            const fieldLabels = new apgl.ContourLabels(fieldContour, {
                text_color: "#ffffff", halo: true, halo_color: "#000000",
                font_size: 14, density: 0.5,
                font_url_template: "/static/font/{fontstack}/{range}.pbf",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_geopotential_height_700hpa_contours", fieldContour),
                    new apgl.PlotLayer("dynamical_suite_geopotential_height_700hpa_labels", fieldLabels),
                ],
                colorbar: [],
                sampler: (lon, lat) => ({
                    "geopotential_height_700hpa": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_wind_700hpa": {
        label: "700-mb Winds",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 700-mb Winds",
        group: "overlays",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS"],
        data_keys: ["wind_u_700hpa", "wind_v_700hpa"],
        make_layers(data, grid) {
            // Keep knot conversion on the GPU so barbs thin the raw fields first.
            const u = data["wind_u_700hpa"].multiply(MS_TO_KT);
            const v = data["wind_v_700hpa"].multiply(MS_TO_KT);
            const wind = new apgl.ComputedVectorField(u, v, {relative_to: "earth"});
            const barbs = new apgl.Barbs(wind, {
                color: "#ffffff", thin_fac: isobaricBarbThinFactor(grid),
                line_width: 1.5, barb_size_multiplier: 0.8,
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_wind_700hpa", barbs),
                ],
                colorbar: [],
                sampler: (lon, lat) => ({
                    "wind_u_700hpa": u.sampleField(lon, lat),
                    "wind_v_700hpa": v.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_geopotential_height_500hpa": {
        label: "500-mb Heights",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 500-mb Heights",
        group: "overlays",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS"],
        data_keys: ["geopotential_height_500hpa"],
        make_layers(data, grid) {
            const field = data["geopotential_height_500hpa"].multiply(0.1);
            const fieldContour = new apgl.Contour(field.renderCPU(), {
                interval: 6, color: "#ffffff", line_width: 2, line_style: "-",
            });
            const fieldLabels = new apgl.ContourLabels(fieldContour, {
                text_color: "#ffffff", halo: true, halo_color: "#000000",
                font_size: 14, density: 0.5,
                font_url_template: "/static/font/{fontstack}/{range}.pbf",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_geopotential_height_500hpa_contours", fieldContour),
                    new apgl.PlotLayer("dynamical_suite_geopotential_height_500hpa_labels", fieldLabels),
                ],
                colorbar: [],
                sampler: (lon, lat) => ({
                    "geopotential_height_500hpa": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_wind_500hpa": {
        label: "500-mb Winds",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 500-mb Winds",
        group: "overlays",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS"],
        data_keys: ["wind_u_500hpa", "wind_v_500hpa"],
        make_layers(data, grid) {
            // Keep knot conversion on the GPU so barbs thin the raw fields first.
            const u = data["wind_u_500hpa"].multiply(MS_TO_KT);
            const v = data["wind_v_500hpa"].multiply(MS_TO_KT);
            const wind = new apgl.ComputedVectorField(u, v, {relative_to: "earth"});
            const barbs = new apgl.Barbs(wind, {
                color: "#ffffff", thin_fac: isobaricBarbThinFactor(grid),
                line_width: 1.5, barb_size_multiplier: 0.8,
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_wind_500hpa", barbs),
                ],
                colorbar: [],
                sampler: (lon, lat) => ({
                    "wind_u_500hpa": u.sampleField(lon, lat),
                    "wind_v_500hpa": v.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_geopotential_height_300hpa": {
        label: "300-mb Heights",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 300-mb Heights",
        group: "overlays",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS"],
        data_keys: ["geopotential_height_300hpa"],
        make_layers(data, grid) {
            const field = data["geopotential_height_300hpa"].multiply(0.1);
            const fieldContour = new apgl.Contour(field.renderCPU(), {
                interval: 6, color: "#ffffff", line_width: 2, line_style: "-",
            });
            const fieldLabels = new apgl.ContourLabels(fieldContour, {
                text_color: "#ffffff", halo: true, halo_color: "#000000",
                font_size: 14, density: 0.5,
                font_url_template: "/static/font/{fontstack}/{range}.pbf",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_geopotential_height_300hpa_contours", fieldContour),
                    new apgl.PlotLayer("dynamical_suite_geopotential_height_300hpa_labels", fieldLabels),
                ],
                colorbar: [],
                sampler: (lon, lat) => ({
                    "geopotential_height_300hpa": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_wind_300hpa": {
        label: "300-mb Winds",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 300-mb Winds",
        group: "overlays",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS"],
        data_keys: ["wind_u_300hpa", "wind_v_300hpa"],
        make_layers(data, grid) {
            // Keep knot conversion on the GPU so barbs thin the raw fields first.
            const u = data["wind_u_300hpa"].multiply(MS_TO_KT);
            const v = data["wind_v_300hpa"].multiply(MS_TO_KT);
            const wind = new apgl.ComputedVectorField(u, v, {relative_to: "earth"});
            const barbs = new apgl.Barbs(wind, {
                color: "#ffffff", thin_fac: isobaricBarbThinFactor(grid),
                line_width: 1.5, barb_size_multiplier: 0.8,
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_wind_300hpa", barbs),
                ],
                colorbar: [],
                sampler: (lon, lat) => ({
                    "wind_u_300hpa": u.sampleField(lon, lat),
                    "wind_v_300hpa": v.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_geopotential_height_200hpa": {
        label: "200-mb Heights",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 200-mb Heights",
        group: "overlays",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS"],
        data_keys: ["geopotential_height_200hpa"],
        make_layers(data, grid) {
            const field = data["geopotential_height_200hpa"].multiply(0.1);
            const fieldContour = new apgl.Contour(field.renderCPU(), {
                interval: 6, color: "#ffffff", line_width: 2, line_style: "-",
            });
            const fieldLabels = new apgl.ContourLabels(fieldContour, {
                text_color: "#ffffff", halo: true, halo_color: "#000000",
                font_size: 14, density: 0.5,
                font_url_template: "/static/font/{fontstack}/{range}.pbf",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_geopotential_height_200hpa_contours", fieldContour),
                    new apgl.PlotLayer("dynamical_suite_geopotential_height_200hpa_labels", fieldLabels),
                ],
                colorbar: [],
                sampler: (lon, lat) => ({
                    "geopotential_height_200hpa": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_wind_200hpa": {
        label: "200-mb Winds",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 200-mb Winds",
        group: "overlays",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS"],
        data_keys: ["wind_u_200hpa", "wind_v_200hpa"],
        make_layers(data, grid) {
            // Keep knot conversion on the GPU so barbs thin the raw fields first.
            const u = data["wind_u_200hpa"].multiply(MS_TO_KT);
            const v = data["wind_v_200hpa"].multiply(MS_TO_KT);
            const wind = new apgl.ComputedVectorField(u, v, {relative_to: "earth"});
            const barbs = new apgl.Barbs(wind, {
                color: "#ffffff", thin_fac: isobaricBarbThinFactor(grid),
                line_width: 1.5, barb_size_multiplier: 0.8,
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_wind_200hpa", barbs),
                ],
                colorbar: [],
                sampler: (lon, lat) => ({
                    "wind_u_200hpa": u.sampleField(lon, lat),
                    "wind_v_200hpa": v.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_bulk_wind_difference": {
        label: "10-m to 500-mb Bulk Wind Difference",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 10-m to 500-mb Bulk Wind Difference",
        group: "shear",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS"],
        data_keys: ["bulk_wind_difference_10m_500hpa_u", "bulk_wind_difference_10m_500hpa_v"],
        make_layers(data, grid) {
            // Keep knot conversion on the GPU so barbs thin the raw fields first.
            const u = data["bulk_wind_difference_10m_500hpa_u"].multiply(MS_TO_KT);
            const v = data["bulk_wind_difference_10m_500hpa_v"].multiply(MS_TO_KT);
            const wind = new apgl.ComputedVectorField(u, v, {relative_to: "earth"});
            const barbs = new apgl.Barbs(wind, {
                color: "#ffffff", thin_fac: isobaricBarbThinFactor(grid),
                line_width: 1.5, barb_size_multiplier: 0.8,
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_bulk_wind_difference", barbs),
                ],
                colorbar: [],
                sampler: (lon, lat) => ({
                    "bulk_wind_difference_10m_500hpa_u": u.sampleField(lon, lat),
                    "bulk_wind_difference_10m_500hpa_v": v.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_tropopause_pressure": {
        label: "Tropopause Pressure",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} Tropopause Pressure",
        group: "basic",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS"],
        data_keys: ["tropopause_pressure"],
        make_layers(data, grid) {
            const field = data["tropopause_pressure"];
            const cmap = new apgl.ColorMap(
                [50, 100, 150, 200, 250, 300, 350, 400, 450, 500],
                ["#ffffff", "#d7eaf7", "#78b7de", "#2879b4", "#56ad84", "#f0dc69", "#ef994b", "#cc4c3b", "#7b2866"],
                {underflow_color: "#00000000", overflow_color: "#7b2866"},
            );
            const colorbar = apgl.makeColorBar(cmap, {
                label: "Tropopause Pressure (hPa)", ticks: [50, 100, 200, 300, 400, 500],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_tropopause_pressure", new apgl.ContourFill(field, {cmap})),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "tropopause_pressure": field.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_upper_air_850hpa": {
        label: "850-mb Heights / Temperature / Winds / RH ≥70%",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 850-mb Heights / Temperature / Winds / RH ≥70%",
        group: "basic",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS"],
        data_keys: ["geopotential_height_850hpa", "wind_u_850hpa", "wind_v_850hpa", "temperature_850hpa", "relative_humidity_850hpa"],
        make_layers(data, grid) {
            // Keep knot conversion on the GPU so barbs thin the raw fields first.
            const u = data["wind_u_850hpa"].multiply(MS_TO_KT);
            const v = data["wind_v_850hpa"].multiply(MS_TO_KT);
            const wind = new apgl.ComputedVectorField(u, v, {relative_to: "earth"});
            const barbs = new apgl.Barbs(wind, {
                color: ISOBARIC_COLORS.wind, thin_fac: isobaricBarbThinFactor(grid),
                line_width: 1.5, barb_size_multiplier: 0.8,
            });
            const cmap = COLORMAPS.webnmap_moisture_low;
            const humidity = data["relative_humidity_850hpa"];
            const fill = new apgl.ContourFill(humidity, {cmap});
            const heightContour = new apgl.Contour(data["geopotential_height_850hpa"].renderCPU(), {
                interval: 30, color: ISOBARIC_COLORS.height, line_width: 2, line_style: "-",
            });
            const heightLabels = new apgl.ContourLabels(heightContour, {
                text_color: ISOBARIC_COLORS.height, halo: true, halo_color: "#000000",
                font_size: 14, density: 0.5,
                font_url_template: "/static/font/{fontstack}/{range}.pbf",
            });
            const temperatureContour = makeIsobaricTemperatureContour(data["temperature_850hpa"].renderCPU(), {
                interval: 2, line_width: 2, line_style: "--",
            });
            const temperatureLabels = makeIsobaricTemperatureLabels(temperatureContour, {
                halo: true, halo_color: "#000000",
                font_size: 14, density: 0.5,
                label_formatter: value => `${value}°C`,
                font_url_template: "/static/font/{fontstack}/{range}.pbf",
            });
            const colorbar = apgl.makeColorBar(cmap, {
                label: "850-mb Relative Humidity (%)", ticks: [70, 80, 90, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_upper_air_850hpa_fill", fill),
                    new apgl.PlotLayer("dynamical_suite_upper_air_850hpa_height_contours", heightContour),
                    new apgl.PlotLayer("dynamical_suite_upper_air_850hpa_height_labels", heightLabels),
                    new apgl.PlotLayer("dynamical_suite_upper_air_850hpa_temperature_contours", temperatureContour),
                    new apgl.PlotLayer("dynamical_suite_upper_air_850hpa_temperature_labels", temperatureLabels),
                    new apgl.PlotLayer("dynamical_suite_upper_air_850hpa_barbs", barbs),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "geopotential_height_850hpa": data["geopotential_height_850hpa"].sampleField(lon, lat),
                    "wind_u_850hpa": u.sampleField(lon, lat),
                    "wind_v_850hpa": v.sampleField(lon, lat),
                    "temperature_850hpa": data["temperature_850hpa"].sampleField(lon, lat),
                    "relative_humidity_850hpa": humidity.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_upper_air_700hpa": {
        label: "700-mb Heights / Temperature / Winds / RH ≥70%",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 700-mb Heights / Temperature / Winds / RH ≥70%",
        group: "basic",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS"],
        data_keys: ["geopotential_height_700hpa", "wind_u_700hpa", "wind_v_700hpa", "temperature_700hpa", "relative_humidity_700hpa"],
        make_layers(data, grid) {
            // Keep knot conversion on the GPU so barbs thin the raw fields first.
            const u = data["wind_u_700hpa"].multiply(MS_TO_KT);
            const v = data["wind_v_700hpa"].multiply(MS_TO_KT);
            const wind = new apgl.ComputedVectorField(u, v, {relative_to: "earth"});
            const barbs = new apgl.Barbs(wind, {
                color: ISOBARIC_COLORS.wind, thin_fac: isobaricBarbThinFactor(grid),
                line_width: 1.5, barb_size_multiplier: 0.8,
            });
            const cmap = COLORMAPS.webnmap_moisture_low;
            const humidity = data["relative_humidity_700hpa"];
            const fill = new apgl.ContourFill(humidity, {cmap});
            const heightContour = new apgl.Contour(data["geopotential_height_700hpa"].renderCPU(), {
                interval: 30, color: ISOBARIC_COLORS.height, line_width: 2, line_style: "-",
            });
            const heightLabels = new apgl.ContourLabels(heightContour, {
                text_color: ISOBARIC_COLORS.height, halo: true, halo_color: "#000000",
                font_size: 14, density: 0.5,
                font_url_template: "/static/font/{fontstack}/{range}.pbf",
            });
            const temperatureContour = makeIsobaricTemperatureContour(data["temperature_700hpa"].renderCPU(), {
                interval: 2, line_width: 2, line_style: "--",
            });
            const temperatureLabels = makeIsobaricTemperatureLabels(temperatureContour, {
                halo: true, halo_color: "#000000",
                font_size: 14, density: 0.5,
                label_formatter: value => `${value}°C`,
                font_url_template: "/static/font/{fontstack}/{range}.pbf",
            });
            const colorbar = apgl.makeColorBar(cmap, {
                label: "700-mb Relative Humidity (%)", ticks: [70, 80, 90, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_upper_air_700hpa_fill", fill),
                    new apgl.PlotLayer("dynamical_suite_upper_air_700hpa_height_contours", heightContour),
                    new apgl.PlotLayer("dynamical_suite_upper_air_700hpa_height_labels", heightLabels),
                    new apgl.PlotLayer("dynamical_suite_upper_air_700hpa_temperature_contours", temperatureContour),
                    new apgl.PlotLayer("dynamical_suite_upper_air_700hpa_temperature_labels", temperatureLabels),
                    new apgl.PlotLayer("dynamical_suite_upper_air_700hpa_barbs", barbs),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "geopotential_height_700hpa": data["geopotential_height_700hpa"].sampleField(lon, lat),
                    "wind_u_700hpa": u.sampleField(lon, lat),
                    "wind_v_700hpa": v.sampleField(lon, lat),
                    "temperature_700hpa": data["temperature_700hpa"].sampleField(lon, lat),
                    "relative_humidity_700hpa": humidity.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_upper_air_500hpa": {
        label: "500-mb Heights / Temperature / Winds / RH ≥70%",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 500-mb Heights / Temperature / Winds / RH ≥70%",
        group: "basic",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS"],
        data_keys: ["geopotential_height_500hpa", "wind_u_500hpa", "wind_v_500hpa", "temperature_500hpa", "relative_humidity_500hpa"],
        make_layers(data, grid) {
            // Keep knot conversion on the GPU so barbs thin the raw fields first.
            const u = data["wind_u_500hpa"].multiply(MS_TO_KT);
            const v = data["wind_v_500hpa"].multiply(MS_TO_KT);
            const wind = new apgl.ComputedVectorField(u, v, {relative_to: "earth"});
            const barbs = new apgl.Barbs(wind, {
                color: ISOBARIC_COLORS.wind, thin_fac: isobaricBarbThinFactor(grid),
                line_width: 1.5, barb_size_multiplier: 0.8,
            });
            const cmap = COLORMAPS.webnmap_moisture_mid;
            const humidity = data["relative_humidity_500hpa"];
            const fill = new apgl.ContourFill(humidity, {cmap});
            const heightContour = new apgl.Contour(data["geopotential_height_500hpa"].renderCPU(), {
                interval: 60, color: ISOBARIC_COLORS.height, line_width: 2, line_style: "-",
            });
            const heightLabels = new apgl.ContourLabels(heightContour, {
                text_color: ISOBARIC_COLORS.height, halo: true, halo_color: "#000000",
                font_size: 14, density: 0.5,
                font_url_template: "/static/font/{fontstack}/{range}.pbf",
            });
            const temperatureContour = makeIsobaricTemperatureContour(data["temperature_500hpa"].renderCPU(), {
                interval: 2, line_width: 2, line_style: "--",
            });
            const temperatureLabels = makeIsobaricTemperatureLabels(temperatureContour, {
                halo: true, halo_color: "#000000",
                font_size: 14, density: 0.5,
                label_formatter: value => `${value}°C`,
                font_url_template: "/static/font/{fontstack}/{range}.pbf",
            });
            const colorbar = apgl.makeColorBar(cmap, {
                label: "500-mb Relative Humidity (%)", ticks: [70, 80, 90, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_upper_air_500hpa_fill", fill),
                    new apgl.PlotLayer("dynamical_suite_upper_air_500hpa_height_contours", heightContour),
                    new apgl.PlotLayer("dynamical_suite_upper_air_500hpa_height_labels", heightLabels),
                    new apgl.PlotLayer("dynamical_suite_upper_air_500hpa_temperature_contours", temperatureContour),
                    new apgl.PlotLayer("dynamical_suite_upper_air_500hpa_temperature_labels", temperatureLabels),
                    new apgl.PlotLayer("dynamical_suite_upper_air_500hpa_barbs", barbs),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "geopotential_height_500hpa": data["geopotential_height_500hpa"].sampleField(lon, lat),
                    "wind_u_500hpa": u.sampleField(lon, lat),
                    "wind_v_500hpa": v.sampleField(lon, lat),
                    "temperature_500hpa": data["temperature_500hpa"].sampleField(lon, lat),
                    "relative_humidity_500hpa": humidity.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_upper_air_300hpa": {
        label: "300-mb Heights / Winds and Wind Speed",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 300-mb Heights / Winds and Wind Speed",
        group: "basic",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_GFS"],
        data_keys: ["geopotential_height_300hpa", "wind_u_300hpa", "wind_v_300hpa"],
        make_layers(data, grid) {
            // Keep knot conversion on the GPU so barbs thin the raw fields first.
            const u = data["wind_u_300hpa"].multiply(MS_TO_KT);
            const v = data["wind_v_300hpa"].multiply(MS_TO_KT);
            const wind = new apgl.ComputedVectorField(u, v, {relative_to: "earth"});
            const barbs = new apgl.Barbs(wind, {
                color: "#b8f3ff", thin_fac: isobaricBarbThinFactor(grid),
                line_width: 1.5, barb_size_multiplier: 0.8,
            });
            const cmap = COLORMAPS.webnmap_wind300mb;
            const speed = wind.magnitude();
            const fill = new apgl.ContourFill(speed, {cmap});
            const heightContour = new apgl.Contour(data["geopotential_height_300hpa"].renderCPU(), {
                interval: 120, color: "#ffffff", line_width: 2, line_style: "-",
            });
            const heightLabels = new apgl.ContourLabels(heightContour, {
                text_color: "#ffffff", halo: true, halo_color: "#000000",
                font_size: 14, density: 0.5,
                font_url_template: "/static/font/{fontstack}/{range}.pbf",
            });
            const colorbar = apgl.makeColorBar(cmap, {
                label: "300-mb Wind Speed (kt)", ticks: [20, 40, 60, 80, 100, 120, 140, 160, 180],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_upper_air_300hpa_fill", fill),
                    new apgl.PlotLayer("dynamical_suite_upper_air_300hpa_height_contours", heightContour),
                    new apgl.PlotLayer("dynamical_suite_upper_air_300hpa_height_labels", heightLabels),
                    new apgl.PlotLayer("dynamical_suite_upper_air_300hpa_barbs", barbs),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "geopotential_height_300hpa": data["geopotential_height_300hpa"].sampleField(lon, lat),
                    "wind_u_300hpa": u.sampleField(lon, lat),
                    "wind_v_300hpa": v.sampleField(lon, lat),
                    "wind_speed_300hpa": speed.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_upper_air_850hpa_grid": {
        label: "850-mb Heights / Temperature / Winds / RH ≥70%",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 850-mb Heights / Temperature / Winds / RH ≥70%",
        group: "basic",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48", "DYNAMICAL_RRFS", "DYNAMICAL_RRFS84"],
        data_keys: ["geopotential_height_850hpa", "wind_u_850hpa", "wind_v_850hpa", "temperature_850hpa", "relative_humidity_850hpa"],
        make_layers(data, grid) {
            // Keep knot conversion on the GPU so barbs thin the raw fields first.
            const u = data["wind_u_850hpa"].multiply(MS_TO_KT);
            const v = data["wind_v_850hpa"].multiply(MS_TO_KT);
            const wind = new apgl.ComputedVectorField(u, v, {relative_to: "grid"});
            const barbs = new apgl.Barbs(wind, {
                color: ISOBARIC_COLORS.wind, thin_fac: isobaricBarbThinFactor(grid),
                line_width: 1.5, barb_size_multiplier: 0.8,
            });
            const cmap = COLORMAPS.webnmap_moisture_low;
            const humidity = data["relative_humidity_850hpa"];
            const fill = new apgl.ContourFill(humidity, {cmap});
            const heightContour = new apgl.Contour(data["geopotential_height_850hpa"].renderCPU(), {
                interval: 30, color: ISOBARIC_COLORS.height, line_width: 2, line_style: "-",
            });
            const heightLabels = new apgl.ContourLabels(heightContour, {
                text_color: ISOBARIC_COLORS.height, halo: true, halo_color: "#000000",
                font_size: 14, density: 0.5,
                font_url_template: "/static/font/{fontstack}/{range}.pbf",
            });
            const temperatureContour = makeIsobaricTemperatureContour(data["temperature_850hpa"].renderCPU(), {
                interval: 2, line_width: 2, line_style: "--",
            });
            const temperatureLabels = makeIsobaricTemperatureLabels(temperatureContour, {
                halo: true, halo_color: "#000000",
                font_size: 14, density: 0.5,
                label_formatter: value => `${value}°C`,
                font_url_template: "/static/font/{fontstack}/{range}.pbf",
            });
            const colorbar = apgl.makeColorBar(cmap, {
                label: "850-mb Relative Humidity (%)", ticks: [70, 80, 90, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_upper_air_850hpa_grid_fill", fill),
                    new apgl.PlotLayer("dynamical_suite_upper_air_850hpa_grid_height_contours", heightContour),
                    new apgl.PlotLayer("dynamical_suite_upper_air_850hpa_grid_height_labels", heightLabels),
                    new apgl.PlotLayer("dynamical_suite_upper_air_850hpa_grid_temperature_contours", temperatureContour),
                    new apgl.PlotLayer("dynamical_suite_upper_air_850hpa_grid_temperature_labels", temperatureLabels),
                    new apgl.PlotLayer("dynamical_suite_upper_air_850hpa_grid_barbs", barbs),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "geopotential_height_850hpa": data["geopotential_height_850hpa"].sampleField(lon, lat),
                    "wind_u_850hpa": u.sampleField(lon, lat),
                    "wind_v_850hpa": v.sampleField(lon, lat),
                    "temperature_850hpa": data["temperature_850hpa"].sampleField(lon, lat),
                    "relative_humidity_850hpa": humidity.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_upper_air_700hpa_grid": {
        label: "700-mb Heights / Temperature / Winds / RH ≥70%",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 700-mb Heights / Temperature / Winds / RH ≥70%",
        group: "basic",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48", "DYNAMICAL_RRFS", "DYNAMICAL_RRFS84"],
        data_keys: ["geopotential_height_700hpa", "wind_u_700hpa", "wind_v_700hpa", "temperature_700hpa", "relative_humidity_700hpa"],
        make_layers(data, grid) {
            // Keep knot conversion on the GPU so barbs thin the raw fields first.
            const u = data["wind_u_700hpa"].multiply(MS_TO_KT);
            const v = data["wind_v_700hpa"].multiply(MS_TO_KT);
            const wind = new apgl.ComputedVectorField(u, v, {relative_to: "grid"});
            const barbs = new apgl.Barbs(wind, {
                color: ISOBARIC_COLORS.wind, thin_fac: isobaricBarbThinFactor(grid),
                line_width: 1.5, barb_size_multiplier: 0.8,
            });
            const cmap = COLORMAPS.webnmap_moisture_low;
            const humidity = data["relative_humidity_700hpa"];
            const fill = new apgl.ContourFill(humidity, {cmap});
            const heightContour = new apgl.Contour(data["geopotential_height_700hpa"].renderCPU(), {
                interval: 30, color: ISOBARIC_COLORS.height, line_width: 2, line_style: "-",
            });
            const heightLabels = new apgl.ContourLabels(heightContour, {
                text_color: ISOBARIC_COLORS.height, halo: true, halo_color: "#000000",
                font_size: 14, density: 0.5,
                font_url_template: "/static/font/{fontstack}/{range}.pbf",
            });
            const temperatureContour = makeIsobaricTemperatureContour(data["temperature_700hpa"].renderCPU(), {
                interval: 2, line_width: 2, line_style: "--",
            });
            const temperatureLabels = makeIsobaricTemperatureLabels(temperatureContour, {
                halo: true, halo_color: "#000000",
                font_size: 14, density: 0.5,
                label_formatter: value => `${value}°C`,
                font_url_template: "/static/font/{fontstack}/{range}.pbf",
            });
            const colorbar = apgl.makeColorBar(cmap, {
                label: "700-mb Relative Humidity (%)", ticks: [70, 80, 90, 100],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_upper_air_700hpa_grid_fill", fill),
                    new apgl.PlotLayer("dynamical_suite_upper_air_700hpa_grid_height_contours", heightContour),
                    new apgl.PlotLayer("dynamical_suite_upper_air_700hpa_grid_height_labels", heightLabels),
                    new apgl.PlotLayer("dynamical_suite_upper_air_700hpa_grid_temperature_contours", temperatureContour),
                    new apgl.PlotLayer("dynamical_suite_upper_air_700hpa_grid_temperature_labels", temperatureLabels),
                    new apgl.PlotLayer("dynamical_suite_upper_air_700hpa_grid_barbs", barbs),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "geopotential_height_700hpa": data["geopotential_height_700hpa"].sampleField(lon, lat),
                    "wind_u_700hpa": u.sampleField(lon, lat),
                    "wind_v_700hpa": v.sampleField(lon, lat),
                    "temperature_700hpa": data["temperature_700hpa"].sampleField(lon, lat),
                    "relative_humidity_700hpa": humidity.sampleField(lon, lat),
                }),
            };
        },
    },

    "dynamical_suite_upper_air_500hpa_grid": {
        label: "500-mb Heights / Temperature / Winds / RH ≥70%",
        description: "500-mb geopotential height and temperature contours with wind barbs and relative humidity shading at and above 70%.",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 500-mb Heights / Temperature / Winds / RH ≥70%",
        group: "basic",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48", "DYNAMICAL_RRFS", "DYNAMICAL_RRFS84"],
        data_keys: ["geopotential_height_500hpa", "wind_u_500hpa", "wind_v_500hpa", "temperature_500hpa", "relative_humidity_500hpa"],
        make_layers: make500mbLayers,
        make_components: make500mbComponentPlan,
    },

    "dynamical_suite_upper_air_300hpa_grid": {
        label: "300-mb Heights / Winds and Wind Speed",
        title: "{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} 300-mb Heights / Winds and Wind Speed",
        group: "basic",
        ensemble_tags: [],
        available_for: ["DYNAMICAL_HRRR", "DYNAMICAL_HRRR18", "DYNAMICAL_HRRR48", "DYNAMICAL_RRFS", "DYNAMICAL_RRFS84"],
        data_keys: ["geopotential_height_300hpa", "wind_u_300hpa", "wind_v_300hpa"],
        make_layers(data, grid) {
            // Keep knot conversion on the GPU so barbs thin the raw fields first.
            const u = data["wind_u_300hpa"].multiply(MS_TO_KT);
            const v = data["wind_v_300hpa"].multiply(MS_TO_KT);
            const wind = new apgl.ComputedVectorField(u, v, {relative_to: "grid"});
            const barbs = new apgl.Barbs(wind, {
                color: "#b8f3ff", thin_fac: isobaricBarbThinFactor(grid),
                line_width: 1.5, barb_size_multiplier: 0.8,
            });
            const cmap = COLORMAPS.webnmap_wind300mb;
            const speed = wind.magnitude();
            const fill = new apgl.ContourFill(speed, {cmap});
            const heightContour = new apgl.Contour(data["geopotential_height_300hpa"].renderCPU(), {
                interval: 120, color: "#ffffff", line_width: 2, line_style: "-",
            });
            const heightLabels = new apgl.ContourLabels(heightContour, {
                text_color: "#ffffff", halo: true, halo_color: "#000000",
                font_size: 14, density: 0.5,
                font_url_template: "/static/font/{fontstack}/{range}.pbf",
            });
            const colorbar = apgl.makeColorBar(cmap, {
                label: "300-mb Wind Speed (kt)", ticks: [20, 40, 60, 80, 100, 120, 140, 160, 180],
                orientation: "horizontal", tick_direction: "bottom", fontface: "Trebuchet MS",
            });
            return {
                layers: [
                    new apgl.PlotLayer("dynamical_suite_upper_air_300hpa_grid_fill", fill),
                    new apgl.PlotLayer("dynamical_suite_upper_air_300hpa_grid_height_contours", heightContour),
                    new apgl.PlotLayer("dynamical_suite_upper_air_300hpa_grid_height_labels", heightLabels),
                    new apgl.PlotLayer("dynamical_suite_upper_air_300hpa_grid_barbs", barbs),
                ],
                colorbar: [colorbar],
                sampler: (lon, lat) => ({
                    "geopotential_height_300hpa": data["geopotential_height_300hpa"].sampleField(lon, lat),
                    "wind_u_300hpa": u.sampleField(lon, lat),
                    "wind_v_300hpa": v.sampleField(lon, lat),
                    "wind_speed_300hpa": speed.sampleField(lon, lat),
                }),
            };
        },
    },
};
