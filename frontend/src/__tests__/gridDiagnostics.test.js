import {readFile} from 'node:fs/promises';
import {beforeAll, describe, expect, it} from 'vitest';
import references from './fixtures/diagnostics-reference.json';
import {createDiagnosticsEngine, DIAGNOSTICS} from '../services/diagnostics/engine.js';
import {createGridGeometry} from '../services/diagnostics/gridGeometry.js';
import {Float16Array} from '../services/decoding/float16.js';
import {makeDiagnosticPlotField} from '../services/diagnostics/plotFields.js';

const bytes = await readFile(new URL('../wasm/diagnostics2d.wasm', import.meta.url));
let engine;
beforeAll(async () => {engine = await createDiagnosticsEngine(bytes);});
const R = 6371229, rad = Math.PI / 180;
const geographical = {grid_type:'plate_carree',ni:7,nj:5,lon_min:-110,lon_max:-90,lat_min:20,lat_max:50};
const lambert = {grid_type:'lambert',ni:9,nj:9,proj_params:{lat_0:38.5,lon_0:-97.5,lat_1:38.5,lat_2:38.5,a:R,b:R,x_first:-4000,x_last:4000,y_first:-4000,y_last:4000}};
const filled = (grid, func) => Float64Array.from({length:grid.ni*grid.nj}, (_,i)=>func(i%grid.ni,Math.floor(i/grid.ni),i));
function close(actual, expected, absolute = 1e-12, relative = 3e-6) {
    expect(Math.abs(actual - expected)).toBeLessThanOrEqual(absolute + relative * Math.abs(expected));
}
function axisDistance(a,b) {const d=Math.abs(a-b)%Math.PI; return Math.min(d,Math.PI-d);}

