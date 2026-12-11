import {PlotComponent, PlotLayer} from 'autumnplot-gl';
import {positive} from './GlyphGeometry.js';

const vertex = `#version 300 es
precision highp float;
in vec2 a_local;
in vec4 a_color;
in float a_id;
uniform sampler2D u_anchors;
uniform int u_texture_width;
uniform bool u_background;
uniform int u_id_offset;
uniform vec2 u_viewport;
out vec4 v_color;
out vec2 v_local;
void main() {
    int id = u_background ? gl_InstanceID : int(a_id) + u_id_offset;
    vec4 anchor = texelFetch(u_anchors, ivec2(id % u_texture_width, id / u_texture_width), 0);
    vec2 pixel = anchor.xy + a_local;
    gl_Position = anchor.z > 0.5 ? vec4(pixel / u_viewport * vec2(2., -2.) + vec2(-1., 1.), 0., 1.) : vec4(2., 2., 0., 1.);
    v_color = a_color;
    v_local = a_local;
}`;
const fragment = `#version 300 es
precision highp float;
in vec4 v_color;
in vec2 v_local;
uniform vec2 u_size;
out vec4 color;
void main() {
    if (any(lessThan(v_local, vec2(0.))) || any(greaterThan(v_local, u_size))) discard;
    color = vec4(v_color.rgb * v_color.a, v_color.a);
}`;

const pools = new WeakMap();
function compile(gl, type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source); gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        const message = gl.getShaderInfoLog(shader); gl.deleteShader(shader); throw new Error(message);
    }
    return shader;
}

function buffer(gl, data) {
    const value = gl.createBuffer();
    if (!value) throw new Error('Could not allocate glyph buffer');
    gl.bindBuffer(gl.ARRAY_BUFFER, value); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    return value;
}

function acquire(gl, key, background) {
    let pool = pools.get(gl);
    if (!pool) {pool = new Map(); pools.set(gl, pool);}
    let resource = pool.get(key);
    if (!resource) {
        let vs, fs, program, backgroundBuffer;
        try {
            vs = compile(gl, gl.VERTEX_SHADER, vertex); fs = compile(gl, gl.FRAGMENT_SHADER, fragment);
            program = gl.createProgram();
            gl.attachShader(program, vs); gl.attachShader(program, fs); gl.linkProgram(program);
            if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
            backgroundBuffer = buffer(gl, background);
            resource = {program, backgroundBuffer, count: background.length / 7, refs: 0,
                bytes: background.byteLength, locations: {}};
            for (const name of ['u_anchors', 'u_texture_width', 'u_background', 'u_id_offset', 'u_viewport', 'u_size']) {
                resource.locations[name] = gl.getUniformLocation(program, name);
            }
            pool.set(key, resource);
        } catch (error) {
            if (program) gl.deleteProgram(program);
            if (backgroundBuffer) gl.deleteBuffer(backgroundBuffer);
            throw error;
        } finally {if (vs) gl.deleteShader(vs); if (fs) gl.deleteShader(fs);}
    }
    resource.refs++;
    return {resource, release() {
        if (!resource || --resource.refs > 0) return;
        gl.deleteProgram(resource.program); gl.deleteBuffer(resource.backgroundBuffer);
        pool.delete(key); resource = null;
    }};
}

export function glyphResourceStats(gl) {
    const values = [...(pools.get(gl)?.values() ?? [])];
    return {backgrounds: values.length, references: values.reduce((n, r) => n + r.refs, 0),
        sharedBytes: values.reduce((n, r) => n + r.bytes, 0)};
}

