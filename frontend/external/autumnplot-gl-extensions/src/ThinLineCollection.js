import {WGLBuffer} from 'autumn-wgl';
import {Color} from 'autumnplot-gl';
import {getRendererData} from 'autumnplot-gl/lib/AutumnTypes.js';
import {ShaderProgramManager} from 'autumnplot-gl/lib/ShaderManager.js';
import {thinLineVertices} from './ThinLineGeometry.js';

const vertex=`#version 300 es
uniform int u_offset;
in vec2 a_pos;
void main() {gl_Position=projectTile(a_pos+vec2(float(u_offset),0.));}`;
const fragment=`#version 300 es
uniform lowp vec4 u_color;
out lowp vec4 fragColor;
void main() {fragColor=u_color;}`;

/** Opt-in one-pixel solid lines inside GeometryComponent. Thick and styled
 * lines continue using Autumnplot's existing PolylineCollection renderer.
 */
export class ThinLineCollection {
    constructor(gl,lines,opts) {
        this.vertices=new WGLBuffer(gl,thinLineVertices(lines),2,gl.LINES);
        this.color=Color.fromHex(opts.color);
        this.shader_manager=new ShaderProgramManager(vertex,fragment,[]);
    }
    render(gl,arg) {
        if (!this.vertices.n_verts) return;
        const data=getRendererData(arg),manager=this.shader_manager;
        const program=manager.getShaderProgram(gl,data.shaderData);
        program.use({a_pos:this.vertices},{u_color:this.color.toRGBATuple(),u_offset:0,
            ...manager.getShaderUniforms(data)},{});
        gl.lineWidth(1);gl.enable(gl.BLEND);
        gl.blendFuncSeparate(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
        program.draw();
        if (data.type!=='maplibre' || !data.shaderData.define.includes('GLOBE')) {
            for (const offset of [-2,-1,1]) {program.setUniforms({u_offset:offset});program.draw();}
        }
    }
}
