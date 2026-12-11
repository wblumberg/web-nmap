// Full production fetch/decode/product/layer pipeline, with actual MapLibre GL.
// Basemap tiles are excluded. Served by rrfs-full-loop.webpack.cjs.
import * as apgl from 'autumnplot-gl';
import {PolylineCollection} from 'autumnplot-gl/lib/PolylineCollection.js';
import {TextCollection} from 'autumnplot-gl/lib/TextCollection.js';
import products from '../src/domain/dataProducts/dynamicalUpperAir.js';
import {streamForecastFramesAuto} from '../src/services/api/dataClient.js';
import {makeApglGrid} from '../src/domain/gridFactory.js';
import {buildProgressiveMultiLayers} from '../src/domain/layerBuilder.js';
import {subscribeDiagnostics} from '../src/services/mapDiagnostics.js';
import {installPackedContours} from '../external/autumnplot-gl-extensions/src/PackedContours.js';
import {initializeSmoothing} from '../src/services/smoothingWasm.js';

const params=new URLSearchParams(location.search), mode=params.get('mode') ?? 'packed';
const report={mode,cycle:'2026111618',product:'dynamical_suite_upper_air_500hpa_grid',frames:85,
    events:[],collections:[],frameTimings:[],errors:[],visibility:[],runtime:navigator.userAgent};
window.rrfsBenchmarkReport=report;
const now=()=>performance.now();
window.addEventListener('error',event=>report.errors.push(event.message));
window.addEventListener('unhandledrejection',event=>report.errors.push(String(event.reason)));
document.addEventListener('visibilitychange',()=>report.visibility.push({time:now(),state:document.visibilityState}));
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
(async()=>{
    const stage=async name=>fetch('/results',{method:'POST',body:JSON.stringify({mode,stage:name})});
    await stage('entry running');
    performance.setResourceTimingBufferSize(3000);
    for(const [type,Class] of [['line',PolylineCollection],['text',TextCollection]]) {
        const original=Class.make;
        Class.make=async function(...args) {
            const started=now();
            try {const value=await original.apply(this,args);report.collections.push({type,started,finished:now()});return value;}
            catch(error){report.errors.push(`${type}: ${error}`);throw error;}
        };
    }
    const info=console.info;
    console.info=(...args)=>{if(args[0]==='[NMAP layer timing] Progressive frame prepared')report.frameTimings.push(args[1]);};
    subscribeDiagnostics(event=>{if(event)report.events.push({...event,at:now()});});
    apgl.initAutumnPlot({wasm_base_url:'/',contour_workers:mode==='packed'?1:8});
    if(mode==='packed')installPackedContours(apgl.RawScalarField,{onTiming:t=>report.events.push({type:'contour-prepared',at:now(),...t}),onFallback:(m,e)=>report.errors.push(`${m}: ${e}`)});
    await initializeSmoothing();await stage('smoothing ready');
    const map=new maplibregl.Map({container:'map',style:{version:8,sources:{},layers:[{id:'background',type:'background',paint:{'background-color':'#202020'}}]},center:[-97.5,38.5],zoom:4,maxZoom:7,attributionControl:false,fadeDuration:0});
    window.rrfsBenchmarkMap=map;
    if(!map.painter)throw Error('MapLibre did not obtain a WebGL context');
    await stage('map constructed');
    await new Promise((resolve,reject)=>{if(map.loaded())return resolve();const timeout=setTimeout(()=>reject(Error('Map load timed out')),15000);map.once('load',()=>{clearTimeout(timeout);resolve();});map.once('error',event=>reject(event.error));});
    const gl=map.getCanvas().getContext('webgl2');
    const debug=gl?.getExtension('WEBGL_debug_renderer_info');
    report.renderer=debug?gl.getParameter(debug.UNMASKED_RENDERER_WEBGL):gl?.getParameter(gl.RENDERER);
    const sources=await(await fetch('/api/v1/catalog/sources')).json();
    const entry=sources.sources.find(s=>s.source_id==='DYNAMICAL_RRFS');report.source=entry;
    const gi=await(await fetch(`/api/v1/catalog/DYNAMICAL_RRFS/grid_info?cycle=${report.cycle}&fhr=0`)).json();
    const grid=makeApglGrid(gi.grid),product=products[report.product];report.grid=gi.grid;report.variables=product.data_keys;
    // Use the app's locally served glyphs for a repeatable renderer-only test.
    const layers=product.make_layers;
    const suite={...product,make_layers(data,g){const result=layers.call(product,data,g);for(const layer of result.layers)if(layer.field instanceof apgl.ContourLabels)layer.field.opts.font_url_template='/static/font/{fontstack}/{range}.pbf';return result;}};
    let progressive,firstFrame;
    const lag=[];let last=now();const timer=setInterval(()=>{const t=now();lag.push(Math.max(0,t-last-50));last=t;},50);
    report.started=now();
    await streamForecastFramesAuto('DYNAMICAL_RRFS',suite.data_keys,report.cycle,Array.from({length:85},(_,i)=>i),gi.grid,
        async ({fields,key})=>{
            if(Object.keys(fields).length!==5)throw Error(`Incomplete frame ${key}`);
            if(!progressive){progressive=await buildProgressiveMultiLayers(suite,key,fields,grid,'rrfs');for(const layer of progressive.layers)map.addLayer(layer);firstFrame=now();}
            else await progressive.addFrame(key,fields);
        },entry,{apglGrid:grid});
    report.streamReturned=now();
    const deadline=now()+120000;
    while((report.collections.filter(c=>c.type==='line').length<170 || report.collections.filter(c=>c.type==='text').length<170)&&now()<deadline)await sleep(25);
    report.ready=now();clearInterval(timer);
    if(report.collections.length<340)report.errors.push('Incomplete collection readiness');
    report.firstFrameMs=firstFrame-report.started;report.streamMs=report.streamReturned-report.started;
    report.lastCollectionMs=Math.max(...report.collections.map(c=>c.finished))-report.started;
    report.elapsedMs=report.ready-report.started;report.residentFrames=progressive.controller.keys.length;report.lagMs=lag;
    report.resources=performance.getEntriesByType('resource').filter(r=>r.startTime>=report.started).map(r=>({name:r.name,startTime:r.startTime,duration:r.duration,transferSize:r.transferSize,encodedBodySize:r.encodedBodySize}));
    // Confirm a first/middle/last frame renders after readiness, without GL errors.
    report.frameChecks=[];
    for(const index of [0,42,84]){progressive.controller.setKey(progressive.controller.keys[index]);map.triggerRepaint();await new Promise(resolve=>map.once('render',resolve));gl.finish();report.frameChecks.push({index,glError:gl.getError()});}
    console.info=info;
    await fetch('/results',{method:'POST',body:JSON.stringify(report)});document.title='RRFS benchmark complete';
})().catch(async error=>{report.errors.push(String(error)+'\n'+error.stack);await fetch('/error',{method:'POST',body:JSON.stringify(report)});document.body.textContent=String(error)+'\n'+error.stack;});
