import * as apgl from 'autumnplot-gl';
import { GeometryComponent } from 'autumnplot-gl-extensions';

const MODEL_COLORS = {
    OFCL: '#f97316',
    HAFA: '#38bdf8',
    HAFB: '#22c55e',
    HFSA: '#38bdf8',
    HFSB: '#22c55e',
    HWRF: '#38bdf8',
    HMON: '#22c55e',
    AVNO: '#facc15',
    AEMN: '#a78bfa',
    TVCN: '#f472b6',
    CTCX: '#34d399',
    UKXI: '#93c5fd',
    __default__: '#e2e8f0',
};

const INTENSITY_LEVELS = [0, 34, 64, 83, 96, 113, 137, 200];
const INTENSITY_COLORS = ['#94a3b8', '#7dd3fc', '#22c55e', '#facc15', '#fb923c', '#ef4444', '#a855f7'];

function _isNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
}

function _modelColor(model) {
    if (!model) return MODEL_COLORS.__default__;
    const code = String(model).toUpperCase();
    if (MODEL_COLORS[code]) return MODEL_COLORS[code];
    // Stable member colors remain recognizable across cycles and source layers.
    let hash = 0;
    for (const char of code) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
    return ['#38bdf8', '#4ade80', '#fbbf24', '#f472b6', '#a78bfa', '#2dd4bf', '#fb923c'][hash % 7];
}

function _intensityColor(maxWindKt) {
    if (!_isNum(maxWindKt)) return '#cbd5e1';
    for (let i = 0; i < INTENSITY_LEVELS.length - 1; i++) {
        const lo = INTENSITY_LEVELS[i];
        const hi = INTENSITY_LEVELS[i + 1];
        if (maxWindKt >= lo && maxWindKt < hi) return INTENSITY_COLORS[i];
    }
    return INTENSITY_COLORS[INTENSITY_COLORS.length - 1];
}

function _trackModelLabel(props) {
    return (props?.model || '?').toString().toUpperCase().trim();
}

function _trackStormLabel(props) {
    const name = (props?.storm_name || '').toString().trim();
    // Fall back to storm_id but strip basin code prefix (e.g. 'AL02' → keep as-is only if no name)
    return (name && name.toUpperCase() !== 'INVEST') ? name : (props?.storm_id || '?').toString().trim();
}

function _trackLabel(p) {
    const fhr = _isNum(p.fhr) ? `F${String(p.fhr).padStart(3, '0')}` : '';
    const wind = _isNum(p.max_wind_kt) ? `${Math.round(p.max_wind_kt)} kt` : '';
    const pressure = _isNum(p.min_pressure_mb) ? `${Math.round(p.min_pressure_mb)} mb` : '';
    return [_trackStormLabel(p), p.model, fhr, wind, pressure].filter(Boolean).join(' ');
}

function _makeSampler(comp) {
    return (lon, lat) => {
        const hits = comp?.queryPoint?.(lon, lat)?.filter(f => f.properties?.model) || [];
        const labels = hits.map(({properties: p}) => {
            const nearest = p.forecast_points?.reduce((best, point) => {
                const [x, y] = point.coordinates;
                const dx = ((x - lon + 540) % 360 - 180) * Math.cos(lat * Math.PI / 180);
                const distance = dx * dx + (y-lat) ** 2;
                return !best || distance < best.distance ? {point, distance} : best;
            }, null)?.point;
            const sample = nearest ? {...p, ...nearest} : p;
            return [_trackLabel(sample), p.technique_label, p.cycle_time && `Init ${p.cycle_time}`,
                sample.valid_time && `Valid ${sample.valid_time}`].filter(Boolean).join(' · ');
        });
        return labels.length ? {Cyclone: [...new Set(labels)].join(' | ')} : null;
    };
}

function _asFeatureCollection(data) {
    return data?._all || { type: 'FeatureCollection', features: [] };
}

// Colormap shared for intensity-by-vertex track rendering
const INTENSITY_CMAP = new apgl.ColorMap(
    INTENSITY_LEVELS,
    INTENSITY_COLORS,
    { underflow_color: INTENSITY_COLORS[0], overflow_color: INTENSITY_COLORS[INTENSITY_COLORS.length - 1] },
);

