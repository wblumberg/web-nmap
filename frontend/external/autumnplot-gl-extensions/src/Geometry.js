import { PlotComponent, Color, ColorMap } from 'autumnplot-gl';
import earcut, { flatten } from 'earcut';
import { LngLat } from 'autumnplot-gl/lib/Map.js';
import { PolylineCollection } from 'autumnplot-gl/lib/PolylineCollection.js';
import { TextCollection } from 'autumnplot-gl/lib/TextCollection.js';
import { normalizeOptions } from 'autumnplot-gl/lib/utils.js';
import { PolygonCollection } from './PolygonCollection.js';
import {ThinLineCollection} from './ThinLineCollection.js';
import {isPackedLine, unpackLine} from './PackedLines.js';
import {shareCollectionResources, releaseSharedCollection} from './SharedGeometryResources.js';
const geometry_component_defaults = {
    default_style: {},
    font_url_template: '',
    share_resources: false,
    thin_lines: false,
};
const polygon_style_defaults = {
    fill_color: null,
    fill_opacity: 0.25,
    outline_color: '#000000',
    outline_opacity: 1,
    outline_width: 2,
    outline_style: '-',
};
const line_style_defaults = {
    line_color: '#000000',
    line_opacity: 1,
    line_width: 2,
    line_style: '-',
    line_cmap: null,
};
const text_style_defaults = {
    text_color: '#000000',
    text_halo_color: '#ffffff',
    text_halo: false,
    text_font_size: 12,
    text_font_face: 'Trebuchet MS',
    text_cmap: null,
    text_horizontal_align: 'center',
    text_vertical_align: 'middle',
    text_offset_x: 0,
    text_offset_y: 0,
    text_min_zoom: 0,
};
const EPSILON = 1e-10;
function mergeStyle(base, override) {
    return { ...base, ...(override === undefined ? {} : override) };
}
function pointsEqual(a, b) {
    return Math.abs(a[0] - b[0]) < EPSILON && Math.abs(a[1] - b[1]) < EPSILON;
}
function normalizeRing(ring) {
    // Remove duplicated consecutive points and drop the closing point if present.
    const cleaned = [];
    ring.forEach(pt => {
        if (cleaned.length === 0 || !pointsEqual(cleaned[cleaned.length - 1], pt)) {
            cleaned.push(pt);
        }
    });
    if (cleaned.length > 1 && pointsEqual(cleaned[0], cleaned[cleaned.length - 1])) {
        cleaned.pop();
    }
    return cleaned;
}
function closeRing(ring) {
    if (ring.length === 0)
        return ring;
    if (pointsEqual(ring[0], ring[ring.length - 1]))
        return ring;
    return [...ring, ring[0]];
}
function ringToMercator(ring) {
    return ring.map(([lon, lat]) => {
        const pt = new LngLat(lon, lat).toMercatorCoord();
        return [pt.x, pt.y];
    }).filter(pt => !isNaN(pt[0]) && !isNaN(pt[1]));
}
function resolveColor(color, opacity) {
    if (color === null || color === undefined)
        return null;
    const base = Color.fromHex(color);
    if (opacity === undefined)
        return base;
    return base.withOpacity(base.a * opacity);
}
function toLineData(vertices, data) {
    const length = isPackedLine(vertices) ? vertices.length/2 : vertices.length;
    if (length < 2)
        return null;
    if (data !== undefined && data.length !== length) {
        console.warn('Line data length does not match vertex count; ignoring line data.');
        return { vertices: vertices };
    }
    return data === undefined ? { vertices: vertices } : { vertices: vertices, data: data };
}
function pointInRing(lon, lat, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i];
        const [xj, yj] = ring[j];
        if ((yi > lat) !== (yj > lat) && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
}
function nearLine(lon, lat, line, tolerance) {
    for (let i = 1; i < line.length; i++) {
        const [x, y] = line[i - 1];
        const dx = line[i][0] - x;
        const dy = line[i][1] - y;
        const length = dx * dx + dy * dy;
        const t = length ? Math.max(0, Math.min(1, ((lon - x) * dx + (lat - y) * dy) / length)) : 0;
        if (Math.hypot(lon - x - t * dx, lat - y - t * dy) <= tolerance) return true;
    }
    return false;
}
function releaseCollection(gl, collection) {
    releaseSharedCollection(gl, collection);
    for (const name of ['vertices', 'extrusion', 'offset', 'min_zoom', 'line_data', 'anchors', 'offsets', 'texcoords', 'data']) {
        const buffer = collection[name];
        if (buffer?.buffer) gl.deleteBuffer(buffer.buffer);
    }
    for (const texture of [collection.texture, collection.dash_texture,
        collection.cmap_gpu?.gl_elems?.cmap_texture, collection.cmap_gpu?.gl_elems?.cmap_nonlin_texture]) {
        texture?.delete();
    }
    for (const program of collection.shader_manager?.program_map?.values() ?? []) {
        for (const shader of gl.getAttachedShaders(program.prog) ?? []) gl.deleteShader(shader);
        gl.deleteProgram(program.prog);
    }
}
/**
 * Plot polygons, lines, and text from a collection of geometry features.
 *
 * This component is designed as a thin, general layer that uses existing
 * autumnplot-gl rendering primitives (PolylineCollection, TextCollection, and
 * PolygonCollection). It keeps the feature format GeoJSON-like so it can be
 * extended to other geometry types later.
 */
