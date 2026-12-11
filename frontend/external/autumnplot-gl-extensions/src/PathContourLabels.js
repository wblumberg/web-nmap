import {PlotComponent, Color, UnstructuredGrid} from 'autumnplot-gl';
import {TextCollection} from 'autumnplot-gl/lib/TextCollection.js';
import {WGLBuffer} from 'autumn-wgl';
import {disposeCollection} from './RendererLifecycle.js';
import {unpackLine} from './PackedLines.js';
import {shareCollectionResources} from './SharedGeometryResources.js';

const mercator = ([lon, lat]) => [(lon + 180) / 360,
    (1 - Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360)) / Math.PI) / 2];

/** Autumnplot ContourLabels spacing/staggering, applied to precomputed paths.
 * Keep its zoom thinning and font renderer, adding screen-projected tangents.
 */
export function contourPathLabelSpecs(features, maxZoom, density = 1) {
    const spacing = 0.006 / density * 2 ** (7 - Math.min(10, maxZoom));
    const firstLevel = Math.min(...features.map(f => Number(f.properties.level)));
    const labels = [];
    for (const feature of features) {
        const line = unpackLine(feature.geometry.coordinates);
        const projected = line.map(mercator);
        let distance = 0;
        let target = spacing * (((Number(feature.properties.level) - firstLevel) / 2) % 1);
        for (let i = 1; i < line.length; i++) {
            const dx = projected[i][0] - projected[i - 1][0], dy = projected[i][1] - projected[i - 1][1];
            const length = Math.hypot(dx, dy);
            if (!length) continue;
            while (target < distance + length) {
                const t = (target - distance) / length;
                labels.push({lon: line[i - 1][0] + t * (line[i][0] - line[i - 1][0]),
                    lat: line[i - 1][1] + t * (line[i][1] - line[i - 1][1]),
                    text: String(feature.properties.level), color: feature.style.line_color,
                    tangent: [dx / length * 0.00001, dy / length * 0.00001]});
                target += spacing;
            }
            distance += length;
        }
    }
    return labels;
}

function attachTangents(gl, collection, specs) {
    const tangents = new Float32Array(specs.reduce((n, spec) => n + spec.text.length * 12, 0));
    let offset = 0;
    for (const spec of specs) for (let i = 0; i < spec.text.length * 6; i++) {
        tangents[offset++] = spec.tangent[0]; tangents[offset++] = spec.tangent[1];
    }
    collection.path_tangents = new WGLBuffer(gl, tangents, 2, gl.TRIANGLE_STRIP);
    const manager = collection.shader_manager;
    manager.vertex_shader_src = manager.vertex_shader_src
        .replace('in vec2 a_offset;', 'in vec2 a_offset;\nin vec2 a_tangent;')
        .replace('mat4 map_stretch_matrix =', `
        vec4 path_anchor = projectTile(a_pos.xy + globe_offset);
        vec4 path_next = projectTile(a_pos.xy + globe_offset + a_tangent);
        vec2 direction = (path_next.xy / path_next.w - path_anchor.xy / path_anchor.w) * vec2(u_map_width, u_map_height);
        float magnitude = length(direction);
        vec2 unit_direction = magnitude > 0.000001 ? direction / magnitude : vec2(1., 0.);
        if (unit_direction.x < 0.) unit_direction = -unit_direction;
        offset = mat2(unit_direction.x, unit_direction.y, -unit_direction.y, unit_direction.x) * offset;
        mat4 map_stretch_matrix =`);
    shareCollectionResources(gl, collection);
    const shared = collection.shader_manager;
    const getProgram = shared.getShaderProgram.bind(shared), decorated = new WeakMap();
    // The underlying program is shared. Its per-frame tangent attribute must
    // be supplied by this collection without mutating the shared program.
    collection.shader_manager = Object.create(shared);
    collection.shader_manager.getShaderProgram = (...args) => {
        const program = getProgram(...args);
        if (!decorated.has(program)) {
            decorated.set(program, new Proxy(program, {get(target, property) {
                if (property === 'use') return (attributes, ...rest) =>
                    target.use({...attributes, a_tangent: collection.path_tangents}, ...rest);
                const value = target[property];
                return typeof value === 'function' ? value.bind(target) : value;
            }}));
        }
        return decorated.get(program);
    };
}

function release(gl, collection) {
    if (collection.path_tangents) gl.deleteBuffer(collection.path_tangents.buffer);
    collection.path_tangents = null;
    disposeCollection(gl, collection);
}

export class PathContourLabels extends PlotComponent {
    constructor(features) {super(); this.features = features; this.collections = []; this.owner = null;}
    async onAdd(map, gl) {
        const owner = this.owner = {map, gl};
        const specs = contourPathLabelSpecs(this.features, map.getMaxZoom());
        if (!specs.length) return;
        const zooms = new UnstructuredGrid(specs).getMinVisibleZoom(4);
        const batches = new Map();
        specs.forEach((spec, i) => {
            spec.min_zoom = zooms[i];
            if (!batches.has(spec.color)) batches.set(spec.color, []);
            batches.get(spec.color).push(spec);
        });
        const results = await Promise.allSettled([...batches].map(async ([color, labels]) => {
            const collection = await TextCollection.make(gl, labels,
                map.getStyle().glyphs.replace('{fontstack}', 'Trebuchet MS'), {
                    horizontal_align: 'center', vertical_align: 'middle', font_size: 12,
                    text_color: Color.fromHex(color), halo_color: Color.fromHex('#ffffff'), halo: true,
                });
            try {attachTangents(gl, collection, labels); return collection;}
            catch (error) {release(gl, collection); throw error;}
        }));
        const collections = results.filter(r => r.status === 'fulfilled').map(r => r.value);
        const failure = results.find(r => r.status === 'rejected');
        if (failure || this.owner !== owner) {
            collections.forEach(collection => release(gl, collection));
            if (failure) throw failure.reason;
            return;
        }
        this.collections = collections;
        map.triggerRepaint();
    }
    render(gl, arg) {
        if (!this.owner) return;
        const {map} = this.owner, canvas = map.getCanvas();
        this.collections.forEach(collection => collection.render(gl, arg, [canvas.width, canvas.height], map.getZoom()));
    }
    dispose(gl = this.owner?.gl) {
        this.collections.forEach(collection => release(gl, collection));
        this.collections = []; this.owner = null;
    }
}