function _toTrackGeomFeatures(fc, opts = {}) {
    if (!fc?.features?.length) return [];
    const colorBy = opts.colorBy || 'model';

    return fc.features.flatMap((f) => {
        const g = f?.geometry;
        const p = f?.properties || {};
        if (!g || (g.type !== 'LineString' && g.type !== 'MultiLineString')) return [];

        const widthBase = _isNum(p.max_wind_kt) ? Math.max(1.5, Math.min(4.5, 1.5 + (p.max_wind_kt / 70))) : 2;

        if (colorBy === 'intensity' && Array.isArray(p.wind_kt_array) && p.wind_kt_array.length > 0) {
            if (g.type === 'LineString' && p.wind_kt_array.some(v => !_isNum(v))) {
                // Keep missing intensity visible in gray, without assigning a
                // hurricane category or feeding NaN into the colormap shader.
                return g.coordinates.slice(1).map((coordinate, index) => {
                    const values = p.wind_kt_array.slice(index, index + 2);
                    const known = values.every(_isNum);
                    return {geometry: {type: 'LineString', coordinates: [g.coordinates[index], coordinate]},
                        properties: p, ...(known ? {data: values} : {}),
                        style: {line_width: widthBase, line_opacity: 0.95, line_style: '-',
                            ...(known ? {line_cmap: INTENSITY_CMAP} : {line_color: '#cbd5e1'})}};
                });
            }
            // Per-vertex intensity coloring using the per-forecast-hour wind speeds
            const vertexData = p.wind_kt_array.map(v => (_isNum(v) ? v : NaN));
            return [{
                geometry: g,
                properties: p,
                data: vertexData,
                style: {
                    line_cmap: INTENSITY_CMAP,
                    line_width: widthBase,
                    line_opacity: 0.95,
                    line_style: '-',
                },
            }];
        }

        const color = colorBy === 'intensity'
            ? _intensityColor(p.max_wind_kt)
            : _modelColor(p.model);

        return [{
            geometry: g,
            properties: p,
            style: {
                line_color: color,
                line_width: widthBase,
                line_opacity: 0.95,
                line_style: '-',
            },
        }];
    });
}

function _extractLineStartCoordinate(geometry) {
    if (!geometry) return null;
    if (geometry.type === 'LineString') {
        return Array.isArray(geometry.coordinates) && geometry.coordinates.length ? geometry.coordinates[0] : null;
    }
    if (geometry.type === 'MultiLineString') {
        const firstLine = Array.isArray(geometry.coordinates) && geometry.coordinates.length ? geometry.coordinates[0] : null;
        return Array.isArray(firstLine) && firstLine.length ? firstLine[0] : null;
    }
    return null;
}

function _extractLineEndCoordinate(geometry) {
    if (!geometry) return null;
    if (geometry.type === 'LineString') {
        const c = geometry.coordinates;
        return Array.isArray(c) && c.length ? c[c.length - 1] : null;
    }
    if (geometry.type === 'MultiLineString') {
        const lines = geometry.coordinates;
        if (!Array.isArray(lines) || !lines.length) return null;
        const lastLine = lines[lines.length - 1];
        return Array.isArray(lastLine) && lastLine.length ? lastLine[lastLine.length - 1] : null;
    }
    return null;
}

function _toTrackLabelFeatures(fc) {
    if (!fc?.features?.length) return [];

    const startPts = [], startLabels = [];
    const endPts = [], endLabels = [];

    for (const f of fc.features) {
        const g = f?.geometry;
        const p = f?.properties || {};

        const startCoord = _extractLineStartCoordinate(g);
        if (startCoord?.length >= 2 && !p.segment_index) {
            startPts.push([startCoord[0], startCoord[1]]);
            startLabels.push(_trackStormLabel(p));
        }

        const endCoord = _extractLineEndCoordinate(g);
        if (endCoord?.length >= 2 && (p.segment_index ?? 0) === (p.segment_count ?? 1) - 1) {
            endPts.push([endCoord[0], endCoord[1]]);
            endLabels.push(_trackModelLabel(p));
        }
    }

    const features = [];
    if (startPts.length) {
        features.push({
            geometry: { type: 'MultiPoint', coordinates: startPts },
            text: startLabels,
            data: startLabels.map(() => 1),
            style: {
                text_color: '#fde68a',
                text_halo: true,
                text_halo_color: '#020617',
                text_font_size: 13,
            },
        });
    }
    if (endPts.length) {
        features.push({
            geometry: { type: 'MultiPoint', coordinates: endPts },
            text: endLabels,
            data: endLabels.map(() => 1),
            style: {
                text_color: '#f8fafc',
                text_halo: true,
                text_halo_color: '#020617',
                text_font_size: 11,
            },
        });
    }
    return features;
}