/** Stable identity ordering makes thinning independent of response order. */
export function layoutGlyphs(records, map, options) {
    const canvas = map.getCanvas();
    const width = canvas.clientWidth || canvas.width, height = canvas.clientHeight || canvas.height;
    const center = map.getCenter().lng;
    const projection = map.getProjection?.()?.type ?? 'mercator';
    const wrap = projection === 'mercator' && map.getRenderWorldCopies?.() !== false;
    const bounds = map.getBounds();
    const west = bounds.getWest(), east = bounds.getEast();
    const candidates = [];
    records.forEach((record, index) => {
        const {lon, lat} = record.coord ?? {};
        if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) >= 90) return;
        const nearest = Math.round((center - lon) / 360);
        // Include neighboring visible worlds at low zoom and at the dateline.
        const first = wrap ? Math.floor((west - lon) / 360) - 1 : nearest;
        const last = wrap ? Math.ceil((east - lon) / 360) + 1 : nearest;
        for (let world = first; world <= last; world++) {
            const lngLat = {lng: lon + world * 360, lat};
            // This is also MapLibre Marker/Popup's horizon check (5.1).
            if (map.transform?.isLocationOccluded?.(lngLat)) continue;
            const point = map.project(lngLat);
            const x = point.x - options.width_px / 2, y = point.y - options.height_px / 2;
            if (![x, y].every(Number.isFinite) || x + options.width_px < 0 || y + options.height_px < 0 || x > width || y > height) continue;
            candidates.push({index, record, world, x, y});
        }
    });
    candidates.sort((a, b) => String(a.record.id).localeCompare(String(b.record.id)) || a.world - b.world);
    const accepted = [], bins = new Map();
    const spacing = options.minimum_spacing_px;
    const cellWidth = Math.max(options.width_px + options.label_padding_px, spacing);
    const cellHeight = Math.max(options.height_px + options.label_padding_px, spacing);
    for (const candidate of candidates) {
        const bx = Math.floor(candidate.x / cellWidth), by = Math.floor(candidate.y / cellHeight);
        let blocked = false;
        if (spacing > 0) {
            for (let x = bx - 1; x <= bx + 1; x++) for (let y = by - 1; y <= by + 1; y++) {
                if (bins.get(`${x},${y}`)?.some(other => Math.abs(candidate.x - other.x) < cellWidth
                    && Math.abs(candidate.y - other.y) < cellHeight)) blocked = true;
            }
        }
        if (blocked) continue;
        accepted.push(candidate);
        const key = `${bx},${by}`;
        if (!bins.has(key)) bins.set(key, []);
        bins.get(key).push(candidate);
    }
    return accepted;
}

/** Batched upright charts. Subclasses supply immutable local triangles.
 * Requires WebGL2. No per-station textures, layers, or drawing callbacks.
 */
export class GlyphCollection extends PlotComponent {
    constructor(records, options, background, vertices, backgroundKey) {
        super();
        this.options = {width_px: 120, height_px: 160, minimum_spacing_px: 150, label_padding_px: 12, ...options};
        positive(this.options.width_px, 'width_px'); positive(this.options.height_px, 'height_px');
        for (const name of ['minimum_spacing_px', 'label_padding_px']) {
            if (!Number.isFinite(this.options[name]) || this.options[name] < 0) throw new Error(`${name} must be nonnegative`);
        }
        const ids = new Set();
        for (const record of records) {
            if (record.id === undefined || ids.has(String(record.id))) throw new Error('Glyph records require unique stable ids');
            ids.add(String(record.id));
        }
        this.records = records;
        this.background = new Float32Array(background);
        this.vertices = new Float32Array(vertices);
        this.backgroundKey = backgroundKey;
        this.invalidate = () => {this.dirty = true;};
        this.layout = []; this.gl = null;
        this.diagnostics = {records: records.length, visible: 0, drawCalls: 0, uploadBytes: 0, prepareMs: 0, layoutMs: 0};
    }

    async onAdd(map, gl) {
        this.dispose();
        if (!gl.createVertexArray || !gl.drawArraysInstanced) throw new Error('Map glyphs require WebGL2');
        const start = performance.now();
        this.map = map; this.gl = gl;
        try {
            this.shared = acquire(gl, this.backgroundKey, this.background);
            this.traceBuffer = buffer(gl, this.vertices);
            this.vao = gl.createVertexArray(); this.texture = gl.createTexture();
            if (!this.vao || !this.texture) throw new Error('Could not allocate glyph resources');
            this.dirty = true;
            map.on('move', this.invalidate); map.on('resize', this.invalidate);
            this.diagnostics.prepareMs = performance.now() - start;
            this.diagnostics.uploadBytes = this.vertices.byteLength;
            map.triggerRepaint();
        } catch (error) {this.dispose(); throw error;}
    }

