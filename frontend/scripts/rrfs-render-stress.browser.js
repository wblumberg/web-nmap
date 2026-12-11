// Real MapLibre paints while the production timeline advances at 10 ms.
import * as apgl from 'autumnplot-gl';
import precipitation from '../src/domain/dataProducts/dynamicalPrecipitation.js';
import surface from '../src/domain/dataProducts/dynamicalSurface.js';
import pressureCenters from '../src/domain/dataProducts/pressureCenters.js';
import {fetchForecastFieldsAuto} from '../src/services/api/dataClient.js';
import {makeApglGrid} from '../src/domain/gridFactory.js';
import {buildProgressiveMultiLayers} from '../src/domain/layerBuilder.js';
import {installRendererPerformance} from '../src/services/rendererPerformance.js';
import {installPackedContours} from '../external/autumnplot-gl-extensions/src/PackedContours.js';
import {createTimelinePlayback} from '../src/services/timelinePlayback.js';
import {subscribeDiagnostics} from '../src/services/mapDiagnostics.js';
const params=new URL(location.href).searchParams;
const report=window.rrfsRenderReport={done:false,errors:[],phases:[],phase:'startup',layers:[],events:[],allResident:params.has('resident')};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 apgl.initAutumnPlot({wasm_base_url:'/',contour_workers:2});
 await installRendererPerformance({apgl,record:()=>{}});installPackedContours(apgl.RawScalarField);
 subscribeDiagnostics(e=>{if(e)report.events.push(e);});
 document.querySelector('canvas').remove();
 const container=document.body.appendChild(document.createElement('div'));container.style.cssText='width:1000px;height:650px';
 const map=new maplibregl.Map({container,style:{version:8,glyphs:'/static/font/{fontstack}/{range}.pbf',sources:{},
  layers:[{id:'background',type:'background',paint:{'background-color':'#202020'}}]},center:[-97.5,38.5],zoom:4,maxZoom:7,attributionControl:false,fadeDuration:0});
 await new Promise((resolve,reject)=>{map.once('load',resolve);map.once('error',e=>reject(e.error));});
 const gl=map.getCanvas().getContext('webgl2');
 const source=(await(await fetch('/api/v1/catalog/sources')).json()).sources.find(s=>s.source_id==='DYNAMICAL_RRFS');
 const inventory=await(await fetch('/api/v1/catalog/DYNAMICAL_RRFS/cycles')).json();
 const cycle=params.has('cycle') ? inventory.cycles.find(c=>c.cycle===params.get('cycle'))
  : inventory.cycles.find(c=>c.fhrs.filter(f=>f%1).length>=18);
 if(!cycle)throw Error('Requested cycle unavailable');
 const fhrs=cycle.fhrs.slice(0,Number(params.get('frames')??72)),keys=fhrs.map(String);
 Object.assign(report,{cycle:cycle.cycle,fhrs,dwellMs:10,userAgent:navigator.userAgent});
 const gi=await(await fetch(`/api/v1/catalog/DYNAMICAL_RRFS/grid_info?cycle=${cycle.cycle}&fhr=${fhrs[0]}`)).json();
 const gridInfo=gi.grid??gi,grid=makeApglGrid(gridInfo),groups=[];
 let currentPhase=null;
 let pressureProduct=params.has('centers') ? pressureCenters.pressure_centers_grey_forecast : surface.dynamical_suite_pressure_msl;
 if(params.has('unpacked')){
  const original=pressureProduct;
  pressureProduct={...original,make_layers(data,grid){const result=original.make_layers(data,grid);result.layers[0].field.gpu.options.pack_texture=false;return result;}};
 }
 Object.assign(report,{pressureProduct:params.has('centers')?'pressure_centers_grey_forecast':'dynamical_suite_pressure_msl',packedPressure:!params.has('unpacked')});
 for(const [name,product] of [['refl',precipitation.dynamical_suite_composite_reflectivity],['mslp',pressureProduct]]){
  const fetchData=async key=>(await fetchForecastFieldsAuto(source.source_id,product.data_keys,cycle.cycle,Number(key),gridInfo,source,{apglGrid:grid,cacheResult:false})).fields;
  let p;
  for(const key of keys){
   report.phase=`loading ${name} ${key}`;
   const data=await fetchData(key);
   if(!p){
    p=await buildProgressiveMultiLayers(product,key,data,grid,name);
    for(const layer of p.layers){
     const render=layer.render.bind(layer);
     layer.render=function(...args){if(this.stressVisible===false)return;const t=performance.now();render(...args);
      if(currentPhase)(currentPhase.layerTimes[this.id]??=[]).push(performance.now()-t);};
     map.addLayer(layer);
    }
    await p.ready();
    if(!report.allResident){
     p.controller.configureFrameRing({keys,gpuBytes:192*1024*1024,retainLocalFrames:true,maxLocalBytes:96*1024*1024,uploadAhead:2,loadFrame:fetchData});
     p.controller.setPreloadEnabled(false);
    }
   }else await p.addFrame(key,data);
  }
  groups.push(p);
 }
 // ?resident separates drawing from the app's bounded restoration path.
 for(const p of groups){const context={};report.layers.push(...p.layers.map(l=>l.getFrameDiagnostics(context)));}
 const mslp=groups[1];let index=0,paintedKey=null,mslpVisible=false;
 if(params.has('centers'))report.packedPressureFrames=[...mslp.layers[0].fields.values()]
  .filter(entry=>entry.field.field.gpu.pressurePacking).length;
 map.on('render',()=>{if(currentPhase){currentPhase.paints++;if(paintedKey!==keys[index]){currentPhase.distinctPaints++;paintedKey=keys[index];}}});
 const player=createTimelinePlayback({getKeys:()=>keys,getIndex:()=>index,dwellMs:()=>10,endPauseMs:()=>10,
  prepare:async i=>{const t=performance.now();const ready=await Promise.all(groups.filter((p,n)=>!n||mslpVisible).map(p=>p.controller.prepareKey(keys[i])));
   if(currentPhase)currentPhase.prepareTimes.push(performance.now()-t);return ready.every(Boolean);},
  show:i=>{index=i;for(const [n,p] of groups.entries())if(!n||mslpVisible)p.controller.setKey(keys[i]);if(currentPhase)currentPhase.shows++;},
  onError:e=>report.errors.push(String(e))});
 for(const [name,lines,labels] of [['reflectivity',false,false],['both',true,true],['lines-only',true,false],['labels-only',false,true],['hidden-again',false,false]]){
  report.phase=name;mslp.layers[0].stressVisible=lines;mslp.layers[1].stressVisible=labels;
  mslpVisible=lines||labels;
  for(const [n,p] of groups.entries()){
   p.controller.cancelPreparation();p.controller.setPlaybackPolicy({dwellMs:10,direction:1});
   p.controller.setPreloadEnabled(!n||mslpVisible);if(n&&!mslpVisible)p.controller.hide();
  }
  player.toggle('loop-fwd');await sleep(2000);
  currentPhase={name,paints:0,distinctPaints:0,shows:0,layerTimes:{},prepareTimes:[],started:performance.now()};
  await sleep(4000);player.stop();currentPhase.elapsedMs=performance.now()-currentPhase.started;
  report.phases.push(currentPhase);currentPhase=null;
  if(params.has('centers') && [...mslp.layers[0].fields.values()].some(entry=>!entry.field.field.usingGPU))
   throw Error('Pressure contours switched to fallback during '+name);
  if(gl.getError())throw Error('WebGL error after '+name);
 }
 groups.forEach(p=>{p.controller.dispose();p.layers.forEach(l=>map.removeLayer(l.id));});map.remove();
})().catch(e=>report.errors.push(String(e)+'\n'+e.stack)).finally(()=>{report.done=true;});