function _toForecastPointFeature(fc) {
    const features = [];
    for (const feature of fc?.features || []) {
        if (feature.geometry?.type !== 'Point') continue;
        const p = feature.properties || {};
        const knownWind = _isNum(p.max_wind_kt);
        // ASCII marker is present in the app's shipped glyph ranges.
        features.push({geometry: feature.geometry, properties: p, text: '+',
            data: knownWind ? p.max_wind_kt : NaN, style: {
                ...(knownWind ? {text_cmap: INTENSITY_CMAP} : {text_color: '#cbd5e1'}),
                text_halo: true, text_halo_color: '#020617', text_font_size: 15,
            }}, {geometry: feature.geometry, properties: p, text: _trackLabel(p), data: 1,
            style: {text_color: '#f8fafc', text_halo: true, text_halo_color: '#020617', text_font_size: 11,
                text_offset_x: 12, text_offset_y: 8}});
    }
    return {features, colorbar: features.length ? [_intensityKey()] : []};
}

function _intensityKey() {
    return apgl.makeColorBar(INTENSITY_CMAP, {
        label: 'Maximum wind (kt)', ticks: INTENSITY_LEVELS.slice(0, -1),
        fontface: 'Trebuchet MS', orientation: 'horizontal', tick_direction: 'bottom',
    });
}

function _makeTrackLayers(layerId, data, opts = {}) {
    const fc = _asFeatureCollection(data);
    const lineFeatures = _toTrackGeomFeatures(fc, opts);
    const labelFeatures = opts.labels ? _toTrackLabelFeatures(fc) : [];
    const singlePoints = _toForecastPointFeature({features: fc.features.filter(f => f.geometry?.type === 'Point')}).features;
    const geomComp = new GeometryComponent([...lineFeatures, ...labelFeatures, ...singlePoints]);

    return {
        layers: [new apgl.PlotLayer(layerId, geomComp)],
        colorbar: opts.colorBy === 'intensity' ? [_intensityKey()] : [],
        sampler: _makeSampler(geomComp),
    };
}

function _toBestTrackGeomFeatures(fc) {
    if (!fc?.features?.length) return [];
    return fc.features.flatMap((f) => {
        const g = f?.geometry;
        if (!g || (g.type !== 'LineString' && g.type !== 'MultiLineString')) return [];
        return [{
            geometry: g,
            properties: f?.properties || {},
            style: {
                line_color: '#ffffff',
                line_width: 3.5,
                line_opacity: 1.0,
                line_style: '--',
            },
        }];
    });
}

function _makeBestTrackLayers(layerId, data) {
    const fc = _asFeatureCollection(data);
    const lineFeatures = _toBestTrackGeomFeatures(fc);
    const labelFeatures = _toTrackLabelFeatures(fc);
    const geomComp = new GeometryComponent([...lineFeatures, ...labelFeatures]);
    return {
        layers: [new apgl.PlotLayer(layerId, geomComp)],
        colorbar: [],
        sampler: _makeSampler(geomComp),
    };
}

function _makePointLayers(layerId, data) {
    const fc = _asFeatureCollection(data);
    const built = _toForecastPointFeature(fc);
    if (!built.length && !built.features) {
        return { layers: [], colorbar: [], sampler: null };
    }

    const geomComp = new GeometryComponent(built.features);
    return {
        layers: [new apgl.PlotLayer(layerId, geomComp)],
        colorbar: built.colorbar || [],
        sampler: _makeSampler(geomComp),
    };
}

