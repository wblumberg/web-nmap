// Executed by check-bicubic-gpu.py against a real WebGL2 context.
const canvas=document.createElement('canvas');canvas.width=canvas.height=256;const gl=canvas.getContext('webgl2');if(!gl)throw Error('No WebGL2');
const compile=(type,source)=>{const s=gl.createShader(type);gl.shaderSource(s,source);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(s));return s;};
const vs=`#version 300 es
out highp vec2 v_tex_coord;
void main(){vec2 p=vec2(float(gl_VertexID & 1),float(gl_VertexID >> 1));v_tex_coord=p;gl_Position=vec4(p*2.0-1.0,0.0,1.0);}`;
const program=gl.createProgram();gl.attachShader(program,compile(gl.VERTEX_SHADER,vs));gl.attachShader(program,compile(gl.FRAGMENT_SHADER,fragment));gl.linkProgram(program);if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program));gl.useProgram(program);
gl.uniform1i(gl.getUniformLocation(program,'u_pressure'),0);gl.uniform1f(gl.getUniformLocation(program,'u_interval'),4);gl.uniform1f(gl.getUniformLocation(program,'u_line_width'),2);gl.uniform1f(gl.getUniformLocation(program,'u_level_bias'),.02);gl.uniform4f(gl.getUniformLocation(program,'u_color'),1,1,1,1);
const tex=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,tex);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);gl.viewport(0,0,256,256);
const render=values=>{gl.texImage2D(gl.TEXTURE_2D,0,gl.R32F,512,32,0,gl.RED,gl.FLOAT,values);gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);gl.drawArrays(gl.TRIANGLE_STRIP,0,4);const pixels=new Uint8Array(256*256*4);gl.readPixels(0,0,256,256,gl.RGBA,gl.UNSIGNED_BYTE,pixels);return pixels;};
const pressure=Float32Array.from({length:16384},(_,i)=>i%512<239?1007.5:i%512<280?1008:1008.5);
const image=render(pressure);let falsePixels=0,truePixels=0;
for(let y=8;y<248;y++)for(let x=0;x<256;x++)if(image[(y*256+x)*4+3]){if(x<128)falsePixels++;else truePixels++;}
const error=gl.getError();
for(const shader of gl.getAttachedShaders(program))gl.deleteShader(shader);
gl.deleteProgram(program);gl.deleteTexture(tex);
return {falsePixels,truePixels,error};
