import * as apgl from 'autumnplot-gl';
import {BicubicContours} from '../external/autumnplot-gl-extensions/src/BicubicContours.js';
import {Float16Array} from '../src/services/decoding/float16.js';
import {createRendererVertexState} from '../external/autumnplot-gl-extensions/src/RendererState.js';
import {installPackedContours} from '../external/autumnplot-gl-extensions/src/PackedContours.js';
import {installRendererPerformance} from '../src/services/rendererPerformance.js';
const report=window.pressurePackingReport={done:false,errors:[],checks:[]};
(async()=>{
 apgl.initAutumnPlot({wasm_base_url:'/',contour_workers:2});
 await installRendererPerformance({apgl,record:()=>{}});installPackedContours(apgl.RawScalarField);
 const canvas=document.querySelector('canvas'),gl=canvas.getContext('webgl2'),state=createRendererVertexState(gl);
 const grid=new apgl.PlateCarreeGrid(64,64,-110,30,-90,45);
 const map={getZoom:()=>4,getMaxZoom:()=>7,getCanvas:()=>canvas,getBearing:()=>0,getPitch:()=>0,
  triggerRepaint(){},getStyle:()=>({glyphs:'/static/font/{fontstack}/{range}.pbf'})};
 const x=lon=>(lon+180)/360,y=lat=>(1-Math.log(Math.tan(Math.PI/4+lat*Math.PI/360))/Math.PI)/2;
 const sx=2/(x(-90)-x(-110)),sy=-2/(y(30)-y(45));
 const matrix=[sx,0,0,0,0,sy,0,0,0,0,1,0,-1-sx*x(-110),1-sy*y(45),0,1];
 for(const name of ['gradient','missing','plateau']){
  const values=new Float16Array(64*64);
  for(let j=0;j<64;j++)for(let i=0;i<64;i++)values[j*64+i]=name==='plateau'?1000:970+.75*i+.5*j+4*Math.sin(i/8)*Math.cos(j/7);
  if(name==='missing')for(let j=20;j<30;j++)for(let i=20;i<30;i++)values[j*64+i]=NaN;
  const field=new apgl.RawScalarField(grid,values),images=[];
  for(const packed of [false,true]){
   const component=new BicubicContours(field,{pack_texture:packed,color:'#ffffff'});
   await component.onAdd(map,gl);
   if(!component.usingGPU)throw Error('GPU fallback in packing parity test');
   if(packed&&!component.gpu.pressurePacking)throw Error('Packing not used');
   gl.viewport(0,0,canvas.width,canvas.height);gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);
   state.render(()=>component.gpu.render(gl,matrix));
   const pixels=new Uint8Array(canvas.width*canvas.height*4);
   gl.readPixels(0,0,canvas.width,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
   if(gl.getError())throw Error('GPU error in packing parity test');
   images.push(pixels);component.dispose(gl);
  }
  const changed=images[0].reduce((n,value,i)=>n+(value!==images[1][i]),0);
  const visible=images[0].filter((v,i)=>i%4===3&&v).length;
  report.checks.push({name,changedChannels:changed,visiblePixels:visible});
  if(changed)throw Error('Packed and original contours differ: '+name);
  if(name!=='plateau'&&!visible)throw Error('Blank parity image: '+name);
 }
 state.dispose();
})().catch(e=>report.errors.push(String(e)+'\n'+e.stack)).finally(()=>{report.done=true;});
