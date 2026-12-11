import {Raster,PlotComponent,Color} from 'autumnplot-gl';
import {getRendererData} from 'autumnplot-gl/lib/AutumnTypes.js';
import {ShaderProgramManager} from 'autumnplot-gl/lib/ShaderManager.js';
import {disposeCollection} from './RendererLifecycle.js';
import {StyledContour,StyledContourLabels} from './StyledContour.js';
import {BicubicContourLabels} from './BicubicContourLabels.js';
import {bicubicContourFragment} from './BicubicSampling.js';
import {packPressureTexture} from './PressureTexturePacking.js';
import {WGLTexture} from 'autumn-wgl';

class BicubicContourRaster extends Raster {
    constructor(field,options) {super(field);this.options=options;}
    async onAdd(map,gl) {
        if(typeof gl.texStorage2D!=='function') throw Error('GPU bicubic contours require WebGL2');
        await super.onAdd(map,gl);
        // R8 stores the exact half-hPa samples with a per-frame offset. Keep
        // the original texture when a field cannot be encoded losslessly.
        const packed=this.options.pack_texture===false ? null : this.field.data && packPressureTexture(this.field.data);
        this.pressurePacking=packed ? {offset:packed.offset,scale:packed.scale} : null;
        if(packed) {
            const texture=new WGLTexture(gl,{format:gl.R8,type:gl.UNSIGNED_BYTE,
                width:this.field.grid.ni,height:this.field.grid.nj,image:packed.data,
                row_alignment:1,min_filter:gl.NEAREST,mag_filter:gl.NEAREST});
            for(const previous of this.fill_texture.values())previous.delete();
            this.fill_texture=new Map([['pressure',texture]]);
        }
        const old=this.gl_elems.shader_manager;
        this.gl_elems.shader_manager=new ShaderProgramManager(old.vertex_shader_src,bicubicContourFragment,[]);
        // Compile once during readiness, so unsupported shaders take the fallback.
        this.gl_elems.shader_manager.getShaderProgram(gl,null);
    }
    render(gl,arg) {
        if(!this.gl_elems || !this.fill_texture) return;
        const {map,vertices,texcoords,shader_manager:manager}=this.gl_elems;
        const data=getRendererData(arg), program=manager.getShaderProgram(gl,data.shaderData);
        const canvas=map.getCanvas(), ratio=canvas.clientWidth>0?canvas.width/canvas.clientWidth:1;
        program.use({a_pos:vertices,a_tex_coord:texcoords},{
            ...manager.getShaderUniforms(data),u_interval:this.options.interval,
            u_line_width:this.options.line_width*ratio,
            u_level_bias:this.options.level_bias,
            u_color:Color.fromHex(this.options.color).toRGBATuple(),
            u_pressure_packed:this.pressurePacking ? 1 : 0,
            u_pressure_offset:this.pressurePacking?.offset ?? 0,
            u_pressure_scale:this.pressurePacking?.scale ?? 1,
        },{u_pressure:this.fill_texture.values().next().value});
        gl.enable(gl.BLEND);
        gl.blendFuncSeparate(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
        const offsets=data.type==='maplibre' && data.shaderData.define.includes('GLOBE') ? [0] : [0,-2,-1,1];
        for(const offset of offsets) {program.setUniforms({u_offset:offset});program.draw();}
    }
    dispose(gl=this.gl_elems?.gl) {
        for(const texture of this.fill_texture?.values() ?? []) texture.delete();
        for(const cmap of this.cmap_gpu ?? []) {
            cmap.gl_elems?.cmap_texture?.delete();cmap.gl_elems?.cmap_nonlin_texture?.delete();cmap.gl_elems=null;
        }
        disposeCollection(gl,{shader_manager:this.gl_elems?.shader_manager});
        this.fill_texture=null;this.gl_elems=null;
    }
}

/** Experimental GPU contour isolines plus labels. No scalar-field mutations.
 * A self-contained fallback preserves the original worker contour path.
 */
export class BicubicContours extends PlotComponent {
    constructor(field,options={}) {
        super();
        this.field=field;this.opts={interval:4,color:'#908e80',line_width:2,level_bias:0.02,...options};
        if(!(this.opts.interval>0) || !Number.isFinite(this.opts.interval) || !(this.opts.line_width>0)
            || !Number.isFinite(this.opts.line_width) || !Number.isFinite(this.opts.level_bias)
            || Math.abs(this.opts.level_bias)>=this.opts.interval/4) throw Error('Invalid bicubic contour options');
        this.gpu=new BicubicContourRaster(field,this.opts);
        this.labels=new BicubicContourLabels(field,this.opts);
        const contour=new StyledContour(field,{...this.opts,path_smoothing:2});
        this.fallback=[contour,new StyledContourLabels(contour,{text_color:this.opts.color,halo:this.opts.halo ?? true,
            halo_color:'#000000',font_size:this.opts.label_size ?? 14,font_url_template:'/static/font/{fontstack}/{range}.pbf'})];
        this.usingGPU=false;this.owner=null;this.fallbackReady=false;this.fallbackPromise=null;
    }
    async onAdd(map,gl) {
        this.owner={map,gl};
        try {
            // Label preparation resolves any deferred field smoothing before
            // uploading its texture, so GPU lines and CPU anchors agree.
            await this.labels.onAdd(map,gl);
            if(!this.owner) return;
            await this.gpu.onAdd(map,gl);
            if(!this.owner) {this.gpu.dispose(gl);return;}
            this.usingGPU=true;
        } catch(error) {await this._fallback(error);}
    }
    _fallback(error) {
        if(this.fallbackPromise || !this.owner) return this.fallbackPromise;
        this.usingGPU=false;
        const owner=this.owner;
        this.gpu.dispose(owner.gl);this.labels.dispose(owner.gl);
        console.warn('[GPU bicubic contours] Using worker contours:',error);
        this.fallbackPromise=Promise.all(this.fallback.map(component=>component.onAdd(owner.map,owner.gl)))
            .then(()=>{if(this.owner===owner){this.fallbackReady=true;owner.map.triggerRepaint();}
                else this.fallback.forEach(component=>component.dispose(owner.gl));});
        return this.fallbackPromise;
    }
    render(gl,arg) {
        if(this.usingGPU) {
            try {this.gpu.render(gl,arg);this.labels.render(gl,arg);}
            catch(error) {this._fallback(error)?.catch(reason=>console.error('Contour fallback failed',reason));}
        } else if(this.fallbackReady) this.fallback.forEach(component=>component.render(gl,arg));
    }
    dispose(gl=this.owner?.gl) {
        this.owner=null;this.usingGPU=false;this.fallbackReady=false;
        this.gpu.dispose(gl);this.labels.dispose(gl);this.fallback.forEach(component=>component.dispose(gl));
    }
}
