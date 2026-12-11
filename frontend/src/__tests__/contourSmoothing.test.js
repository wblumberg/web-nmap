import {readFile} from 'node:fs/promises';
import {beforeAll, describe, expect, it} from 'vitest';
import {initializeSmoothing} from '../services/smoothingWasm.js';
import {smoothContourInput, warmupContourSmoothing} from '../services/contourSmoothing.js';
import {Float16Array} from '../services/decoding/float16.js';
import {resolveSmoothingOptions} from '../domain/smoothingOptions.js';
import {gaussianFloat16} from '../domain/dataProducts/gaussianFloat16.js';
import {smoothFloat16} from '../domain/dataProducts/smoothFloat16.js';

beforeAll(async () => {expect(await initializeSmoothing(await readFile(new URL('../wasm/smooth2d.wasm', import.meta.url)))).toBe(true);});
const bits = data => new Uint16Array(data.buffer, data.byteOffset, data.length);

describe('worker contour smoothing', () => {
    it.each(['gaussian','binomial'])('preserves %s results, missing cells and caller-owned inputs', async method => {
        const nx=9,ny=7,coordinates={x:new Float32Array(nx),y:new Float32Array(ny)};
        const values=new Float16Array(nx*ny);
        for(let i=0;i<values.length;i++)values[i]=i%13 ? Math.sin(i)*100 : NaN;
        values[20]=-9999;
        const original=bits(values).slice();
        const settings=method==='gaussian' ? resolveSmoothingOptions({method,kernelSize:7}) : {method,passesX:2,passesY:3};
        const expected=method==='gaussian' ? gaussianFloat16(values,nx,ny,settings,-9999,Float16Array)
            : smoothFloat16(values,nx,ny,2,-9999,Float16Array,3);
        const result=await smoothContourInput(bits(values),coordinates,settings);
        expect(result.backend).toBe('wasm');expect(result.data).toEqual(bits(expected));
        expect(bits(values)).toEqual(original);
        await warmupContourSmoothing();expect(result.data).toEqual(bits(expected));
    });
    it('rejects invalid settings instead of silently plotting unsmoothed data', async () => {
        const coordinates={x:[0,1],y:[0,1]};
        await expect(smoothContourInput(new Uint16Array(4),coordinates,{passesX:65,passesY:1})).rejects.toThrow('Invalid');
        await expect(smoothContourInput(new Uint16Array(4),coordinates,{method:'gaussian',radiusX:1,radiusY:1,sigmaX:0,sigmaY:1})).rejects.toThrow('Invalid');
        await expect(smoothContourInput(new Uint16Array(4),coordinates,{method:'unknown',passesX:1,passesY:1})).rejects.toThrow('Invalid');
    });
});