const products = {
    atcf_tracks_hafs: {
        label: 'Full Tracks · HAFS', group: 'cyclone_tracks',
        available_for: ['ATCF_TRACKS'], frame_mode: 'cycle', data_keys: ['_all'],
        default_query_params: {family: 'hafs', forecast_only: true},
        make_layers(data) {return _makeTrackLayers('atcf_tracks_hafs', data, {colorBy: 'intensity', labels: true});},
    },
    atcf_tracks_intensity: {
        label: 'Full Tracks · Maximum Wind', group: 'cyclone_tracks',
        available_for: ['ATCF_TRACKS', 'ENSEMBLE_TRACKER'], frame_mode: 'cycle', data_keys: ['_all'],
        default_query_params: {forecast_only: true},
        make_layers(data) {return _makeTrackLayers('atcf_tracks_intensity', data, {colorBy: 'intensity', labels: true});},
    },
    atcf_tracks_ensemble_means: {
        label: 'Full Tracks · Supplied Ensemble Means', group: 'cyclone_tracks',
        available_for: ['ATCF_TRACKS', 'ENSEMBLE_TRACKER'], frame_mode: 'cycle', data_keys: ['_all'],
        default_query_params: {role: 'mean'},
        make_layers(data) {return _makeTrackLayers('atcf_tracks_ensemble_means', data, {labels: true});},
    },
    atcf_points_ensemble_members: {
        label: 'Forecast Points · Ensemble Members and Control', group: 'cyclone_tracks',
        available_for: ['ATCF_TRACKS', 'ENSEMBLE_TRACKER'], frame_mode: 'fhr', data_keys: ['_all'],
        default_query_params: {members_only: true, forecast_only: true},
        make_layers(data) {return _makePointLayers('atcf_points_ensemble_members', data);},
    },
    atcf_tracks_all_models: {
        label: 'Full Tracks · All Forecast Models',
        group: 'cyclone_tracks',
        available_for: ['ATCF_TRACKS', 'ENSEMBLE_TRACKER'],
        frame_mode: 'cycle',
        data_keys: ['_all'],
        // exclude_best filters out the BEST track so only forecast models show
        default_query_params: { exclude_best: true, forecast_only: true },

        make_layers(data, _grid) {
            return _makeTrackLayers('atcf_tracks_all_models', data, {
                colorBy: 'model',
                labels: true,
            });
        },
    },

    atcf_tracks_best: {
        label: 'ATCF Best Track',
        group: 'cyclone_tracks',
        available_for: ['ATCF_TRACKS'],
        frame_mode: 'cycle',
        data_keys: ['_all'],
        default_query_params: { model: 'BEST' },

        make_layers(data, _grid) {
            return _makeBestTrackLayers('atcf_tracks_best', data);
        },
    },

    atcf_tracks_ofcl: {
        label: 'Full Tracks · NHC Official',
        group: 'cyclone_tracks',
        available_for: ['ATCF_TRACKS'],
        frame_mode: 'cycle',
        data_keys: ['_all'],
        default_query_params: { model: 'OFCL' },

        make_layers(data, _grid) {
            return _makeTrackLayers('atcf_tracks_ofcl', data, {
                colorBy: 'intensity',
                labels: true,
            });
        },
    },

    atcf_tracks_hwrf: {
        label: 'ATCF Tracks (HWRF)',
        group: 'cyclone_tracks',
        available_for: ['ATCF_TRACKS'],
        frame_mode: 'cycle',
        data_keys: ['_all'],
        default_query_params: { model: 'HWRF' },

        make_layers(data, _grid) {
            return _makeTrackLayers('atcf_tracks_hwrf', data, {
                colorBy: 'intensity',
                labels: true,
            });
        },
    },

    atcf_tracks_gefs: {
        label: 'Full Tracks · GEFS Members and Control',
        group: 'cyclone_tracks',
        available_for: ['ATCF_TRACKS', 'ENSEMBLE_TRACKER'],
        frame_mode: 'cycle',
        data_keys: ['_all'],
        // Include AC00 (control) as well as AP01–AP30.
        default_query_params: { family: 'gefs', members_only: true },

        make_layers(data, _grid) {
            return _makeTrackLayers('atcf_tracks_gefs', data, {
                colorBy: 'model',
                labels: false,
            });
        },
    },

    atcf_points_f024: {
        label: 'Forecast Points · Selected Forecast Hour',
        group: 'cyclone_tracks',
        available_for: ['ATCF_TRACKS', 'ENSEMBLE_TRACKER'],
        frame_mode: 'fhr',
        data_keys: ['_all'],
        default_query_params: {forecast_only: true},

        make_layers(data, _grid) {
            return _makePointLayers('atcf_points_f024', data);
        },
    },

    atcf_points_f048: {
        label: 'Forecast Points · NHC Official',
        group: 'cyclone_tracks',
        available_for: ['ATCF_TRACKS'],
        frame_mode: 'fhr',
        data_keys: ['_all'],
        default_query_params: { model: 'OFCL' },

        make_layers(data, _grid) {
            return _makePointLayers('atcf_points_f048', data);
        },
    },
};

for (const product of Object.values(products)) {
    product.description ??= product.frame_mode === 'cycle'
        ? 'Complete forecast tracks. The timeline steps initialization cycles; filters select available storms and guidance.'
        : 'Forecast positions at the selected run’s valid forecast hours. Filters select available storms, models and members.';
}
export default products;
