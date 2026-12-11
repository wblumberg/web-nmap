import {readFile} from 'node:fs/promises';
import {afterAll, beforeAll, describe, expect, it, vi} from 'vitest';
import {createDiagnosticsEngine} from '../services/diagnostics/engine.js';
import {describeDiagnosticGrid} from '../services/diagnostics/autumnplotGrid.js';
import {createGridDiagnosticsClient} from '../services/gridDiagnostics.js';
import {fieldTimingContext, tagFieldTiming} from '../services/fieldTimingContext.js';
import {clearDiagnosticEvents, getDiagnosticEvents} from '../services/mapDiagnostics.js';

vi.stubGlobal('Worker', class {addEventListener(){} postMessage(){} start(){} terminate(){}});
const {PlateCarreeGrid,LambertGrid,RawScalarField,RawVectorField} = await import('autumnplot-gl');
let engine;
beforeAll(async()=>{engine=await createDiagnosticsEngine(await readFile(new URL('../wasm/diagnostics2d.wasm',import.meta.url)));});
const R=6371229;
afterAll(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();});

class WorkerHarness {
    constructor(){this.messages=[];this.dead=false;}
    postMessage(message,transfers){
        const received=structuredClone(message,{transfer:transfers});
        this.messages.push(received);
        queueMicrotask(()=>{
            if(this.dead)return;
            try{this.onmessage({data:{id:received.id,result:engine.calculate(received.request,true)}});}
            catch(error){this.onmessage({data:{id:received.id,error:error.message}});}
        });
    }
    terminate(){this.dead=true;}
}

describe('existing Autumnplot grids and fields',()=>{
    it('uses PlateCarreeGrid endpoints and reuses a RawVectorField orientation',async()=>{
        const grid=new PlateCarreeGrid(5,5,-100,30,-90,40);
        const u=new Float32Array(25).fill(10),v=new Float32Array(25);
        const wind=new RawVectorField(grid,u,v,{relative_to:'earth'});
        let worker;
        const client=createGridDiagnosticsClient({workerFactory:()=>worker=new WorkerHarness()});
        const result=await client.calculate({wind,outputs:['vorticity']});
        expect(result.grid).toMatchObject({ni:5,nj:5,lon_min:-100,lat_max:40});
        expect(result.fields.vorticity.data[12]).toBeCloseTo(10*Math.tan(35*Math.PI/180)/R,12);
        expect(u.buffer.byteLength).toBe(100);expect(u[0]).toBe(10);
        expect(worker.messages[0].request.u.buffer).not.toBe(u.buffer);
        client.dispose();
    });
    it('uses exact public LambertGrid bounds and Earth shape without requesting coordinate caches',()=>{
        const grid=new LambertGrid(5,5,-97.5,38.5,[30,60],-2697520.142521929,-1587306.152556665,-2685520.142521929,-1575306.152556665,R,R);
        const earthSpy=vi.spyOn(grid,'getEarthCoords');
        const coordinateSpy=vi.spyOn(grid,'getGridCoords');
        const descriptor=describeDiagnosticGrid(grid);
        expect(descriptor.proj_params).toMatchObject({a:R,b:R,lat_1:30,lat_2:60,x_first:grid.ll_x,x_last:grid.ur_x});
        const result=engine.calculate({grid,u:new Float32Array(25),v:new Float32Array(25),windReference:'grid'});
        expect([...result.fields.divergence.data].every(x=>x===0)).toBe(true);
        expect(earthSpy).not.toHaveBeenCalled();expect(coordinateSpy).not.toHaveBeenCalled();
    });
    it('accepts scalar-field expressions without losing their physical scale',async()=>{
        const grid=new PlateCarreeGrid(5,5,-100,30,-90,40);
        const raw=new RawScalarField(grid,Float32Array.from({length:25},(_,i)=>i%5));
        const scalar=raw.multiply(2).add(300);
        const client=createGridDiagnosticsClient({workerFactory:()=>new WorkerHarness()});
        const result=await client.calculate({grid,u:new Float32Array(25).fill(10),v:new Float32Array(25),scalar,windReference:'earth',outputs:['gradientX','advection'],scalarUnits:'K'});
        const gx=2/(2.5*Math.PI/180*R*Math.cos(35*Math.PI/180));
        expect(result.fields.gradientX.data[12]).toBeCloseTo(gx,12);
        client.dispose();
    });
    it('rejects mismatched field grids and unsupported Autumnplot grids',async()=>{
        const grid=new PlateCarreeGrid(5,5,-100,30,-90,40);
        const other=new PlateCarreeGrid(5,5,0,30,10,40);
        const client=createGridDiagnosticsClient({workerFactory:()=>new WorkerHarness()});
        await expect(client.calculate({grid,u:new RawScalarField(other,new Float32Array(25)),v:new Float32Array(25),windReference:'earth'})).rejects.toThrow('same grid');
        expect(()=>describeDiagnosticGrid({type:'latlonrot'})).toThrow('not supported');
        client.dispose();
    });
    it('transfers physical smoothing settings to the diagnostic worker', async()=>{
        clearDiagnosticEvents();
        const grid=new LambertGrid(9,9,-97.5,38.5,[38.5,38.5],-12000,-12000,12000,12000,R,R);
        let worker;
        const client=createGridDiagnosticsClient({workerFactory:()=>worker=new WorkerHarness()});
        const u=tagFieldTiming(new Float32Array(81).fill(10),{source:'SFCOA',frameKey:'f6',field:'uwin_850mb'});
        const result=await client.calculate({grid,u,v:new Float32Array(81),
            windReference:'earth',outputs:['divergence'],smoothing:{sigmaKm:3}});
        expect(worker.messages[0].request.smoothing).toEqual({sigmaKm:3});
        expect(result.smoothing).toEqual({sigmaKm:3});
        expect(result.timing.smoothingMs).toBeGreaterThanOrEqual(0);
        expect(result.smoothingBackend).toBe('javascript-float64');
        expect(fieldTimingContext(result.fields.divergence)).toMatchObject({source:'SFCOA',frameKey:'f6',field:'divergence',fieldKind:'diagnostic'});
        expect(getDiagnosticEvents().at(-1)).toMatchObject({type:'grid-diagnostics-prepared',
            source:'SFCOA',frameKey:'f6',field:'divergence',levelGroup:null,
            smoothingBackend:'javascript-float64',computeBackend:'wasm',executionThread:'worker'});
        client.dispose();
    });
    it('bounds pending work and rejects pending requests on disposal',async()=>{
        const grid=new PlateCarreeGrid(5,5,-100,30,-90,40);
        const options={grid,u:new Float32Array(25),v:new Float32Array(25),windReference:'earth'};
        const client=createGridDiagnosticsClient({maxPending:1,workerFactory:()=>new WorkerHarness()});
        const first=client.calculate(options);
        await expect(client.calculate(options)).rejects.toThrow('backpressure');
        await first;
        const pending=client.calculate(options);
        client.dispose();
        await expect(pending).rejects.toThrow('disposed');
        await expect(client.calculate(options)).rejects.toThrow('disposed');
    });
});
