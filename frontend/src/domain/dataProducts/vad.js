import * as apgl from 'autumnplot-gl';

import {MS_TO_KT, windFromUV as _windFromUV, normalizeProfileAltitudeKm,
    interpolateProfileWind as _interpolateAtHeight} from '../vadWinds.js';

function _isNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
}

function _firstValidWind(profileVars) {
    const uVals = profileVars?.u_wind?.values || [];
    const vVals = profileVars?.v_wind?.values || [];
    const n = Math.min(uVals.length, vVals.length);
    for (let i = 0; i < n; i++) {
        const u = uVals[i];
        const v = vVals[i];
        if (_isNum(u) && _isNum(v)) return _windFromUV(u, v);
    }
    return [null, null];
}

function _buildObsLayer(layerId, obsJson, spConfig, opts = {}) {
    const {
        thin_fac = 8,
        font_size = 14,
        font_face = 'Trebuchet MS',
        font_url_template = '/static/font/{fontstack}/{range}.pbf',
    } = opts;

    const grid = new apgl.UnstructuredGrid(obsJson.map((o) => o.coord));
    const field = new apgl.RawObsField(grid, obsJson.map((o) => o.data));
    const plot = new apgl.StationPlot(field, {
        config: spConfig,
        thin_fac,
        font_size,
        font_face,
        font_url_template,
    });

    return new apgl.PlotLayer(layerId, plot);
}

function _toObsJson(data) {
    return (data?.obs_json || []).map((o) => {
        const d = { ...(o.data || {}) };
        const profileVars = d?.profile?.variables || {};
        d.wind = _firstValidWind(profileVars);
        return {
            coord: o.coord,
            valid_time: o.valid_time,
            data: d,
        };
    });
}

function _toObsJsonAtLevel(data, targetMetersAgl) {
    const targetKmAgl = targetMetersAgl / 1000.0;
    return (data?.obs_json || []).map((o) => {
        const d = { ...(o.data || {}) };
        const profileVars = d?.profile?.variables || {};
        const stationElevM = d.station_elevation_m;
        const targetKmMsl = _isNum(stationElevM) ? stationElevM / 1000.0 + targetKmAgl : NaN;
        const [u, v] = _interpolateAtHeight(profileVars, targetKmMsl);
        d.wind = _windFromUV(u, v);
        d.vad_level_m_agl = targetMetersAgl;
        return {
            coord: o.coord,
            valid_time: o.valid_time,
            data: d,
        };
    });
}

function _toHodographField(data, opts = {}) {
    const maxLevels = Number.isFinite(opts.maxLevels)
        ? Math.max(2, opts.maxLevels)
        : Number.MAX_SAFE_INTEGER;
    const obs = data?.obs_json || [];
    const coords = [];
    const profiles = [];

    for (const o of obs) {
        const lon = o?.coord?.lon;
        const lat = o?.coord?.lat;
        const profileVars = o?.data?.profile?.variables || {};
        if (!_isNum(lon) || !_isNum(lat)) continue;

        const zKmVals = normalizeProfileAltitudeKm(profileVars?.altitude);
        const uVals = profileVars?.u_wind?.values || [];
        const vVals = profileVars?.v_wind?.values || [];
        const n = Math.min(zKmVals.length, uVals.length, vVals.length, maxLevels);

        const zipped = [];
        for (let i = 0; i < n; i++) {
            const z = zKmVals[i];
            const u = uVals[i];
            const v = vVals[i];
            if (!_isNum(z) || !_isNum(u) || !_isNum(v)) continue;
            zipped.push({ z, u, v });
        }

        if (zipped.length < 2) continue;
        zipped.sort((a, b) => a.z - b.z);

        coords.push({ lon, lat });
        profiles.push({
            ilon: profiles.length,
            jlat: 0,
            station_id: o?.data?.station_id || null,
            valid_time: o?.valid_time || null,
            profile_id: o?.data?.profile_id || o?.data?.vertical_profile?.identity?.profile_id || null,
            revision: o?.data?.revision || o?.data?.vertical_profile?.identity?.revision || null,
            z: new Float32Array(zipped.map((p) => p.z)),
            u: new Float32Array(zipped.map((p) => p.u * MS_TO_KT)),
            v: new Float32Array(zipped.map((p) => p.v * MS_TO_KT)),
        });
    }

    if (!profiles.length) {
        const fallback = obs.find((item) => _isNum(item?.coord?.lon) && _isNum(item?.coord?.lat));
        const lon = fallback?.coord?.lon ?? -97.5;
        const lat = fallback?.coord?.lat ?? 38.5;
        coords.push({ lon, lat });
        profiles.push({
            ilon: 0,
            jlat: 0,
            station_id: fallback?.data?.station_id || null,
            valid_time: fallback?.valid_time || null,
            profile_id: fallback?.data?.profile_id || fallback?.data?.vertical_profile?.identity?.profile_id || null,
            revision: fallback?.data?.revision || fallback?.data?.vertical_profile?.identity?.revision || null,
            z: new Float32Array([0, 1]),
            u: new Float32Array([0, 0]),
            v: new Float32Array([0, 0]),
        });
    }

    if (typeof window !== 'undefined') window.NmapVADProfiles = obs;

    const grid = new apgl.UnstructuredGrid(coords);
    return new apgl.RawProfileField(grid, profiles);
}

