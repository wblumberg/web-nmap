// Renderer/controller benchmark over DB-derived ECMWF frames served locally.
import * as apgl from 'autumnplot-gl';
import products from '../src/domain/dataProducts/modelContours.js';
import {buildProgressiveMultiLayers} from '../src/domain/layerBuilder.js';
import {shareAdjacentGeometryData} from '../src/domain/geometryFrames.js';
import {runRollingFramePipeline} from '../src/services/rollingFramePipeline.js';
import {installRendererPerformance} from '../src/services/rendererPerformance.js';
import {subscribeDiagnostics} from '../src/services/mapDiagnostics.js';

const report = window.modelContoursReport = {done:false, errors:[], events:[], steps:[], fetches:0};
const now = () => performance.now();
(async () => {
    console.info = () => {};
    apgl.initAutumnPlot({wasm_base_url:'/', contour_workers:1});
    await installRendererPerformance({apgl, storage:{getItem:() => null},
        record:(type,details) => report.events.push({type,...details})});
    subscribeDiagnostics(event => {if (event) report.events.push(event);});
    const fixture = await (await fetch('/frames.json')).json();
    Object.assign(report, {source:fixture.source,cycle:fixture.cycle,frames:fixture.frames.length,
        jsonBytes:fixture.frames.reduce((n,frame) => n+frame.bytes,0),
        coordinates:fixture.frames.reduce((n,frame) => n+frame.coordinates,0)});
    const realMap = new URLSearchParams(location.search).has('map');
    let canvas = document.querySelector('canvas'), gl, map;
    if (realMap) {
        canvas.remove();
        const container = document.body.appendChild(document.createElement('div'));
        container.style.cssText = 'width:1000px;height:650px';
        map = new maplibregl.Map({container,style:{version:8,glyphs:'/static/font/{fontstack}/{range}.pbf',
            sources:{},layers:[{id:'background',type:'background',paint:{'background-color':'#202020'}}]},
            center:[-97.5,38.5],zoom:4,maxZoom:7,attributionControl:false,
            canvasContextAttributes:{preserveDrawingBuffer:true}});
        await new Promise((resolve,reject) => {map.once('load',resolve);map.once('error',e => reject(e.error));});
        map.setProjection({type:'globe'});canvas=map.getCanvas();gl=canvas.getContext('webgl2');
    } else gl = canvas.getContext('webgl2',{preserveDrawingBuffer:true});
    if (!gl) throw Error('WebGL2 unavailable');
    map ??= {getZoom:() => 4,getMaxZoom:() => 7,getBearing:() => 0,getPitch:() => 0,
        getCanvas:() => canvas,triggerRepaint() {},getStyle:() => ({glyphs:'/static/font/{fontstack}/{range}.pbf'})};
    report.realMap = realMap;
    const x = lon => (lon+180)/360;
    const y = lat => (1-Math.log(Math.tan(Math.PI/4+lat*Math.PI/360))/Math.PI)/2;
    const sx = 2/(x(-60)-x(-130)), sy = -2/(y(20)-y(55));
    const matrix = [sx,0,0,0,0,sy,0,0,0,0,1,0,-1-sx*x(-130),1-sy*y(55),0,1].map(v => v*1024);
    let progressive, previous;
    const draw = () => {
        if (realMap) return new Promise(resolve => {
            map.once('render',() => {gl.finish();resolve();});map.triggerRepaint();
        }).then(() => {if (gl.getError()) throw Error('MapLibre WebGL rendering failed');});
        gl.viewport(0,0,canvas.width,canvas.height);gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);
        progressive.layers.forEach(layer => layer.render(gl,matrix));gl.finish();
        if (gl.getError()) throw Error('WebGL rendering failed');
    };
    const product = products.model_500hpa_spaghetti_test, keys = fixture.frames.map((_,i) => `F${i}`);
    const fetchFrame = async key => {
        report.fetches++;
        const frame=fixture.frames[keys.indexOf(key)], api=new URLSearchParams(location.search).get('api');
        const url=api ? new URL(`/api/v1/geometries/${fixture.source}/contours`,api) : `/${frame.file}`;
        if (api) {
            url.searchParams.set('cycle',fixture.cycle);url.searchParams.set('fhr',frame.fhr);
            url.searchParams.set('contour_product','height_500hpa');
        }
        let data = {height_500hpa:await (await fetch(url)).json()};
        // Match the app's preparation before diagnostic sharing if provided.
        if (product.prepare_data) data = await product.prepare_data(data);
        return data;
    };
    report.stage = 'load';const started = now();
    let lastBeat = now(), maxLag = 0;
    const timer = setInterval(() => {const t = now();maxLag = Math.max(maxLag,t-lastBeat-20);lastBeat=t;},20);
    try {
        const first = shareAdjacentGeometryData(null, await fetchFrame(keys[0]));previous=first;
        progressive = await buildProgressiveMultiLayers(product,keys[0],first,null,'spaghetti');
        progressive.layers.forEach(layer => realMap ? map.addLayer(layer) : layer.onAdd(map,gl));
        await Promise.all(progressive.layers.map(layer => layer.whenReady(keys[0])));await draw();
        report.firstFrameMs = now()-started;
        progressive.controller.configureFrameRing({keys,loadFrame:fetchFrame,
            gpuBytes:192*1024*1024,maxFrames:8,...product.frame_cache});
        progressive.controller.setPreloadEnabled(false);
        await runRollingFramePipeline(keys.slice(1),async key => ({key,data:await fetchFrame(key)}),async ({key,data}) => {
            const shared = shareAdjacentGeometryData(previous,data);previous=shared;
            await progressive.addFrame(key,shared);await draw();
        },product.frame_pipeline);
        report.loadMs = now()-started;report.loadFetches=report.fetches;
        report.afterLoad = progressive.controller.getFrameCacheDiagnostics();
        report.afterLoadGpuBytes = progressive.layers.reduce((n,layer) => n+layer.getFrameDiagnostics().gpuBytes,0);
        for (const [pass,order] of [['forward',keys],['reverse',[...keys].reverse()]]) {
            report.stage=pass;
            for (const key of order) {
                const t = now();
                progressive.controller.setKey(key);
                if (!await progressive.controller.prepareKey(key)) throw Error(`Frame missing: ${key}`);
                progressive.controller.setKey(key);await draw();
                report.steps.push({pass,key,ms:now()-t});
                await new Promise(resolve => setTimeout(resolve,0));
            }
        }
        report.maxMainThreadLagMs=maxLag;report.finalCache=progressive.controller.getFrameCacheDiagnostics();
        report.gpuBytes=progressive.layers.reduce((n,layer) => n+layer.getFrameDiagnostics().gpuBytes,0);
        if (realMap) {
            report.projections=[];
            for (const type of ['globe','mercator']) {
                map.setProjection({type});map.jumpTo({bearing:35,pitch:30});await draw();
                const pixels=new Uint8Array(canvas.width*canvas.height*4),colors=[0,0,0];
                gl.readPixels(0,0,canvas.width,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
                for (let i=0;i<pixels.length;i+=4) for (let c=0;c<3;c++) {
                    if (pixels[i+c]>50 && pixels[i+c]>2*pixels[i+(c+1)%3] && pixels[i+c]>2*pixels[i+(c+2)%3]) colors[c]++;
                }
                report.projections.push({type,colors});
                if (colors.some(n => !n)) throw Error(`Missing contour color in ${type}`);
            }
        }
        // Exercise eviction separately: previously loaded coordinates must be
        // restored locally while shared programs/atlases survive partial removal.
        const before=report.fetches;
        progressive.controller.configureFrameRing({keys,loadFrame:fetchFrame,gpuBytes:8*1024*1024,
            maxFrames:2,retainLocalFrames:true,maxLocalBytes:64*1024*1024});
        for (let i=0;i<500 && progressive.controller.getFrameCacheDiagnostics().residentFrames>2;i++) {
            await new Promise(resolve => setTimeout(resolve,5));
        }
        for (const key of [keys[21],keys.at(-1),keys[Math.min(10,keys.length-1)]]) {
            progressive.controller.setKey(key);await progressive.controller.prepareKey(key);
            progressive.controller.setKey(key);await draw();
        }
        report.evictionRestore={additionalFetches:report.fetches-before,cache:progressive.controller.getFrameCacheDiagnostics()};
        if (report.evictionRestore.additionalFetches) throw Error('Evicted frames were not restored from the local cache');
        if (new URLSearchParams(location.search).has('stress')) {
            const controller=progressive.controller;
            controller.configureFrameRing({keys,loadFrame:fetchFrame,gpuBytes:8*1024*1024,
                retainLocalFrames:true,maxLocalBytes:64*1024*1024});
            controller.setPreloadEnabled(true);
            let maximumActive=0,maximumQueued=0,last;
            const fetches=report.fetches;
            for (let i=0;i<150;i++) {
                last=keys[(i*17)%keys.length];
                controller.setPlaybackPolicy({dwellMs:10,direction:i%2 ? 1 : -1});
                controller.setKey(last);
                await new Promise(resolve => setTimeout(resolve,2));
                const state=controller.getFrameCacheDiagnostics();
                maximumActive=Math.max(maximumActive,state.activeRestores);
                maximumQueued=Math.max(maximumQueued,state.queuedRestores);
            }
            controller.setPreloadEnabled(false);
            if (!await controller.prepareKey(last)) throw Error('Final fast-seek frame did not restore');
            controller.setKey(last);await draw();
            const deadline=now()+30000;
            while (controller.getFrameCacheDiagnostics().pendingRestores && now()<deadline) {
                await new Promise(resolve => setTimeout(resolve,5));
            }
            const failures=report.events.filter(event => event.type==='gpu-frame-restore-error');
            report.stress={seeks:150,maximumActive,maximumQueued,additionalFetches:report.fetches-fetches,
                failures,cache:controller.getFrameCacheDiagnostics(),finalKey:last};
            if (maximumActive>2 || maximumQueued>7 || failures.length || report.stress.cache.pendingRestores
                || progressive.layers.some(layer => layer.activeKey!==last)) throw Error('Fast-seek scheduling failed');
        }
        progressive.controller.dispose();progressive.layers.forEach(layer => realMap ? map.removeLayer(layer.id) : layer.onRemove());
        report.afterRemoval=progressive.layers.map(layer => layer.getFrameDiagnostics());
    } finally {clearInterval(timer);}
})().catch(error => report.errors.push(`${error}\n${error.stack}`)).finally(() => {report.done=true;});