describe('real map diagnostic WASM', () => {
    for (const reference of references.cases) {
        it(`matches independent MetPy/PyProj: ${reference.name}`, () => {
            const geometry = createGridGeometry(reference.grid);
            for (let i=0;i<reference.u.length;i++) {
                close(geometry.metrics[i*4],reference.expectedScale[i],1e-8);
                expect(Math.abs(geometry.metrics[i*4+3]-reference.expectedAlpha[i])).toBeLessThan(1e-9);
            }
            const result=engine.calculate({...reference,u:new Float64Array(reference.u),v:new Float64Array(reference.v),scalar:new Float64Array(reference.scalar),scalarUnits:'K',outputs:DIAGNOSTICS});
            for (const [name, expected] of Object.entries(reference.expected)) {
                expected.forEach((value,i)=>{
                    if(name.endsWith('Axis')) expect(axisDistance(result.fields[name].data[i],value)).toBeLessThan(2e-5);
                    else close(result.fields[name].data[i],value,name==='frontogenesis'?1e-14:1e-11,2e-5);
                });
            }
        });
    }
    it.each([false,true])('uses spherical connection terms and signed latitude spacing (descending=%s)', descending => {
        const grid={...geographical,...(descending?{lat_min:50,lat_max:20}:{})};
        const scalar=filled(grid,(x,y)=>300+10*(grid.lon_min+x*(grid.lon_max-grid.lon_min)/(grid.ni-1))*rad+20*(grid.lat_min+y*(grid.lat_max-grid.lat_min)/(grid.nj-1))*rad);
        const result=engine.calculate({grid,u:filled(grid,()=>10),v:filled(grid,()=>5),scalar,windReference:'earth',outputs:DIAGNOSTICS});
        for(let y=0;y<grid.nj;y++) for(let x=0;x<grid.ni;x++) {
            const i=y*grid.ni+x,phi=(grid.lat_min+y*(grid.lat_max-grid.lat_min)/(grid.nj-1))*rad;
            const gx=10/(R*Math.cos(phi)),gy=20/R,t=Math.tan(phi)/R;
            close(result.fields.gradientX.data[i],gx);
            close(result.fields.gradientY.data[i],gy);
            close(result.fields.advection.data[i],-10*gx-5*gy);
            close(result.fields.divergence.data[i],-5*t);
            close(result.fields.vorticity.data[i],10*t);
            close(result.fields.frontogenesis.data[i],-(-5*t*gx*gx+10*t*gx*gy)/Math.hypot(gx,gy),1e-16);
        }
    });
    it('has the expected signs for confluence, extension, shear and rotation', () => {
        const scalar=filled(lambert,x=>300+2e-5*(x-4)*1000);
        const a=1e-4,center=40;
        const result=engine.calculate({grid:lambert,u:filled(lambert,x=>-a*(x-4)*1000),v:filled(lambert,(_,y)=>a*(y-4)*1000),scalar,windReference:'grid',outputs:DIAGNOSTICS});
        close(result.fields.divergence.data[center],0);
        close(result.fields.vorticity.data[center],0);
        close(result.fields.stretchingDeformation.data[center],-2*a);
        close(result.fields.totalDeformation.data[center],2*a);
        close(result.fields.frontogenesis.data[center],a*2e-5,1e-15);
        close(result.fields.dilatationAxis.data[center],Math.PI/2,1e-7);
        const rotation=engine.calculate({grid:lambert,u:filled(lambert,(_,y)=>-a*(y-4)*1000),v:filled(lambert,x=>a*(x-4)*1000),windReference:'grid',outputs:['vorticity','totalDeformation','dilatationAxis']});
        close(rotation.fields.vorticity.data[center],2*a);
        close(rotation.fields.totalDeformation.data[center],0);
        expect(Number.isNaN(rotation.fields.dilatationAxis.data[center])).toBe(true);
        const shear=engine.calculate({grid:lambert,u:filled(lambert,(_,y)=>a*(y-4)*1000),v:filled(lambert,()=>0),windReference:'grid',outputs:['vorticity','shearingDeformation','dilatationAxis']});
        close(shear.fields.vorticity.data[center],-a);
        close(shear.fields.shearingDeformation.data[center],a);
        close(shear.fields.dilatationAxis.data[center],Math.PI/4,1e-7);
    });
    it.each([16,17])('handles a global periodic longitude seam (%i columns)', nx => {
        const duplicate=nx===17, step=360/16;
        const grid={grid_type:'latlon',ni:nx,nj:3,lon_min:0,lon_max:(nx-1)*step,lat_min:20,lat_max:40};
        const result=engine.calculate({grid,u:filled(grid,()=>1),v:filled(grid,()=>0),scalar:filled(grid,x=>Math.sin(x*step*rad)),windReference:'earth',outputs:['gradientX']});
        for(let y=0;y<3;y++)for(let x=0;x<nx;x++)close(result.fields.gradientX.data[y*nx+x],Math.cos(x*step*rad)*Math.sin(step*rad)/(step*rad)/(R*Math.cos((20+y*10)*rad)));
        expect(createGridGeometry(grid).wrap).toBe(duplicate?2:1);
    });
    it('handles explicit dateline-crossing axes and rejects ambiguous cyclic domains', () => {
        const grid={grid_type:'latlon',ni:5,nj:3,longitudes:[170,175,-180,-175,-170],lat_min:30,lat_max:40};
        expect(createGridGeometry(grid).dx).toBeCloseTo(5*rad,12);
        expect(()=>createGridGeometry({...geographical,periodicLongitude:true})).toThrow('360-degree');
    });
    it('returns zero for flat scalar gradients and undefined axes for zero wind', () => {
        const result=engine.calculate({grid:geographical,u:filled(geographical,()=>0),v:filled(geographical,()=>0),scalar:filled(geographical,()=>300),windReference:'earth',outputs:DIAGNOSTICS});
        expect([...result.fields.frontogenesis.data].every(value=>value===0)).toBe(true);
        expect([...result.fields.dilatationAxis.data].every(Number.isNaN)).toBe(true);
    });
    it('propagates stencil holes without inventing values and reads packed fields', () => {
        const values=new Int16Array(35).fill(3000);values[17]=-32768;
        const u=new Float16Array(35).fill(10),v=new Float16Array(35);
        const result=engine.calculate({grid:geographical,u,v,scalar:{values,scale:.1,missingValue:-32768},windReference:'earth',outputs:['advection','frontogenesis']});
        for(const i of [10,16,17,18,24]) expect(Number.isNaN(result.fields.advection.data[i])).toBe(true);
        expect(result.fields.advection.data[0] === 0).toBe(true);
        expect(values[17]).toBe(-32768);expect(u[0]).toBe(10);
    });
    it('does not expose scratch memory and respects a memory budget', async () => {
        const first=engine.calculate({grid:geographical,u:filled(geographical,()=>10),v:filled(geographical,()=>0),windReference:'earth',outputs:['vorticity']});
        const saved=first.fields.vorticity.data.slice();
        engine.calculate({grid:lambert,u:filled(lambert,()=>0),v:filled(lambert,()=>0),windReference:'grid',outputs:DIAGNOSTICS.filter(x=>!['advection','frontogenesis','gradientX','gradientY'].includes(x))});
        expect(first.fields.vorticity.data).toEqual(saved);
        const small=await createDiagnosticsEngine(bytes,{maxMemoryBytes:65536});
        expect(()=>small.calculate({grid:{...lambert,ni:101,nj:101},u:new Float32Array(10201),v:new Float32Array(10201),windReference:'grid'})).toThrow('memory budget');
    });
    it('validates dimensions, inputs, wind orientation and projections', () => {
        const base={grid:geographical,u:filled(geographical,()=>0),v:filled(geographical,()=>0)};
        expect(()=>engine.calculate(base)).toThrow('windReference');
        expect(()=>engine.calculate({...base,windReference:'earth',outputs:['frontogenesis']})).toThrow('scalar');
        expect(()=>engine.calculate({...base,windReference:'earth',u:new Float32Array(2)})).toThrow('length');
        expect(()=>engine.calculate({...base,windReference:'earth',outputs:['wrong']})).toThrow('outputs');
        expect(()=>createGridGeometry({...geographical,grid_type:'rotated_plate_carree'})).toThrow('Unsupported');
        expect(()=>createGridGeometry({...lambert,proj_params:{...lambert.proj_params,lat_1:0,lat_2:0}})).toThrow('degenerate');
    });
    it('scales SI diagnostics before converting to a plotting field', () => {
        class RawScalarField {constructor(grid,data){Object.assign(this,{grid,data});}}
        const result={fields:{frontogenesis:{data:new Float32Array([1e-10,NaN]),units:'K m-1 s-1'}}};
        const plotted=makeDiagnosticPlotField({RawScalarField},geographical,result,'frontogenesis');
        expect(plotted.field.data[0]).toBeGreaterThan(.1);
        expect(Number.isNaN(plotted.field.data[1])).toBe(true);
        expect(plotted.field.grid).toBe(geographical);
        expect(result.fields.frontogenesis.data[0]).toBeCloseTo(1e-10,16);
    });
    it('masks geographic pole rows and supports explicit wind-unit conversion', () => {
        const grid={...geographical,lat_min:80,lat_max:90};
        const base={grid,u:filled(grid,()=>10),v:filled(grid,()=>0),windReference:'earth',outputs:['vorticity']};
        const si=engine.calculate(base);
        expect([...si.fields.vorticity.data.slice(-grid.ni)].every(Number.isNaN)).toBe(true);
        const kt=engine.calculate({...base,u:filled(grid,()=>10*3600/1852),windUnits:'knots'});
        expect(kt.fields.vorticity.data).toEqual(si.fields.vorticity.data);
    });

});
