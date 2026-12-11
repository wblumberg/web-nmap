import {it,expect} from 'vitest';
import {Float16Array} from '../services/decoding/float16.js';
import {packPressureTexture} from '../../external/autumnplot-gl-extensions/src/PressureTexturePacking.js';
it('represents native half-hPa pressure values and missing cells exactly in one byte',()=>{
 const data=new Float16Array([...Array.from({length:255},(_,i)=>920+i*.5),NaN,Infinity,-Infinity]);
 const copy=new Uint16Array(data.buffer).slice(),packed=packPressureTexture(data);
 expect(packed.data.byteLength).toBe(data.length);expect(packed.offset).toBe(920);expect(packed.scale).toBe(.5);
 for(let i=0;i<255;i++)expect(packed.offset+packed.data[i]*packed.scale).toBe(data[i]);
 expect([...packed.data.slice(255)]).toEqual([255,255,255]);
 expect(new Uint16Array(data.buffer)).toEqual(copy);
});
it('falls back instead of rounding wide ranges or finer input values',()=>{
 expect(packPressureTexture(new Float32Array([900,1027.5]))).toBeNull();
 expect(packPressureTexture(new Float32Array([1000,1000.25]))).toBeNull();
 expect(packPressureTexture(new Float32Array([1000,1000.1]))).toBeNull();
 const data=new Float16Array([1023,1023.5,1024,1025]);
 const packed=packPressureTexture(data);
 expect([...packed.data].map(c=>packed.offset+c*packed.scale)).toEqual([...data]);
});
it('handles constant and entirely missing fields without inventing valid values',()=>{
 expect([...packPressureTexture(new Float32Array([1001.25,1001.25])).data]).toEqual([0,0]);
 expect([...packPressureTexture(new Float32Array([NaN,Infinity])).data]).toEqual([255,255]);
});