    updateLayout() {
        const start = performance.now();
        this.layout = layoutGlyphs(this.records, this.map, this.options);
        // A record can appear in multiple wrapped worlds; remap its triangles
        // only for the uncommon multi-world view. The regular path stays static.
        const counts = new Map();
        for (const item of this.layout) counts.set(item.index, (counts.get(item.index) ?? 0) + 1);
        const copies = Math.max(1, ...counts.values());
        const anchors = new Float32Array(Math.max(1, this.records.length * copies) * 4);
        counts.clear();
        for (const item of this.layout) {
            const copy = counts.get(item.index) ?? 0;
            counts.set(item.index, copy + 1);
            anchors.set([item.x, item.y, 1, 0], (item.index + copy * this.records.length) * 4);
        }
        const gl = this.gl, maxWidth = gl.getParameter(gl.MAX_TEXTURE_SIZE);
        this.textureWidth = Math.min(maxWidth, anchors.length / 4);
        const height = Math.ceil(anchors.length / 4 / this.textureWidth);
        if (height > maxWidth) throw new Error('Too many glyph anchors for this GPU');
        const padded = new Float32Array(this.textureWidth * height * 4); padded.set(anchors);
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, this.textureWidth, height, 0, gl.RGBA, gl.FLOAT, padded);
        this.copies = copies;
        this.anchorBytes = padded.byteLength;
        this.diagnostics.uploadBytes += padded.byteLength;
        this.diagnostics.visible = this.layout.length;
        this.diagnostics.layoutMs = performance.now() - start;
        this.dirty = false;
    }

    render(gl, args) {
        if (!this.gl) return;
        const started = performance.now();
        const transition = args?.defaultProjectionData?.projectionTransition ?? 0;
        const projection = this.map.getProjection?.()?.type ?? 'mercator';
        if (this.transition !== transition || this.projection !== projection) this.dirty = true;
        this.transition = transition; this.projection = projection;
        const previousVao = gl.getParameter(gl.VERTEX_ARRAY_BINDING);
        const previousActiveTexture = gl.getParameter(gl.ACTIVE_TEXTURE);
        gl.activeTexture(gl.TEXTURE0);
        const previousTexture = gl.getParameter(gl.TEXTURE_BINDING_2D);
        try {
            if (this.dirty) this.updateLayout();
            this.diagnostics.drawCalls = 0;
            if (!this.layout.length) return;
            const resource = this.shared.resource, uniforms = resource.locations;
            const canvas = this.map.getCanvas();
            gl.bindVertexArray(this.vao); gl.useProgram(resource.program);
            gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.enable(gl.BLEND);
            gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
            gl.bindTexture(gl.TEXTURE_2D, this.texture);
            gl.uniform1i(uniforms.u_anchors, 0); gl.uniform1i(uniforms.u_texture_width, this.textureWidth);
            gl.uniform2f(uniforms.u_viewport, canvas.clientWidth || canvas.width, canvas.clientHeight || canvas.height);
            gl.uniform2f(uniforms.u_size, this.options.width_px, this.options.height_px);
            const bind = value => {
                gl.bindBuffer(gl.ARRAY_BUFFER, value);
                for (const [name, size, offset] of [['a_local', 2, 0], ['a_color', 4, 8], ['a_id', 1, 24]]) {
                    const location = gl.getAttribLocation(resource.program, name);
                    gl.enableVertexAttribArray(location); gl.vertexAttribPointer(location, size, gl.FLOAT, false, 28, offset);
                }
            };
            bind(resource.backgroundBuffer); gl.uniform1i(uniforms.u_background, 1);
            if (resource.count) {
                gl.drawArraysInstanced(gl.TRIANGLES, 0, resource.count, this.records.length * this.copies);
                this.diagnostics.drawCalls++;
            }
            bind(this.traceBuffer); gl.uniform1i(uniforms.u_background, 0);
            for (let copy = 0; copy < this.copies; copy++) {
                gl.uniform1i(uniforms.u_id_offset, copy * this.records.length);
                gl.drawArrays(gl.TRIANGLES, 0, this.vertices.length / 7);
                this.diagnostics.drawCalls++;
            }
        } finally {
            gl.bindVertexArray(previousVao);
            gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, previousTexture);
            gl.activeTexture(previousActiveTexture);
            this.diagnostics.renderMs = performance.now() - started;
        }
    }

    queryPoint(point) {
        if (!this.map) return [];
        if (this.dirty) return []; // Picking resumes after the next rendered layout.
        return this.layout.filter(item => point.x >= item.x && point.x <= item.x + this.options.width_px
            && point.y >= item.y && point.y <= item.y + this.options.height_px)
            .reverse().map(item => item.record);
    }

    getDiagnostics() {
        return {...this.diagnostics, gpuBytes: this.gl ? this.vertices.byteLength + (this.anchorBytes ?? 0) : 0,
            shared: this.gl ? glyphResourceStats(this.gl) : {backgrounds: 0, references: 0, sharedBytes: 0}};
    }

    dispose() {
        if (!this.gl) return;
        this.map.off('move', this.invalidate); this.map.off('resize', this.invalidate);
        this.gl.deleteBuffer(this.traceBuffer); this.gl.deleteTexture(this.texture); this.gl.deleteVertexArray(this.vao);
        this.shared?.release();
        this.shared = null; this.gl = null; this.map = null; this.layout = [];
        this.traceBuffer = null; this.texture = null; this.vao = null;
    }
}

/** Upstream PlotLayer has no onRemove hook. Use this subclass for static
 * glyphs so map.removeLayer releases resources automatically. MultiPlotLayer
 * already calls the component's dispose() on replacement and removal.
 */
export class GlyphPlotLayer extends PlotLayer {
    onRemove() {this.field.dispose(); this.map = null;}
}
