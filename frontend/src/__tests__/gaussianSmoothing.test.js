import {readFile} from 'node:fs/promises';
import {beforeAll, describe, expect, it} from 'vitest';
import {Float16Array} from '../services/decoding/float16.js';
import {initializeSmoothing} from '../services/smoothingWasm.js';
import {smooth2D} from '../domain/dataProducts/utils.js';
import {gaussianFloat16, gaussianWeights} from '../domain/dataProducts/gaussianFloat16.js';
import {resolveSmoothingOptions} from '../domain/smoothingOptions.js';

beforeAll(async () => {
    expect(await initializeSmoothing(await readFile(new URL('../wasm/smooth2d.wasm', import.meta.url)))).toBe(true);
});
const bits = data => new Uint16Array(data.buffer, data.byteOffset, data.length);

describe('wide Gaussian smoothing', () => {
    it.each([5,7])('supports a fixed %ix%i stencil with symmetric normalized weights', size => {
        const settings = resolveSmoothingOptions({method: 'gaussian', kernelSize: size});
        expect(settings.kernelWidth).toBe(size);
        expect(settings.kernelHeight).toBe(size);
        const weights = [...gaussianWeights(settings.sigmaX, settings.radiusX)];
        expect(weights.reduce((sum,w) => sum + w, 0)).toBeCloseTo(1, 14);
        expect(weights).toEqual([...weights].reverse());
    });
    it('uses a sufficiently wide stencil for the physical width on the 3 km grid', () => {
        const settings = resolveSmoothingOptions({method: 'gaussian', fwhmKm: 40, gridSpacingKm: 3});
        expect(settings.kernelWidth).toBe(35);
        expect(settings.kernelHeight).toBe(35);
        expect(settings.sigmaX).toBeCloseTo(40 / (2 * Math.sqrt(2 * Math.LN2)) / 3);
    });
    it.each([
        {method: 'gaussian', kernelSize: 5},
        {method: 'gaussian', kernelSize: 7},
        {method: 'gaussian', kernelSize: 7, sigmaCells: 1.5},
        {method: 'gaussian', fwhmKm: 20, dxKm: 3, dyKm: 6},
        {method: 'gaussian', fwhmKm: 0},
    ])('matches the Float16 JS reference with holes and borders for %j', options => {
        const nx = 31, ny = 27;
        const input = new Float16Array(nx * ny);
        for (let i = 0; i < input.length; i++) input[i] = i % 29 ? Math.sin(i) * 2000 : NaN;
        input[100] = -9999;
        input[101] = 1e-7;
        const original = bits(input).slice();
        const actual = smooth2D(input,nx,ny,options);
        const expected = gaussianFloat16(input,nx,ny,resolveSmoothingOptions(options),-9999,Float16Array);
        expect(actual).toBeInstanceOf(Float16Array);
        expect(bits(actual)).toEqual(bits(expected));
        expect(bits(input)).toEqual(original);
        expect(Number.isNaN(actual[100])).toBe(true);
    });
    it('renormalizes missing neighbors without changing a constant field or filling a hole', () => {
        const input = new Float16Array(31*31).fill(1200);
        input[15*31+15] = NaN;
        const result = smooth2D(input,31,31,{method:'gaussian',kernelSize:7});
        for(let i=0;i<result.length;i++) {
            if(i===15*31+15) expect(Number.isNaN(result[i])).toBe(true);
            else expect(result[i]).toBe(1200);
        }
    });
    it('agrees with a direct 2D weighted convolution, accounting for Float16 intermediate rounding', () => {
        const nx=15,ny=15, input=new Float16Array(nx*ny);
        for(let i=0;i<input.length;i++) input[i]=100+Math.sin(i)*50;
        input[100]=NaN;
        const options={method:'gaussian',kernelSize:7}, settings=resolveSmoothingOptions(options);
        const weights=gaussianWeights(settings.sigmaX,settings.radiusX);
        const result=smooth2D(input,nx,ny,options);
        for(let y=1;y<ny-1;y++) for(let x=1;x<nx-1;x++) {
            if(Number.isNaN(input[y*nx+x])) {expect(Number.isNaN(result[y*nx+x])).toBe(true);continue;}
            let sum=0,denom=0;
            for(let dy=-3;dy<=3;dy++) for(let dx=-3;dx<=3;dx++) {
                const xx=x+dx,yy=y+dy;
                if(xx<0||xx>=nx||yy<0||yy>=ny)continue;
                const value=input[yy*nx+xx],w=weights[dx+3]*weights[dy+3];
                if(!Number.isNaN(value)){sum+=value*w;denom+=w;}
            }
            expect(Math.abs(result[y*nx+x]-sum/denom)).toBeLessThan(0.13);
        }
    });
    it('produces a physically isotropic response on rectangular grid cells', () => {
        const nx=101,ny=101,c=50,input=new Float16Array(nx*ny);input[c*nx+c]=10000;
        const result=smooth2D(input,nx,ny,{method:'gaussian',fwhmKm:20,dxKm:3,dyKm:6});
        let sum=0,mx=0,my=0;
        for(let y=0;y<ny;y++)for(let x=0;x<nx;x++){
            const v=result[y*nx+x];sum+=v;mx+=v*((x-c)*3)**2;my+=v*((y-c)*6)**2;
        }
        const expected=(20/(2*Math.sqrt(2*Math.LN2)))**2;
        expect(Math.abs(mx/sum-expected)/expected).toBeLessThan(0.04);
        expect(Math.abs(my/sum-expected)/expected).toBeLessThan(0.04);
    });
    it('owns results across scratch reuse and preserves zero-width negative zero', () => {
        const result=smooth2D(new Float16Array(9).fill(10),3,3,{method:'gaussian',kernelSize:7});
        smooth2D(new Float16Array(400*400).fill(20),400,400,{method:'gaussian',kernelSize:5});
        expect([...result]).toEqual(new Array(9).fill(10));
        const zero=smooth2D(new Float16Array(9).fill(-0),3,3,{method:'gaussian',fwhmKm:0});
        expect(Object.is(zero[4],-0)).toBe(true);
    });
    it('rejects ambiguous or invalid kernel settings', () => {
        for(const options of [
            {method:'gaussian',kernelSize:6}, {method:'gaussian',kernelSize:1},
            {method:'gaussian',kernelSize:7,fwhmKm:20}, {method:'gaussian',fwhmKm:20,passes:2},
            {method:'gaussian',kernelSize:7,sigmaCells:0}, {method:'gaussian',fwhmKm:20,gridSpacingKm:3,truncate:0},
            {method:'gaussian',fwhmKm:20}, {method:'unknown'},
        ])expect(()=>resolveSmoothingOptions(options)).toThrow();
    });
});
