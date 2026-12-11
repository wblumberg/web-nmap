import { Color, ContourFill as UpstreamContourFill } from 'autumnplot-gl';
import { getRendererData } from 'autumnplot-gl/lib/AutumnTypes.js';
import { ShaderProgramManager } from 'autumnplot-gl/lib/ShaderManager.js';

const PATTERN_TYPES = new Set(['hatch', 'crosshatch', 'dots', 'checkerboard']);

function finite(value, name, fallback) {
    const number = value === undefined ? fallback : Number(value);
    if (!Number.isFinite(number)) throw new Error(`Pattern ${name} must be finite`);
    return number;
}

function normalizePattern(pattern) {
    if (!pattern || typeof pattern !== 'object') throw new Error('A fill pattern must be an object');
    const type = pattern.type ?? 'hatch';
    if (!PATTERN_TYPES.has(type)) throw new Error(`Unsupported fill pattern: ${type}`);
    const range = pattern.range ?? [-Infinity, Infinity];
    if (!Array.isArray(range) || range.length !== 2 || typeof range[0] !== 'number'
        || typeof range[1] !== 'number' || !(range[0] < range[1])) {
        throw new Error('Pattern range must be [lower, upper] with lower < upper');
    }
    const spacing = finite(pattern.spacing, 'spacing', 9);
    const width = finite(pattern.width, 'width', 1.5);
    const opacity = finite(pattern.opacity, 'opacity', 1);
    if (spacing <= 0 || width <= 0) throw new Error('Pattern spacing and width must be positive');
    if (opacity < 0 || opacity > 1) throw new Error('Pattern opacity must be between 0 and 1');
    return {
        type, range: [...range], spacing, width, opacity,
        angle: finite(pattern.angle, 'angle', 45) % 360,
        color: Color.fromHex(pattern.color ?? '#000000').toRGBATuple(),
    };
}

const number = value => Number(value).toPrecision(10);

const patternFunctions = `
uniform highp float u_pattern_pixel_ratio;

// Distances, spacing and line widths are in CSS pixels, including on HiDPI maps.
highp float patternLine(highp float coordinate, highp float spacing, highp float width) {
    highp float distance = abs(mod(coordinate + spacing * 0.5, spacing) - spacing * 0.5);
    highp float aa = max(fwidth(coordinate) * 0.5, 0.001);
    return 1.0 - smoothstep(width * 0.5 - aa, width * 0.5 + aa, distance);
}

lowp vec4 patternOver(lowp vec4 base, lowp vec4 overlay, highp float coverage) {
    highp float alpha = overlay.a * coverage;
    highp float combined = alpha + base.a * (1.0 - alpha);
    if (combined <= 0.0) return vec4(0.0);
    return vec4((overlay.rgb * alpha + base.rgb * base.a * (1.0 - alpha)) / combined, combined);
}
`;

/** Extend upstream's complete scalar/mask/colormap shader without replacing sampling. */
export function applyPatternShader(source, patterns) {
    if (!patterns.length) return source;
    const anchor = 'color.a = color.a * u_opacity;';
    if (!source.includes(anchor) || !source.includes('void main()')) {
        throw new Error('Incompatible autumnplot-gl filled-contour shader; expected version 4.1.1');
    }
    const overlays = patterns.map((pattern, index) => {
        const p = `pattern${index}`;
        const [lower, upper] = pattern.range;
        const range = [
            Number.isFinite(lower) ? `fill_val >= ${number(lower)}` : null,
            Number.isFinite(upper) ? `fill_val < ${number(upper)}` : null,
        ].filter(Boolean).join(' && ') || 'true';
        const angle = pattern.angle * Math.PI / 180;
        const spacing = number(pattern.spacing);
        const width = number(pattern.width);
        let coverage;
        if (pattern.type === 'hatch' || pattern.type === 'crosshatch') {
            coverage = `patternLine(${p}.y, ${spacing}, ${width})`;
            if (pattern.type === 'crosshatch') coverage = `max(${coverage}, patternLine(${p}.x, ${spacing}, ${width}))`;
        } else if (pattern.type === 'dots') {
            coverage = `1.0 - smoothstep(${width} * 0.5 - ${p}AA, ${width} * 0.5 + ${p}AA, length(${p}Cell))`;
        } else {
            coverage = `1.0 - mod(floor(${p}.x / ${spacing}) + floor(${p}.y / ${spacing}), 2.0)`;
        }
        const rgba = pattern.color.map((value, i) => number(i === 3 ? value * pattern.opacity : value));
        // Evaluate derivatives outside the range branch: neighboring fragments may
        // fall in different intervals, making derivatives inside it undefined.
        return `
    highp vec2 ${p}Screen = gl_FragCoord.xy / u_pattern_pixel_ratio;
    highp vec2 ${p} = vec2(
        dot(${p}Screen, vec2(${number(Math.cos(angle))}, ${number(Math.sin(angle))})),
        dot(${p}Screen, vec2(${number(-Math.sin(angle))}, ${number(Math.cos(angle))})));
    highp vec2 ${p}Cell = mod(${p} + ${spacing} * 0.5, ${spacing}) - ${spacing} * 0.5;
    highp float ${p}AA = max(length(fwidth(${p})) * 0.5, 0.001);
    highp float ${p}Coverage = ${coverage};
    if (${range}) color = patternOver(color, vec4(${rgba.join(', ')}), ${p}Coverage);
`;
    }).join('\n');
    return source.replace('void main()', `${patternFunctions}\nvoid main()`)
        .replace(anchor, `${overlays}\n    ${anchor}`);
}

