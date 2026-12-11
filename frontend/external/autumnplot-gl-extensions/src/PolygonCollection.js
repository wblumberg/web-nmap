import { WGLBuffer } from "autumn-wgl";
import { getRendererData } from 'autumnplot-gl/lib/AutumnTypes.js';
import { Color } from 'autumnplot-gl';
import { ShaderProgramManager } from 'autumnplot-gl/lib/ShaderManager.js';
const polygon_vertex_src = `#version 300 es
uniform int u_offset;
in vec2 a_pos;
void main() {
    gl_Position = projectTile(a_pos + vec2(float(u_offset), 0.0));
}`;
const polygon_fragment_src = `#version 300 es
uniform lowp vec4 u_color;
uniform lowp float u_opacity;
out lowp vec4 fragColor;
void main() {
    fragColor = vec4(u_color.rgb, u_color.a * u_opacity);
}`;
/**
 * A simple filled polygon collection rendered as triangles.
 *
 * This class intentionally focuses on fast fill rendering. Any polygon outlines
 * should be drawn separately using {@link PolylineCollection}.
 */
class PolygonCollection {
    constructor(gl, vertices, opts) {
        opts = opts === undefined ? {} : opts;
        const color_hex = opts.color === undefined ? '#000000' : opts.color;
        this.color = Color.fromHex(color_hex);
        this.opacity = opts.opacity === undefined ? 1 : opts.opacity;
        this.vertex_count = Math.floor(vertices.length / 2);
        this.vertices = new WGLBuffer(gl, vertices, 2, gl.TRIANGLES);
        this.shader_manager = new ShaderProgramManager(polygon_vertex_src, polygon_fragment_src, []);
    }
    /**
     * Render the polygon collection.
     * @internal
     */
    render(gl, arg) {
        if (this.vertex_count === 0)
            return;
        const render_data = getRendererData(arg);
        const program = this.shader_manager.getShaderProgram(gl, render_data.shaderData);
        program.use({ 'a_pos': this.vertices }, {
            'u_color': this.color.toRGBATuple(),
            'u_opacity': this.opacity,
            'u_offset': 0,
            ...this.shader_manager.getShaderUniforms(render_data)
        }, {});
        gl.enable(gl.BLEND);
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        program.draw();
        // Draw extra world copies when the globe projection is not active.
        if (render_data.type != 'maplibre' || !render_data.shaderData.define.includes('GLOBE')) {
            program.setUniforms({ 'u_offset': -2 });
            program.draw();
            program.setUniforms({ 'u_offset': -1 });
            program.draw();
            program.setUniforms({ 'u_offset': 1 });
            program.draw();
        }
    }
}
export { PolygonCollection };