class GeometryComponent extends PlotComponent {
    constructor(features, opts) {
        super();
        this.features = features;
        this.gl_elems = null;
        this.fill_collections = null;
        this.line_collections = null;
        this.text_collections = null;
        this.opts = normalizeOptions(opts, geometry_component_defaults);
        this.build_id = 0;
        this.cmap_ids = new WeakMap();
        this.cmap_counter = 0;
    }
    /**
     * Replace the current feature list and rebuild the geometry collections.
     */
    async updateFeatures(features) {
        this.features = features;
        await this.rebuildCollections();
    }
    queryPoint(lon, lat, tolerance = 0.25) {
        return this.features.filter(({ geometry }) => {
            if (!geometry) return false;
            const c = geometry.coordinates;
            const inPolygon = rings => rings.length > 0 && pointInRing(lon, lat, rings[0])
                && !rings.slice(1).some(ring => pointInRing(lon, lat, ring));
            switch (geometry.type) {
                case 'Point': return Math.hypot(lon - c[0], lat - c[1]) <= tolerance;
                case 'MultiPoint': return c.some(p => Math.hypot(lon - p[0], lat - p[1]) <= tolerance);
                case 'LineString': return nearLine(lon, lat, c, tolerance);
                case 'PackedLineString': return nearLine(lon, lat, unpackLine(c), tolerance);
                case 'MultiLineString': return c.some(line => nearLine(lon, lat, line, tolerance));
                case 'Polygon': return inPolygon(c);
                case 'MultiPolygon': return c.some(inPolygon);
                default: return false;
            }
        });
    }
    /**
     * @internal
     */
    async onAdd(map, gl) {
        this.gl_elems = { map: map, gl: gl };
        await this.rebuildCollections();
    }
    dispose(gl) {
        this.build_id++;
        if (gl) {
            for (const collection of [
                ...(this.fill_collections ?? []), ...(this.line_collections ?? []),
                ...(this.text_collections ?? []),
            ]) releaseCollection(gl, collection);
        }
        this.fill_collections = null;
        this.line_collections = null;
        this.text_collections = null;
        this.gl_elems = null;
    }
    /**
     * @internal
     */
    render(gl, arg) {
        if (this.gl_elems === null)
            return;
        const map = this.gl_elems.map;
        const map_width = map.getCanvas().width;
        const map_height = map.getCanvas().height;
        const map_zoom = map.getZoom();
        const map_bearing = map.getBearing();
        const map_pitch = map.getPitch();
        if (this.fill_collections !== null) {
            this.fill_collections.forEach(fc => fc.render(gl, arg));
        }
        if (this.line_collections !== null) {
            this.line_collections.forEach(lc => lc.render(gl, arg, [map_width, map_height], map_zoom, map_bearing, map_pitch));
        }
        if (this.text_collections !== null) {
            this.text_collections.forEach(tc => tc.render(gl, arg, [map_width, map_height], map_zoom));
        }
    }
    getCmapId(cmap) {
        const existing = this.cmap_ids.get(cmap);
        if (existing !== undefined)
            return existing;
        this.cmap_counter += 1;
        this.cmap_ids.set(cmap, this.cmap_counter);
        return this.cmap_counter;
    }
    async rebuildCollections() {
        if (this.gl_elems === null)
            return;
        const build_id = ++this.build_id;
        const { map, gl } = this.gl_elems;
        const base_polygon_style = mergeStyle(polygon_style_defaults, this.opts.default_style);
        const base_line_style = mergeStyle(line_style_defaults, this.opts.default_style);
        const base_text_style = mergeStyle(text_style_defaults, this.opts.default_style);
        const fill_buckets = new Map();
        const line_buckets = new Map();
        const text_buckets = new Map();
        const font_url_template = this.opts.font_url_template !== '' ? this.opts.font_url_template : map.getStyle().glyphs;
        let text_cmap_warned = false;
        const addText = (lon, lat, text, style, text_value, min_zoom_override) => {
            if (font_url_template === undefined) {
                console.warn('No font URL template available; text labels will not render.');
                return;
            }
            const text_style = mergeStyle(base_text_style, style);
            const font_face = text_style.text_font_face;
            const text_color = Color.fromHex(text_style.text_color);
            let text_cmap = text_style.text_cmap;
            if (text_style.text_cmap !== null) {
                if (text_value === undefined || isNaN(text_value)) {
                    if (!text_cmap_warned) {
                        console.warn('Text colormap provided without numeric data; using text_color instead.');
                        text_cmap_warned = true;
                    }
                    text_cmap = null;
                }
            }
            const text_opts = {
                horizontal_align: text_style.text_horizontal_align,
                vertical_align: text_style.text_vertical_align,
                font_size: text_style.text_font_size,
                halo: text_style.text_halo,
                text_color: text_color,
                cmap: text_cmap,
                halo_color: Color.fromHex(text_style.text_halo_color),
                offset_x: text_style.text_offset_x,
                offset_y: text_style.text_offset_y,
            };
            const key = JSON.stringify({
                font_face: font_face,
                font_size: text_opts.font_size,
                halo: text_opts.halo,
                text_color: text_style.text_color,
                halo_color: text_style.text_halo_color,
                offset_x: text_opts.offset_x,
                offset_y: text_opts.offset_y,
                h_align: text_opts.horizontal_align,
                v_align: text_opts.vertical_align,
                cmap: text_cmap === null ? null : this.getCmapId(text_cmap),
            });
            if (!text_buckets.has(key)) {
                text_buckets.set(key, { opts: text_opts, font_face: font_face, text: [] });
            }
            const text_min_zoom = min_zoom_override !== undefined ? min_zoom_override : text_style.text_min_zoom;
            const bucket = text_buckets.get(key);
            const spec = { lon: lon, lat: lat, text: text, min_zoom: text_min_zoom };
            if (text_cmap !== null) spec.data_value = text_value;
            bucket.text.push(spec);
        };
        const addLine = (vertices, style, data) => {
            const line_style = mergeStyle(base_line_style, style);
            if (line_style.line_color === null && line_style.line_cmap === null) {
                return;
            }
            const line_color = resolveColor(line_style.line_color, line_style.line_opacity);
            let line_cmap = line_style.line_cmap === undefined ? null : line_style.line_cmap;
            if (line_cmap !== null && data === undefined) {
                console.warn('Line colormap provided without data; falling back to line color.');
                line_cmap = null;
            }
            if (line_color === null && line_cmap === null) {
                return;
            }
            if (line_cmap !== null && data?.length !== (isPackedLine(vertices) ? vertices.length/2 : vertices.length)) {
                console.warn('Line data length does not match vertex count; using line color.');
                line_cmap = null;
            }
            const line_data = toLineData(vertices, line_cmap !== null ? data : undefined);
            if (line_data === null)
                return;
            const cmap_id = line_cmap === null ? 'none' : `cmap:${this.getCmapId(line_cmap)}`;
            const key = JSON.stringify({
                color: line_color === null ? null : line_color.toRGBAHex(),
                width: line_style.line_width,
                style: line_style.line_style,
                cmap: cmap_id,
            });
            if (!line_buckets.has(key)) {
                // Default to black if we have a colormap but no explicit line color.
                const bucket_color = line_color === null ? Color.fromHex('#000000') : line_color;
                line_buckets.set(key, {
                    style: { line_width: line_style.line_width, line_style: line_style.line_style },
                    color: bucket_color,
                    cmap: line_cmap,
                    lines: []
                });
            }
            line_buckets.get(key).lines.push(line_data);
        };
        const addPolygonFill = (rings, style) => {
            const polygon_style = mergeStyle(base_polygon_style, style);
            if (polygon_style.fill_color === null || polygon_style.fill_color === undefined) {
                return;
            }
            if (!rings.length || polygon_style.fill_opacity === 0) return;
            const projected = rings.map(ring => ringToMercator(normalizeRing(ring)));
            if (projected[0].length < 3) return;
            const flat = flatten(projected.filter(ring => ring.length >= 3));
            const triangles = earcut(flat.vertices, flat.holes, flat.dimensions)
                .flatMap(index => [flat.vertices[index * 2], flat.vertices[index * 2 + 1]]);
            if (triangles.length === 0)
                return;
            const fill_color = Color.fromHex(polygon_style.fill_color);
            const fill_opacity = polygon_style.fill_opacity === undefined ? 1 : polygon_style.fill_opacity;
            const key = JSON.stringify({
                color: fill_color.toRGBAHex(),
                opacity: fill_opacity,
            });
            if (!fill_buckets.has(key)) {
                fill_buckets.set(key, { color: fill_color, opacity: fill_opacity, vertices: [] });
            }
            const vertices = fill_buckets.get(key).vertices;
            for (const value of triangles) vertices.push(value);
        };
        const addPolygonOutline = (rings, style) => {
            const polygon_style = mergeStyle(base_polygon_style, style);
            if (polygon_style.outline_color === null || polygon_style.outline_color === undefined) {
                return;
            }
            const outline_style = {
                line_color: polygon_style.outline_color,
                line_opacity: polygon_style.outline_opacity,
                line_width: polygon_style.outline_width,
                line_style: polygon_style.outline_style,
            };
            rings.forEach(ring => {
                const cleaned = normalizeRing(ring);
                if (cleaned.length < 2)
                    return;
                const closed = closeRing(cleaned);
                addLine(closed, outline_style);
            });
        };
        this.features.forEach(feature => {
            const geometry = feature.geometry;
            if (geometry === undefined || geometry === null)
                return;
            switch (geometry.type) {
                case 'PackedLineString':
                    addLine(PolylineCollection.acceptsPackedLines ? geometry.coordinates : unpackLine(geometry.coordinates),
                        feature.style ?? {}, feature.data);
                    break;
                case 'Polygon':
                    addPolygonFill(geometry.coordinates, feature.style === undefined ? {} : feature.style);
                    addPolygonOutline(geometry.coordinates, feature.style === undefined ? {} : feature.style);
                    break;
                case 'MultiPolygon':
                    geometry.coordinates.forEach(poly => {
                        addPolygonFill(poly, feature.style === undefined ? {} : feature.style);
                        addPolygonOutline(poly, feature.style === undefined ? {} : feature.style);
                    });
                    break;
                case 'LineString': {
                    const data = Array.isArray(feature.data) && typeof feature.data[0] === 'number' ? feature.data : undefined;
                    addLine(geometry.coordinates, feature.style === undefined ? {} : feature.style, data);
                    break;
                }
                case 'MultiLineString': {
                    let data;
                    if (Array.isArray(feature.data)) {
                        if (Array.isArray(feature.data[0])) {
                            data = feature.data;
                        }
                        else if (typeof feature.data[0] === 'number') {
                            let offset = 0;
                            data = geometry.coordinates.map(line => {
                                const values = feature.data.slice(offset, offset + line.length);
                                offset += line.length;
                                return values;
                            });
                        }
                    }
                    geometry.coordinates.forEach((line, idx) => {
                        const line_data = data !== undefined ? data[idx] : undefined;
                        addLine(line, feature.style === undefined ? {} : feature.style, line_data);
                    });
                    break;
                }
                case 'Point': {
                    const text = typeof feature.text === 'string' ? feature.text : undefined;
                    const text_value = typeof feature.data === 'number' ? feature.data : undefined;
                    if (text !== undefined && text.length > 0) {
                        addText(geometry.coordinates[0], geometry.coordinates[1], text, feature.style === undefined ? {} : feature.style, text_value, feature.min_zoom);
                    }
                    break;
                }
                case 'MultiPoint': {
                    const text_array = Array.isArray(feature.text) ? feature.text : undefined;
                    const data_array = Array.isArray(feature.data) ? feature.data : undefined;
                    const data_value = typeof feature.data === 'number' ? feature.data : undefined;
                    geometry.coordinates.forEach((coord, idx) => {
                        let text = '';
                        if (text_array !== undefined) {
                            text = text_array[idx] === undefined ? '' : text_array[idx];
                        }
                        else if (typeof feature.text === 'string') {
                            text = feature.text;
                        }
                        if (text.length > 0) {
                            const text_value = data_array !== undefined ? data_array[idx] : data_value;
                            addText(coord[0], coord[1], text, feature.style === undefined ? {} : feature.style, text_value, feature.min_zoom);
                        }
                    });
                    break;
                }
                case 'PackedMultiPoint': {
                    const coords = geometry.coordinates;
                    if (coords.length % 2 !== 0 || feature.text_codes?.length !== coords.length / 2
                        || feature.data?.length !== coords.length / 2) {
                        throw new Error('PackedMultiPoint coordinates, text codes, and data must have matching lengths');
                    }
                    for (let i = 0; i < coords.length / 2; i++) {
                        const text = feature.text_code_map?.[feature.text_codes[i]] ?? '';
                        if (text) addText(coords[2 * i], coords[2 * i + 1], text,
                            feature.style ?? {}, feature.data[i], feature.min_zoom);
                    }
                    break;
                }
                default:
                    console.warn(`[GeometryComponent] Unsupported geometry type: ${geometry.type}`);
            }
        });
        const fill_collections = [...fill_buckets.values()].map(bucket => {
            return new PolygonCollection(gl, new Float32Array(bucket.vertices), { color: bucket.color.toRGBAHex(), opacity: bucket.opacity });
        });
        const line_promises = [...line_buckets.values()].map(async (bucket) => {
            const opts = {
                line_width: bucket.style.line_width,
                line_style: bucket.style.line_style,
            };
            if (bucket.cmap !== null) {
                const opacity = bucket.color.a;
                const cmap = bucket.cmap;
                opts.cmap = new ColorMap(cmap.levels, cmap.colors.map(color => color.withOpacity(color.a * opacity)), {
                    underflow_color: cmap.underflow_color?.withOpacity(cmap.underflow_color.a * opacity),
                    overflow_color: cmap.overflow_color?.withOpacity(cmap.overflow_color.a * opacity),
                });
            }
            else {
                opts.color = bucket.color.toRGBAHex();
            }
            if (this.opts.thin_lines && bucket.cmap === null && opts.line_width === 1 && opts.line_style === '-') {
                return new ThinLineCollection(gl,bucket.lines,opts);
            }
            return await PolylineCollection.make(gl, bucket.lines, opts);
        });
        const text_promises = [...text_buckets.values()].map(async (bucket) => {
            if (font_url_template === undefined)
                return null;
            const font_url = font_url_template.replace('{fontstack}', bucket.font_face);
            return await TextCollection.make(gl, bucket.text, font_url, bucket.opts);
        });
        const results = await Promise.allSettled([...line_promises, ...text_promises]);
        const failed = results.find(result => result.status === 'rejected');
        if (failed) {
            for (const result of results) {
                if (result.status === 'fulfilled' && result.value) releaseCollection(gl, result.value);
            }
            fill_collections.forEach(collection => releaseCollection(gl, collection));
            throw failed.reason;
        }
        const line_collections = results.slice(0, line_promises.length).map(result => result.value);
        const text_collections = results.slice(line_promises.length).map(result => result.value).filter(Boolean);
        if (this.opts.share_resources) {
            [...line_collections, ...text_collections].forEach(collection => shareCollectionResources(gl, collection));
        }
        if (this.build_id !== build_id) {
            [...fill_collections, ...line_collections, ...text_collections].forEach(collection => releaseCollection(gl, collection));
            return;
        }
        for (const collection of [
            ...(this.fill_collections ?? []), ...(this.line_collections ?? []),
            ...(this.text_collections ?? []),
        ]) releaseCollection(gl, collection);
        this.fill_collections = fill_collections;
        this.line_collections = line_collections;
        this.text_collections = text_collections;
        map.triggerRepaint();
    }
}
/**
 * Convenience helper for creating a rectangular watch box polygon feature.
 * @param corners - Four corners of the box in lon/lat order.
 */