/** Upstream ContourFill plus procedural, range-limited screen-space patterns. */
export class ContourFill extends UpstreamContourFill {
    constructor(field, options = {}) {
        super(field, options);
        if (!Array.isArray(options.patterns ?? [])) throw new Error('Fill patterns must be an array');
        this.patterns = (options.patterns ?? []).map(normalizePattern);
    }

    async onAdd(map, gl) {
        await super.onAdd(map, gl);
        if (!this.patterns.length) return;
        const original = this.gl_elems.shader_manager;
        this.gl_elems.shader_manager = new ShaderProgramManager(
            original.vertex_shader_src,
            applyPatternShader(original.fragment_shader_src, this.patterns),
            original.shader_defines,
        );
    }

    render(gl, arg) {
        if (!this.patterns.length) return super.render(gl, arg);
        if (!this.gl_elems || !this.fill_texture) return;
        const {map, vertices, texcoords, shader_manager: manager} = this.gl_elems;
        const data = getRendererData(arg);
        const program = manager.getShaderProgram(gl, data.shaderData);
        const canvas = map.getCanvas();
        const pixelRatio = canvas.clientWidth > 0 ? canvas.width / canvas.clientWidth
            : (map.getPixelRatio?.() ?? globalThis.devicePixelRatio ?? 1);
        program.use({a_pos: vertices, a_tex_coord: texcoords}, {
            u_opacity: this.opts.opacity,
            u_pattern_pixel_ratio: pixelRatio,
            ...manager.getShaderUniforms(data),
        }, Object.fromEntries(this.fill_texture));
        this.cmap_gpu.forEach((cmap, index) => {
            program.setUniforms({u_offset: 0});
            if (this.opts.cmap_mask !== null && this.mask_texture !== null) {
                program.setUniforms({u_mask_val: index + 1});
                program.bindTextures({u_mask_sampler: this.mask_texture});
            }
            cmap.bindShaderVariables(program);
            gl.enable(gl.BLEND);
            gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
            program.draw();
            if (data.type !== 'maplibre' || !data.shaderData.define.includes('GLOBE')) {
                for (const offset of [-2, -1, 1]) {
                    program.setUniforms({u_offset: offset});
                    program.draw();
                }
            }
        });
    }

    dispose(gl = this.gl_elems?.gl) {
        if (!gl || !this.gl_elems) return;
        const textures = new Set([
            ...(this.fill_texture?.values() ?? []), this.mask_texture,
            ...this.cmap_gpu.flatMap(cmap => [cmap.gl_elems?.cmap_texture, cmap.gl_elems?.cmap_nonlin_texture]),
        ]);
        textures.forEach(texture => texture?.delete());
        for (const program of this.gl_elems.shader_manager.program_map.values()) {
            for (const shader of gl.getAttachedShaders(program.prog) ?? []) gl.deleteShader(shader);
            gl.deleteProgram(program.prog);
        }
        // Grid domain buffers are cached and may be shared by other components.
        this.fill_texture = null;
        this.mask_texture = null;
        this.cmap_gpu.forEach(cmap => {cmap.gl_elems = null;});
        this.gl_elems = null;
    }
}

export { ContourFill as PatternedContourFill };
