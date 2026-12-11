import {readFile} from 'node:fs/promises';
import {beforeAll,describe,expect,it,vi} from 'vitest';
vi.mock('autumnplot-gl',()=>({RawScalarField:class {
    constructor(grid,data){Object.assign(this,{grid,data});}
    sampleField(){return this.data[544];}
}}));
import * as apgl from 'autumnplot-gl';
import {configureRrfsContourExperiment} from '../domain/dataProducts/rrfsContourExperiment.js';
import {Float16Array} from '../services/decoding/float16.js';
import {initializeSmoothing} from '../services/smoothingWasm.js';
import {smoothContourInput} from '../services/contourSmoothing.js';
const id='dynamical_suite_upper_air_500hpa_grid';
const grid={grid_type:'lambert',ni:33,nj:33,proj_params:{x_first:0,x_last:96000,y_first:0,y_last:96000}};
const coords={x:new Float32Array(33),y:new Float32Array(33)};
const storage=value=>({getItem:key=>key==='webnmap.rrfs500ContourFwhmKm'?value:null});
beforeAll(async()=>{await initializeSmoothing(await readFile(new URL('../wasm/smooth2d.wasm',import.meta.url)));});
describe('RRFS 500-mb contour-only experiment',()=>{
    it('marks only contour fields, sharing buffers without changing samplers, fill, winds or label references',()=>{
        const h=new apgl.RawScalarField(grid,new Float16Array(1089).fill(5500));
        const t=new apgl.RawScalarField(grid,new Float16Array(1089).fill(-15));
        const humidity={},wind={};let original;
        const product={title:'500 mb',make_layers(){
            const height={field:h},temperature={field:t};
            return original={layers:[{id:id+'_height_contours',field:height},{id:id+'_height_labels',field:{contours:height}},
                {id:id+'_temperature_contours',field:temperature},{id:id+'_fill',field:humidity},{id:id+'_barbs',field:wind}],
                sampler:()=>({height:h.sampleField(),temperature:t.sampleField()})};
        }};
        const configured=configureRrfsContourExperiment(product,'DYNAMICAL_RRFS',id,storage(null));
        const output=configured.make_layers({},grid);
        const field=output.layers[0].field.field;
        expect(field).not.toBe(h);expect(field.data).toBe(h.data);
        expect(field.contourSmoothing).toMatchObject({fwhmKm:12,passesX:6,passesY:6,field:'geopotential_height_500hpa'});
        expect(output.layers[2].field.field.contourSmoothing.field).toBe('temperature_500hpa');
        expect(output.layers[1].field.contours).toBe(output.layers[0].field);
        expect(output.layers[3].field).toBe(humidity);expect(output.layers[4].field).toBe(wind);
        expect(output.sampler()).toEqual({height:5500,temperature:-15});expect(configured.title).toContain('12 km FWHM');
        expect(h.contourSmoothing).toBeUndefined();expect(t.contourSmoothing).toBeUndefined();
        expect(output).toBe(original);
    });
    it('leaves HRRR, other levels, and explicitly disabled RRFS unsmoothed',()=>{
        const product={};
        expect(configureRrfsContourExperiment(product,'DYNAMICAL_HRRR',id,storage(null))).toBe(product);
        expect(configureRrfsContourExperiment(product,'DYNAMICAL_RRFS','other',storage(null))).toBe(product);
        expect(configureRrfsContourExperiment(product,'DYNAMICAL_RRFS',id,storage('0'))).toBe(product);
        expect(configureRrfsContourExperiment(product,'DYNAMICAL_RRFS',id,{getItem:key=>key==='webnmap.packedContours'?'off':null})).toBe(product);
    });
    it('applies the same smoothing to independently built contour components', () => {
        const input = new apgl.RawScalarField(grid, new Float16Array(1089).fill(5500));
        const product = {make_components() {return {components: [{id: 'height', make_layers() {
            const contour = {field: input};
            return [{id: id + '_height_contours', field: contour},
                {id: id + '_height_labels', field: {contours: contour}}];
        }}]};}};
        const configured = configureRrfsContourExperiment(product, 'DYNAMICAL_RRFS', id, storage(null));
        const layers = configured.make_components(grid).components[0].make_layers({});
        expect(layers[0].field.field.contourSmoothing).toMatchObject({fwhmKm: 12, passesX: 6, passesY: 6});
        expect(layers[1].field.contours).toBe(layers[0].field);
        expect(input.contourSmoothing).toBeUndefined();
        expect(layers[0].field.field.data).toBe(input.data);
    });
    it('reuses the real WASM filter, reduces small-scale variability, preserves holes and source bits',async()=>{
        const input=Float16Array.from({length:1089},(_,i)=>-15+4*Math.sin(i%33*2)+3*Math.cos(Math.floor(i/33)*2));
        input[544]=NaN;const bits=new Uint16Array(input.buffer).slice();
        const result=await smoothContourInput(new Uint16Array(input.buffer),coords,{passesX:6,passesY:6});
        const values=new Float16Array(result.data.buffer);
        expect(result.backend).toBe('wasm');expect(new Uint16Array(input.buffer)).toEqual(bits);
        expect(values[544]).toBeNaN();expect(values[543]).not.toBeNaN();
        const roughness=field=>{let total=0,count=0;for(let y=6;y<27;y++)for(let x=6;x<26;x++){
            const a=field[y*33+x],b=field[y*33+x+1];if(Number.isFinite(a)&&Number.isFinite(b)){total+=Math.abs(a-b);count++;}
        }return total/count;};
        expect(roughness(values)).toBeLessThan(roughness(input)*.2);
        expect(result.data.buffer).not.toBe(input.buffer);
        const owned=result.data.slice();await smoothContourInput(new Uint16Array(input.buffer),coords,{passesX:2,passesY:2});
        expect(result.data).toEqual(owned);
        await expect(smoothContourInput(new Uint16Array(input.buffer),coords,{passesX:1000,passesY:6})).rejects.toThrow('Invalid');
    });
});
