// Serve with an isolated track API and the existing font assets; no live ingest.
import * as apgl from 'autumnplot-gl';
import {MultiPlotLayer} from 'autumnplot-gl-extensions';
import products from '../src/domain/dataProducts/atcf.js';
import {DataSelector} from '../src/views/panels/dataSelector.js';
import {LayerManager} from '../src/views/panels/productManager.js';
import {setState} from '../src/app/store.js';
import {PRODUCT_SUITES} from '../src/domain/dataProducts/productIndex.js';
import {fetchGeometryFeatures} from '../src/services/api/dataClient.js';
import {cycloneFrameRequest} from '../src/domain/cycloneTracks.js';

const report = window.smokeReport = {done: false, checks: [], errors: []};
function check(condition, message) {if (!condition) throw Error(message); report.checks.push(message);}
const wait = async predicate => {
    const deadline = performance.now()+20000;
    while (!predicate()) {
        if (performance.now() > deadline) throw Error('Timed out waiting for track UI');
        await new Promise(resolve => setTimeout(resolve,30));
    }
};
const select = (id, value) => {
    const element = document.querySelector(id);
    check([...element.options].some(o=>o.value===value), `${id} offers ${value}`);
    element.value = value; element.dispatchEvent(new Event('change'));
};

(async () => {
    const {sources} = await (await fetch('/api/v1/catalog/sources')).json();
    setState({sources,catalogStatus:'ready',grouped_products:{}});
    DataSelector.init();
    LayerManager.init();
    let selected;
    DataSelector.open((id,productKey,cycleTime,queryParams) => {selected={id,productKey,cycleTime,queryParams};},
        {id:'ENSEMBLE_TRACKER',productKey:'atcf_tracks_all_models',cycleTime:new Date('2026-12-04T18:00:00Z')});
    await wait(()=>document.querySelector('#ds-track-family')?.options.length>1);
    select('#ds-track-family','gefs');
    select('#ds-track-role','control');
    select('#ds-track-model','AC00');
    check(!document.querySelector('#ds-load-btn').disabled,'Available cyclone filters permit loading');
    document.querySelector('#ds-load-btn').click();
    check(selected.queryParams.model==='AC00' && selected.queryParams.family==='gefs','Load callback retains model/family filters');
    DataSelector.open(()=>{}, {id:selected.id,productKey:selected.productKey,cycleTime:selected.cycleTime,queryParams:selected.queryParams});
    await wait(()=>document.querySelector('#ds-track-model')?.value==='AC00');
    check(document.querySelector('#ds-track-role').value==='control','Editing restores the member-type filter');
    document.querySelector('#ds-close').click();

    const cycle=selected.cycleTime, frame=new Date(cycle.getTime()+6*3600000);
    const full = await fetchGeometryFeatures(selected.id,null,{...cycloneFrameRequest('cycle',frame,cycle,'fhr'),
        queryParams:{family:'gefs',model:'AC00'}});
    const points = await fetchGeometryFeatures(selected.id,null,{...cycloneFrameRequest('fhr',frame,cycle,'fhr'),
        queryParams:{family:'gefs',model:'AC00'}});
    check(full.features.length>0 && full.features.every(f=>f.geometry.type==='LineString'),'Real API supplies full tracks');
    check(points.features.length>0 && points.features.every(f=>f.geometry.type==='Point' && f.properties.fhr===6),'Real API supplies F006 points');
    const rendered = [];
    const canvas=document.querySelector('canvas'),gl=canvas.getContext('webgl2',{preserveDrawingBuffer:true});
    check(!!gl,'WebGL2 available');
    apgl.initAutumnPlot({wasm_base_url:'/',contour_workers:1});
    const map={getZoom:()=>4,getMaxZoom:()=>7,getBearing:()=>0,getPitch:()=>0,getCanvas:()=>canvas,
        triggerRepaint(){},getStyle:()=>({glyphs:'/static/font/{fontstack}/{range}.pbf'})};
    const coords=full.features.flatMap(f=>f.geometry.coordinates);
    const minX=Math.min(...coords.map(c=>c[0]))-1,maxX=Math.max(...coords.map(c=>c[0]))+1;
    const minY=Math.min(...coords.map(c=>c[1]))-1,maxY=Math.max(...coords.map(c=>c[1]))+1;
    const x=lon=>(lon+180)/360,y=lat=>(1-Math.log(Math.tan(Math.PI/4+lat*Math.PI/360))/Math.PI)/2;
    const sx=2/(x(maxX)-x(minX)),sy=-2/(y(minY)-y(maxY));
    const matrix=[sx,0,0,0,0,sy,0,0,0,0,1,0,-1-sx*x(minX),1-sy*y(maxY),0,1].map(v=>v*1024);
    for (const [id,data] of [['atcf_tracks_all_models',full],['atcf_tracks_intensity',full],['atcf_points_f024',points]]) {
        const built=products[id].make_layers({_all:data});
        const layers=built.layers.map((plot,index)=>new MultiPlotLayer(`${id}-${index}`));
        layers.forEach(layer=>layer.onAdd(map,gl));
        await Promise.all(layers.map((layer,index)=>layer.addField(built.layers[index],'F006')));
        gl.viewport(0,0,canvas.width,canvas.height);gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);
        layers.forEach(layer=>layer.render(gl,matrix));gl.finish();
        const pixels=new Uint8Array(canvas.width*canvas.height*4);
        gl.readPixels(0,0,canvas.width,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
        const count=pixels.reduce((n,v,index)=>n+(index%4===3 && v>0),0);
        check(count>0 && gl.getError()===0,`${id} draws visible pixels without WebGL errors`);
        const coord=points.features[0].geometry.coordinates;
        check(!!built.sampler(...coord)?.Cyclone,`${id} samples forecast metadata`);
        rendered.push({product:id,pixels:count});
        layers.forEach(layer=>layer.onRemove());
    }
    report.rendered=rendered;
    report.products=Object.keys(PRODUCT_SUITES).filter(id=>id.startsWith('atcf_')).length;
})().catch(error=>report.errors.push(`${error.stack || error}`)).finally(()=>{report.done=true;});
