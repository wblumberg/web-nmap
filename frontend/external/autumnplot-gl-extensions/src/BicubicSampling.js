/** Uniform cubic B-spline reconstruction, also used by GPU contour labels. */
export function cubicWeights(t) {
    const u = 1-t;
    return [u*u*u/6, (3*t*t*t-6*t*t+4)/6, (-3*t*t*t+3*t*t+3*t+1)/6, t*t*t/6];
}
export function sampleBicubic(data, ni, nj, x, y) {
    const ix = Math.floor(x), iy = Math.floor(y);
    if (ix < 1 || iy < 1 || ix+2 >= ni || iy+2 >= nj) return NaN;
    const wx = cubicWeights(x-ix), wy = cubicWeights(y-iy);
    let result = 0;
    for (let j=0;j<4;j++) for (let i=0;i<4;i++) {
        const value = data[(iy+j-1)*ni+ix+i-1];
        if (!Number.isFinite(value)) return NaN;
        result += value*wx[i]*wy[j];
    }
    return result;
}
/** Find a nearby isovalue on the reconstructed surface, not the original line. */
export function projectBicubicLevel(data, ni, nj, x, y, level) {
    const originX=x, originY=y, eps=.01;
    for (let iteration=0;iteration<8;iteration++) {
        const value=sampleBicubic(data,ni,nj,x,y), error=value-level;
        if (!Number.isFinite(value)) return null;
        if (Math.abs(error)<.005) return {x,y,value};
        const gx=(sampleBicubic(data,ni,nj,x+eps,y)-sampleBicubic(data,ni,nj,x-eps,y))/(2*eps);
        const gy=(sampleBicubic(data,ni,nj,x,y+eps)-sampleBicubic(data,ni,nj,x,y-eps))/(2*eps);
        const norm=gx*gx+gy*gy;
        if (!Number.isFinite(norm) || norm<1e-10) return null;
        x-=error*gx/norm; y-=error*gy/norm;
        if (Math.hypot(x-originX,y-originY)>2) return null;
    }
    return null;
}

export const bicubicContourFragment = `#version 300 es
precision highp float;
precision highp int;
in highp vec2 v_tex_coord;
uniform highp sampler2D u_pressure;
uniform int u_pressure_packed;
uniform float u_pressure_offset;
uniform float u_pressure_scale;
uniform float u_interval;
uniform float u_line_width;
uniform float u_level_bias;
uniform vec4 u_color;
out vec4 fragColor;
vec4 weights(float t) {
    float u=1.0-t;
    return vec4(u*u*u,3.0*t*t*t-6.0*t*t+4.0,-3.0*t*t*t+3.0*t*t+3.0*t+1.0,t*t*t)/6.0;
}
void main() {
    ivec2 dimensions=textureSize(u_pressure,0);
    vec2 p=v_tex_coord*vec2(dimensions)-0.5;
    ivec2 cell=ivec2(floor(p));
    vec4 wx=weights(fract(p.x)), wy=weights(fract(p.y));
    float value=0.0;
    float localMin=1e30,localMax=-1e30;
    bool valid=all(greaterThanEqual(cell,ivec2(1))) && all(lessThan(cell+2,dimensions));
    // Exact nearest texel reads work for R16F and R32F without float-linear
    // extensions. No lowp texture-coordinate quantization or CPU readback.
    for(int j=0;j<4;j++) for(int i=0;i<4;i++) {
        float v=texelFetch(u_pressure,clamp(cell+ivec2(i-1,j-1),ivec2(0),dimensions-1),0).r;
        bool missing=false;
        if(u_pressure_packed!=0) {
            float code=floor(v*255.0+0.5);
            missing=code==255.0;
            v=u_pressure_offset+code*u_pressure_scale;
        }
        if(missing||isnan(v)||isinf(v)) valid=false;
        else {
            // Work in pressure anomalies to retain precision near flat hPa
            // plateaus. Absolute ~1000-hPa sums amplify derivative roundoff.
            value+=(v-1000.0)*wx[i]*wy[j];
            localMin=min(localMin,v);localMax=max(localMax,v);
        }
    }
    float gradient=length(vec2(dFdx(value),dFdy(value)));
    float level=u_interval*floor((value+1000.0)/u_interval+0.5)-1000.0+u_level_bias;
    float delta=abs(value-level);
    float distance=delta/max(gradient,1e-8);
    float coverage=1.0-smoothstep(max(0.0,u_line_width*0.5-0.5),u_line_width*0.5+0.5,distance);
    // The derivative distance is only a local approximation. At a quantized
    // plateau's far edge it can predict a nearby isobar that this cubic patch
    // never reaches, drawing a second line. Nonnegative B-spline weights bound
    // the surface by these 16 samples, so reject that impossible crossing.
    float target=level+1000.0;
    if(!valid || target<localMin || target>localMax || localMax-localMin<1e-5 || gradient<1e-4 || coverage<=0.0) discard;
    fragColor=vec4(u_color.rgb,u_color.a*coverage);
}`;