export default {
    vad_profile_barbs: {
        label: 'VAD Profile Barbs',
        group: 'point',
        available_for: ['VAD_PROFILE'],
        data_keys: ['profile', 'station_id'],

        make_layers(data, _grid) {
            const obsJson = _toObsJson(data);
            const layer = _buildObsLayer(
                'vad_profile_barbs',
                obsJson,
                {
                    station_id: {
                        type: 'string', pos: 'ur', color: '#f4f4f4', halo: false,
                    },
                    wind: { type: 'barb', pos: 'c', color: '#70ffe6' },
                },
                { thin_fac: 10, font_size: 13 },
            );
            return { layers: [layer], colorbar: [], sampler: null };
        },
    },

    vad_profile_barbs_500m: {
        label: 'VAD Barbs 500 m',
        group: 'point',
        available_for: ['VAD_PROFILE'],
        data_keys: ['profile', 'station_id', 'station_elevation_m'],

        make_layers(data, _grid) {
            const obsJson = _toObsJsonAtLevel(data, 500);
            const layer = _buildObsLayer(
                'vad_profile_barbs_500m',
                obsJson,
                {
                    station_id: { type: 'string', pos: 'ur', color: '#f4f4f4', halo: false },
                    wind: { type: 'barb', pos: 'c', color: '#b3fffc' },
                },
                { thin_fac: 10, font_size: 13 },
            );
            return { layers: [layer], colorbar: [], sampler: null };
        },
    },

    vad_profile_barbs_1km: {
        label: 'VAD Barbs 1 km',
        group: 'point',
        available_for: ['VAD_PROFILE'],
        data_keys: ['profile', 'station_id', 'station_elevation_m'],

        make_layers(data, _grid) {
            const obsJson = _toObsJsonAtLevel(data, 1000);
            const layer = _buildObsLayer(
                'vad_profile_barbs_1km',
                obsJson,
                {
                    station_id: { type: 'string', pos: 'ur', color: '#f4f4f4', halo: false },
                    wind: { type: 'barb', pos: 'c', color: '#8be2ff' },
                },
                { thin_fac: 10, font_size: 13 },
            );
            return { layers: [layer], colorbar: [], sampler: null };
        },
    },

    vad_profile_barbs_3km: {
        label: 'VAD Barbs 3 km',
        group: 'point',
        available_for: ['VAD_PROFILE'],
        data_keys: ['profile', 'station_id', 'station_elevation_m'],

        make_layers(data, _grid) {
            const obsJson = _toObsJsonAtLevel(data, 3000);
            const layer = _buildObsLayer(
                'vad_profile_barbs_3km',
                obsJson,
                {
                    station_id: { type: 'string', pos: 'ur', color: '#f4f4f4', halo: false },
                    wind: { type: 'barb', pos: 'c', color: '#7db4ff' },
                },
                { thin_fac: 10, font_size: 13 },
            );
            return { layers: [layer], colorbar: [], sampler: null };
        },
    },

    vad_profile_barbs_6km: {
        label: 'VAD Barbs 6 km',
        group: 'point',
        available_for: ['VAD_PROFILE'],
        data_keys: ['profile', 'station_id', 'station_elevation_m'],

        make_layers(data, _grid) {
            const obsJson = _toObsJsonAtLevel(data, 6000);
            const layer = _buildObsLayer(
                'vad_profile_barbs_6km',
                obsJson,
                {
                    station_id: { type: 'string', pos: 'ur', color: '#f4f4f4', halo: false },
                    wind: { type: 'barb', pos: 'c', color: '#7a8cff' },
                },
                { thin_fac: 10, font_size: 13 },
            );
            return { layers: [layer], colorbar: [], sampler: null };
        },
    },

    vad_profile_hodographs: {
        label: 'VAD Hodographs',
        group: 'point',
        available_for: ['VAD_PROFILE'],
        data_keys: ['profile', 'station_id'],

        make_layers(data, _grid) {
            const profileField = _toHodographField(data);
            if (!profileField) return { layers: [], colorbar: [], sampler: null };

            const heightCmap = new apgl.ColorMap(
                [0, 0.5, 1, 2, 3, 6, 9, 12],
                ['#fff3bf', '#a5f3fc', '#67e8f9', '#22d3ee', '#38bdf8', '#6366f1', '#a78bfa'],
                { underflow_color: '#fff3bf', overflow_color: '#a78bfa' },
            );

            const hodographs = new apgl.Hodographs(profileField, {
                thin_fac: 2,
                hodo_line_width: 3.0,
                background_line_width: 1.6,
                max_wind_speed_ring: 40,
                bgcolor: '#dbe7ff',
                height_cmap: heightCmap,
            });
            const layer = new apgl.PlotLayer('vad_profile_hodographs', hodographs);
            return { layers: [layer], colorbar: [], sampler: null };
        },
    },
};
