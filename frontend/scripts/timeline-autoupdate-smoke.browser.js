// Deterministic arrivals with real product renderers and GPU cache eviction.
import * as apgl from 'autumnplot-gl';
import mrms from '../src/domain/dataProducts/mrms.js';
import imagery from '../src/domain/dataProducts/raster.js';
import alerts from '../src/domain/dataProducts/alerts.js';
import {buildProgressiveMultiLayers} from '../src/domain/layerBuilder.js';
import {RetainedSource} from '../src/domain/sourceRetention.js';
import {createTimelinePlayback} from '../src/services/timelinePlayback.js';
import {dateToFrameKey} from '../src/domain/frameKeys.js';
const report=window.modelContoursReport={done:false,errors:[],checks:[],control:new URL(location.href).searchParams.has('control')};
async function until(test) {
    const deadline=performance.now()+10000;
    while (!test()) {if(performance.now()>deadline) throw Error('Playback stalled at '+JSON.stringify(report.frame));await new Promise(r => setTimeout(r,10));}
}
(async () => {
    window.apgl=apgl;
    const canvas=document.querySelector('canvas'),gl=canvas.getContext('webgl2');
    if (!gl) throw Error('WebGL2 unavailable');
    const map={getZoom:() => 4,getMaxZoom:() => 7,getBearing:() => 0,getPitch:() => 0,getCanvas:() => canvas,getStyle:() => ({glyphs:'/static/font/{fontstack}/{range}.pbf'}),triggerRepaint() {}};
    const grid=new apgl.PlateCarreeGrid(20,20,-110,30,-90,45);
    const warningData=Object.fromEntries(['tornado','severe_thunderstorm'].map((phen,i) => [phen,{
        type:'FeatureCollection',features:[{type:'Feature',properties:{phen:i ? 'SV' : 'TO',significance:'W'},
            geometry:{type:'Polygon',coordinates:[[[-100+i,35],[-99+i,35],[-99+i,36],[-100+i,35]]]}}],
    }]));
    for (const [source,product] of [['MRMS_CONUS_RotationTrack60min',mrms.mrms_RotationTrack60min],
        ['GOES-E_CONUS_C08',imagery.goese_conus_wv]]) for (const skip of [1,2]) {
        const time=n => new Date(Date.UTC(2026,11,4,17)+n*skip*120000);
        const displayKey=n => dateToFrameKey(time(n));
        const apiKey=n => displayKey(n)+(source.startsWith('MRMS') ? '00_mrms2' : '');
        const data=() => ({[product.data_keys[0]]:new apgl.RawScalarField(grid,
            new Float32Array(400).fill(source.startsWith('MRMS') ? 15 : 240))});
        const raster=await buildProgressiveMultiLayers(product,displayKey(0),data(),grid,source);
        raster.layers.forEach(layer => layer.onAdd(map,gl));await raster.ready();
        const frameApiKeys=new Map(Array.from({length:10},(_,n) => [displayKey(n),apiKey(n)]));
        const state={...raster,frameApiKeys,frameValidTimes:new Map()};
        const keys=Array.from({length:10},(_,n) => displayKey(n));let reloads=0;
        raster.controller.configureFrameRing({keys,gpuBytes:128*1024*1024,maxFrames:4,uploadAhead:1,
            loadFrame:async key => {reloads++;return frameApiKeys.has(key) ? data() : null;}});
        raster.controller.setPreloadEnabled(false);
        for (const key of keys.slice(1)) await raster.addFrame(key,data());
        const group=new RetainedSource({id:source},source);
        group.append({states:[state],controllers:[raster.controller],layers:raster.layers,colorbars:[]});
        if (report.control) {
            // Reproduce the disconnected aggregate maps from before the fix.
            group.liveState.frameApiKeys=new Map(group.liveState.frameApiKeys);
            group.liveState.frameValidTimes=new Map(group.liveState.frameValidTimes);
        }
        const groups=[group];
        if(source.startsWith('MRMS')) {
            const warnings=await buildProgressiveMultiLayers(alerts.warnings_convective,keys[0],warningData,null,'warnings');
            warnings.layers.forEach(layer => layer.onAdd(map,gl));await warnings.ready();
            for(const key of keys.slice(1)) await warnings.addFrame(key,warningData);
            const overlay=new RetainedSource({id:'WARNINGS'},source);
            overlay.append({states:[warnings],controllers:[warnings.controller],layers:warnings.layers,colorbars:[]});groups.push(overlay);
        }
        const controllers=groups.flatMap(g => g.controllers);let index=8;const shown=[];
        const show=i => {
            index=i;shown.push(keys[i]);report.frame={source,skip,index:i+1,key:keys[i]};
            for(const ctrl of controllers) {ctrl.setPreloadEnabled(true);ctrl.setKey(keys[i]);}
            gl.viewport(0,0,canvas.width,canvas.height);gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);
            for(const layer of groups.flatMap(g => g.layers)) layer.render(gl,[2,0,0,0,0,-2,0,0,0,0,1,0,-1,1,0,1]);
        };
        const player=createTimelinePlayback({getKeys:() => keys,getIndex:() => index,dwellMs:() => 10,endPauseMs:() => 20,
            prepare:async i => (await Promise.all(controllers.map(ctrl => ctrl.keys.includes(keys[i]) ? ctrl.prepareKey(keys[i]) : true))).every(Boolean),
            show,onError:error => report.errors.push(String(error))});
        try {
            player.toggle('loop-fwd');await until(() => shown.length>12);
            for(let n=10;n<13;n++) {
                const resume=player.suspend(),selected=keys[index],key=apiKey(n);
                try {
                    controllers.forEach(ctrl => ctrl.cancelPreparation());
                    await group.liveState.addFrame(key,data());
                    group.liveState.frameApiKeys.set(key,key);group.liveState.frameValidTimes.set(key,time(n));
                    for(const overlay of groups.slice(1)) await overlay.liveState.addFrame(key,warningData);
                    const oldest=keys.shift();for(const g of groups) await g.liveState.removeFrame(oldest);
                    keys.push(key);index=Math.max(0,keys.indexOf(selected));show(index);
                } finally {resume();}
                const before=shown.length;await until(() => shown.slice(before).filter(k => k===key).length>=2);
            }
            player.stop();show(0);shown.length=0;player.toggle('loop-fwd');
            await until(() => shown.includes(keys.at(-1)) && shown.filter(k => k===keys[0]).length>=2);
            if(!reloads || !frameApiKeys.has(keys.at(-1))) throw Error('Newest frame was not restorable');
            if(controllers.some(ctrl => ctrl.getKey()!==keys[index])) throw Error('Overlay lost synchronization');
            if(gl.getError()) throw Error('WebGL error');
            report.checks.push({source,skip,reloads,frames:keys.length,firstFrameRestart:true});
        } finally {player.stop();controllers.forEach(ctrl => ctrl.dispose());groups.flatMap(g => g.layers).forEach(layer => layer.onRemove());}
    }
})().catch(error => report.errors.push(`${error}\n${error.stack}`)).finally(() => {report.done=true;});
