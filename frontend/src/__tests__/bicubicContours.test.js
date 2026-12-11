import {it,expect,vi} from 'vitest';
const state=vi.hoisted(()=>({events:[],shaderFails:false}));
vi.mock('autumnplot-gl',()=>({PlotComponent:class {},Color:{fromHex:()=>({toRGBATuple:()=>[1,1,1,1]})},Raster:class {
 constructor(field){this.field=field;this.cmap_gpu=[];}
 async onAdd(map,gl){state.events.push('upload');this.fill_texture=new Map([['field',{delete:vi.fn()}]]);this.gl_elems={map,gl,shader_manager:{vertex_shader_src:'vertex'}};}
}}));
vi.mock('autumnplot-gl/lib/AutumnTypes.js',()=>({getRendererData:()=>({shaderData:null})}));
vi.mock('autumnplot-gl/lib/ShaderManager.js',()=>({ShaderProgramManager:class {
 getShaderProgram(){if(state.shaderFails)throw Error('compile failed');return {};}
}}));
vi.mock('../../external/autumnplot-gl-extensions/src/RendererLifecycle.js',()=>({disposeCollection:vi.fn()}));
vi.mock('../../external/autumnplot-gl-extensions/src/BicubicContourLabels.js',()=>({BicubicContourLabels:class {
 async onAdd(){state.events.push('prepare');} dispose(){} render(){}
}}));
vi.mock('../../external/autumnplot-gl-extensions/src/StyledContour.js',()=>({StyledContour:class {
 async onAdd(){state.events.push('fallback-lines');} dispose(){} render(){}
},StyledContourLabels:class {async onAdd(){state.events.push('fallback-labels');} dispose(){} render(){}}}));
import {BicubicContours} from '../../external/autumnplot-gl-extensions/src/BicubicContours.js';
it('prepares shared scalar values before upload and disposes GPU resources',async()=>{
 state.events=[];state.shaderFails=false;
 const component=new BicubicContours({}),gl={texStorage2D(){}};
 await component.onAdd({triggerRepaint(){}},gl);
 expect(state.events).toEqual(['prepare','upload']);expect(component.usingGPU).toBe(true);
 const texture=component.gpu.fill_texture.values().next().value;
 component.dispose(gl);component.dispose(gl);
 expect(texture.delete).toHaveBeenCalledTimes(1);expect(component.usingGPU).toBe(false);
});
it('falls back when the GPU shader fails',async()=>{
 state.events=[];state.shaderFails=true;
 const warning=vi.spyOn(console,'warn').mockImplementation(()=>{});
 const component=new BicubicContours({});
 await component.onAdd({triggerRepaint(){}},{texStorage2D(){}});
 expect(component.usingGPU).toBe(false);expect(component.fallbackReady).toBe(true);
 expect(state.events).toEqual(['prepare','upload','fallback-lines','fallback-labels']);
 warning.mockRestore();state.shaderFails=false;
});