function createWatchBox(corners, style) {
    if (corners.length < 4) {
        throw 'createWatchBox expects four corner points';
    }
    return {
        geometry: {
            type: 'Polygon',
            coordinates: [corners],
        },
        style: style,
    };
}
/**
 * Convenience helper for creating a warning polygon feature.
 * @param vertices - Polygon vertices in lon/lat order.
 */
function createWarningBox(vertices, style) {
    return {
        geometry: {
            type: 'Polygon',
            coordinates: [vertices],
        },
        style: style,
    };
}
/**
 * Convenience helper for creating a colored track line feature.
 * @param points - Track points in order.
 * @param style - Optional style overrides (line color, width, colormap).
 */
function createTrack(points, style) {
    const coordinates = points.map(p => [p.lon, p.lat]);
    const data = points.map(p => p.value).filter(v => v !== undefined);
    return {
        geometry: {
            type: 'LineString',
            coordinates: coordinates,
        },
        data: data.length === points.length ? data : undefined,
        style: style,
    };
}
/**
 * Convenience helper for building a spaghetti plot from multiple line members.
 * @param lines - Array of line coordinate arrays.
 */
function createSpaghettiPlot(lines, style) {
    return lines.map(line => ({
        geometry: {
            type: isPackedLine(line) ? 'PackedLineString' : 'LineString',
            coordinates: line,
        },
        style: style,
    }));
}
export { GeometryComponent, createWatchBox, createWarningBox, createTrack, createSpaghettiPlot };
