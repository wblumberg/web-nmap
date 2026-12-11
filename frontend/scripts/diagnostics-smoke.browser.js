import {LambertGrid, PlateCarreeGrid, RawVectorField, RawScalarField} from 'autumnplot-gl';
import {createGridDiagnosticsClient} from '../src/services/gridDiagnostics.js';
import {makeDiagnosticPlotField} from '../src/services/diagnostics/plotFields.js';

(async()=>{
    const client=createGridDiagnosticsClient();
    const small=new PlateCarreeGrid(5,5,-100,30,-90,40);
    const wind=new RawVectorField(small,new Float32Array(25).fill(10),new Float32Array(25),{relative_to:'earth'});
    const first=await client.calculate({wind,outputs:['vorticity']});
    const expected=10*Math.tan(35*Math.PI/180)/6371229;
    if(Math.abs(first.fields.vorticity.data[12]-expected)>1e-12)throw Error('Browser worker vorticity mismatch');
    const plotted=makeDiagnosticPlotField({RawScalarField},small,first,'vorticity');
    if(plotted.field.grid!==small || !Number.isFinite(plotted.field.data[12]))throw Error('Autumnplot plotting integration failed');
    document.body.textContent='Testing full HRRR/RRFS-sized grid in worker…';
    const nx=1799,ny=1059,n=nx*ny;
    const grid=new LambertGrid(nx,ny,-97.5,38.5,[38.5,38.5],-2697520.142521929,-1587306.152556665,2696479.857478071,1586693.847443335,6371229,6371229);
    const u=new Float32Array(n),v=new Float32Array(n),scalar=new Float32Array(n);
    for(let y=0;y<ny;y++)for(let x=0;x<nx;x++){
        const i=y*nx+x;
        u[i]=10+2*Math.sin(x/200);v[i]=5+Math.cos(y/180);scalar[i]=300+3*Math.sin(x/300)+2*Math.cos(y/250);
    }
    const options={grid,u,v,scalar,windReference:'grid',scalarUnits:'K',outputs:['advection','divergence','vorticity','totalDeformation','frontogenesis']};
    const cold=await client.calculate(options);
    const warm=[];
    for(let i=0;i<3;i++){
        const result=await client.calculate(options);warm.push(result.timing);
        if(Object.values(result.fields).some(field=>!Number.isFinite(field.data[Math.floor(n/2)])))throw Error('Nonfinite center diagnostic');
    }
    if(u.buffer.byteLength!==n*4 || scalar.buffer.byteLength!==n*4)throw Error('Inputs were detached');
    const report={runtime:navigator.userAgent,grid:{nx,ny,cells:n},outputs:options.outputs,
        realAutumnplotGrid:true,worker:true,inputBuffersPreserved:true,
        smokeVorticity:{expected,actual:first.fields.vorticity.data[12]},cold:cold.timing,warm,
        outputBytes:Object.values(cold.fields).reduce((sum,field)=>sum+field.data.byteLength,0),
        center:Object.fromEntries(Object.entries(cold.fields).map(([name,field])=>[name,field.data[Math.floor(n/2)]]))};
    client.dispose();
    await fetch('/results',{method:'POST',body:JSON.stringify(report)});
    document.body.textContent='Benchmark complete';
})().catch(async error=>{document.body.textContent=error.stack;await fetch('/error',{method:'POST',body:error.stack});});
