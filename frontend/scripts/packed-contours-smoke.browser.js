import * as apgl from 'autumnplot-gl';
import {Float16Array} from '../src/services/decoding/float16.js';
import {installPackedContours, createPackedContourPool} from '../external/autumnplot-gl-extensions/src/PackedContours.js';
import {smoothContourInput} from '../src/services/contourSmoothing.js';
apgl.initAutumnPlot({wasm_base_url:'/',contour_workers:2});
function equal(a,b) {
    if (typeof a !== 'object' || a===null || b===null) return Object.is(a,b);
    const keys=Object.keys(a);return keys.length===Object.keys(b).length && keys.every(k=>Object.hasOwn(b,k)&&equal(a[k],b[k]));
}
(async()=>{
    const original=apgl.RawScalarField.prototype.getContours;
    const restore=installPackedContours(apgl.RawScalarField,{onFallback:(message,error)=>{throw error;}});
    const report={runtime:navigator.userAgent,cases:0,exactMatches:0,timings:[]};
    for(const Type of [Float32Array,Float16Array]) for(const nx of [9,20,41]) for(const shape of ['wave','constant','holes','saddle']) for(const quad of [false,true]) for(const levels of [[-2,0,2],[],[100],undefined]) {
        const grid=new apgl.PlateCarreeGrid(nx,nx,-110,25,-80,50);
        const data=Type.from({length:nx*nx},(_,i)=>shape==='constant'?2:shape==='holes'&&i%7===0?NaN:shape==='saddle'?((i%nx)-nx/2)*(Math.floor(i/nx)-nx/2):4*Math.sin(i%nx)+3*Math.cos(Math.floor(i/nx)));
        const field=new apgl.RawScalarField(grid,data),options={...(levels===undefined?{interval:2}:{levels}),quad_as_tri:quad};
        const baseline=await original.call(field,options),candidate=await field.getContours(options);
        report.cases++;if(!equal(baseline,candidate))throw Error(`Contour mismatch ${Type.name}/${nx}/${shape}/${quad}/${levels}`);
        report.exactMatches++;
    }
    // Full native RRFS-sized input: same field, geometry and explicit levels.
    const nx=1799,ny=1059,grid=new apgl.LambertGrid(nx,ny,-97.5,38.5,[38.5,38.5],-2697515.25,-1587306.625,2696497.75,1586694.75,6371229,6371229);
    const data=Float16Array.from({length:nx*ny},(_,i)=>5500+180*Math.sin((i%nx)/85)+100*Math.cos(Math.floor(i/nx)/110));
    for(let repeat=0;repeat<3;repeat++) {
        const field=new apgl.RawScalarField(grid,data),options={levels:[5300,5360,5420,5480,5540,5600,5660,5720]};
        let start=performance.now();const baseline=await original.call(field,options);const upstreamMs=performance.now()-start;
        start=performance.now();const candidate=await field.getContours(options);const packedMs=performance.now()-start;
        if(!equal(baseline,candidate))throw Error('Native-size contour mismatch');
        report.timings.push({upstreamMs,packedMs});
    }
    restore();
    const metrics=[];
    const pool=createPackedContourPool({workerFactory:()=>new Worker(new URL('../src/workers/appContour.worker.js',import.meta.url))});
    const restoreSmoothing=installPackedContours(apgl.RawScalarField,{pool,onTiming:t=>metrics.push(t),onFallback:(_,error)=>{throw error;}});
    const small=new apgl.LambertGrid(65,65,-97.5,38.5,[38.5,38.5],0,0,192000,192000,6371229,6371229);
    const input=Float16Array.from({length:65*65},(_,i)=>-15+4*Math.sin(i%65*2)+3*Math.cos(Math.floor(i/65)*2));
    const sourceBits=new Uint16Array(input.buffer).slice();
    const settings={method:'binomial',fwhmKm:12,passesX:6,passesY:6};
    const smoothed=await smoothContourInput(new Uint16Array(input.buffer),small.getGridCoords(),settings);
    const reference=new apgl.RawScalarField(small,new Float16Array(smoothed.data.buffer));
    const field=new apgl.RawScalarField(small,input);field.contourSmoothing=settings;
    const options={levels:[-20,-18,-16,-14,-12,-10]};
    const [a,b]=await Promise.all([field.getContours(options),field.getContours(options)]);
    const baseline=await original.call(reference,options);
    if(!equal(a,baseline)||a!==b||metrics.length!==1||metrics[0].smoothingBackend!=='wasm')throw Error('Combined smoothing/contour worker mismatch');
    if(!equal(new Uint16Array(input.buffer),sourceBits))throw Error('Source data mutated');
    report.smoothing={exactMatch:true,lineLabelShared:true,sourcePreserved:true,...metrics[0]};
    restoreSmoothing();
    await fetch('/results',{method:'POST',body:JSON.stringify(report)});document.body.textContent=JSON.stringify(report);
})().catch(async error=>{await fetch('/error',{method:'POST',body:error.stack});document.body.textContent=error.stack;});
