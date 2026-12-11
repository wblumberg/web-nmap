// Real localhost data, product construction, frame rings and WebGL uploads.
import * as apgl from 'autumnplot-gl';
import precipitation from '../src/domain/dataProducts/dynamicalPrecipitation.js';
import surface from '../src/domain/dataProducts/dynamicalSurface.js';
import {fetchForecastFieldsAuto} from '../src/services/api/dataClient.js';
import {makeApglGrid} from '../src/domain/gridFactory.js';
import {buildProgressiveMultiLayers} from '../src/domain/layerBuilder.js';
import {installRendererPerformance} from '../src/services/rendererPerformance.js';
import {installPackedContours} from '../external/autumnplot-gl-extensions/src/PackedContours.js';
import {subscribeDiagnostics} from '../src/services/mapDiagnostics.js';
const params=new URL(location.href).searchParams;
const report=window.rrfsPlaybackReport={done:false,errors:[],events:[],steps:[],phase:'startup',control:params.has('control'),
    drawPolicy:params.has('drawAll')?'all frames':'first and last frame of each pass'};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
    const config=await installRendererPerformance({apgl,record:()=>{}});
    if(report.control)config.gpuCacheFrames=8;
    apgl.initAutumnPlot({wasm_base_url:'/',contour_workers:2});
    installPackedContours(apgl.RawScalarField);
    subscribeDiagnostics(event=>{if(event)report.events.push(event);});
    const canvas=document.querySelector('canvas'),gl=canvas.getContext('webgl2');
    if(!gl)throw Error('WebGL2 unavailable');
    const debug=gl.getExtension('WEBGL_debug_renderer_info');
    report.renderer=debug?gl.getParameter(debug.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER);
    const map={getZoom:()=>4,getMaxZoom:()=>7,getBearing:()=>0,getPitch:()=>0,getCanvas:()=>canvas,
        getStyle:()=>({glyphs:'/static/font/{fontstack}/{range}.pbf'}),triggerRepaint(){}};
    const sources=await(await fetch('/api/v1/catalog/sources')).json();
    const entry=sources.sources.find(s=>s.source_id==='DYNAMICAL_RRFS');
    const inventory=await(await fetch('/api/v1/catalog/DYNAMICAL_RRFS/cycles')).json();
    const cycle=inventory.cycles.find(c=>c.fhrs.filter(f=>f%1).length>6);
    report.cycle=cycle.cycle;const fhrs=cycle.fhrs.slice(0,Number(params.get('frames')??24));report.fhrs=fhrs;
    const gi=await(await fetch(`/api/v1/catalog/DYNAMICAL_RRFS/grid_info?cycle=${cycle.cycle}&fhr=${fhrs[0]}`)).json();
    const gridInfo=gi.grid??gi,grid=makeApglGrid(gridInfo);report.grid=gridInfo;
    const segments=[];
    const fetchData=async(product,key)=>{
        const result=await fetchForecastFieldsAuto(entry.source_id,product.data_keys,cycle.cycle,Number(key),gridInfo,entry,
            {apglGrid:grid,cacheResult:false});return result.fields;
    };
    for(const [name,product] of [['reflectivity',precipitation.dynamical_suite_composite_reflectivity],['mslp',surface.dynamical_suite_pressure_msl]]) {
        for(const hours of [fhrs.slice(0,6),fhrs.slice(6)]) {
            report.phase=`loading ${name} ${hours[0]}`;
            const keys=hours.map(String),first=await fetchData(product,keys[0]);
            const p=await buildProgressiveMultiLayers(product,keys[0],first,grid,`${name}/${hours[0]}`);
            p.layers.forEach(layer=>layer.onAdd(map,gl));await p.ready();
            p.controller.configureFrameRing({keys,gpuBytes:config.gpuCacheBytes,maxFrames:config.gpuCacheFrames,
                retainLocalFrames:true,maxLocalBytes:96*1024*1024,uploadAhead:2,loadFrame:key=>fetchData(product,key)});
            p.controller.setPreloadEnabled(false);
            for(const key of keys.slice(1)){await p.addFrame(key,await fetchData(product,key));p.controller.hide();}
            segments.push(p);
        }
    }
    const controllers=segments.map(p=>p.controller),keys=fhrs.map(String);
    const snapshot=()=>segments.map(p=>{
        const context={};return {cache:p.controller.getFrameCacheDiagnostics(),
            layers:p.layers.map(l=>l.getFrameDiagnostics(context))};
    });
    report.loaded=controllers.map(c=>c.getFrameCacheDiagnostics());report.memoryBefore=snapshot();
    report.phase='playback';report.playbackStarted=performance.now();
    for(const ctrl of controllers){
        ctrl.setPreloadEnabled(true);
        // Defaults already match this forward 100-ms loop. Leaving the
        // explicit playback policy unset reproduces the previous LRU control.
        if(!report.control)ctrl.setPlaybackPolicy({dwellMs:100,direction:1});
    }
    for(let pass=0;pass<2;pass++)for(const key of keys){
        const started=performance.now();
        const ready=await Promise.all(controllers.map(ctrl=>ctrl.keys.includes(key)?ctrl.prepareKey(key):true));
        if(!ready.every(Boolean))throw Error(`Frame not ready: ${key}`);
        const prepared=performance.now();
        for(const ctrl of controllers){if(ctrl.keys.includes(key))ctrl.setKey(key);else ctrl.hide();}
        const switched=performance.now();
        // Sample actual drawing separately; full-size drawing throughput
        // otherwise obscures the frame-cache cost this probe compares.
        const draw=params.has('drawAll')||key===keys[0]||key===keys.at(-1);
        if(draw){
            gl.clear(gl.COLOR_BUFFER_BIT);
            for(const p of segments)for(const layer of p.layers)layer.render(gl,[2,0,0,0,0,-2,0,0,0,0,1,0,-1,1,0,1]);
        }
        if(gl.getError())throw Error(`WebGL error: ${key}`);
        report.steps.push({pass,key,prepareMs:prepared-started,switchMs:switched-prepared,draw,
            renderAndCheckMs:performance.now()-switched,totalMs:performance.now()-started});
        await sleep(Math.max(0,100-(performance.now()-started)));
    }
    report.playbackMs=performance.now()-report.playbackStarted;
    report.final=controllers.map(c=>c.getFrameCacheDiagnostics());report.memoryAfter=snapshot();
    controllers.forEach(c=>c.dispose());segments.flatMap(p=>p.layers).forEach(l=>l.onRemove());
})().catch(e=>report.errors.push(String(e)+'\n'+e.stack)).finally(()=>{report.done=true;});
