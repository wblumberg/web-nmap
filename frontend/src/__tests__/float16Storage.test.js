import {it,expect,vi} from 'vitest';
import {Float16Array} from '../services/decoding/float16.js';
import {copyFloat32Values} from '../../external/autumnplot-gl-extensions/src/Float16Storage.js';
import {findGridExtremaAsync} from '../../external/autumnplot-gl-extensions/src/GridExtremaAsync.js';
it('matches all IEEE half values, including signed zeros, subnormals and nonfinite values',()=>{
 const bits=Uint16Array.from({length:65536},(_,i)=>i),half=new Float16Array(bits.buffer);
 expect(copyFloat32Values(half)).toEqual(new Float32Array(half));
 expect(Object.is(copyFloat32Values(half)[32768],-0)).toBe(true);
 expect(bits[16384]).toBe(16384);
});
it('copies only the backing-store view and transfers independent data to the extrema worker',async()=>{
 const input=new Float16Array([999,1000,1001,NaN,1002]),view=input.subarray(1,4),values=copyFloat32Values(view);
 expect([...values]).toEqual([1000,1001,NaN]);expect(values.buffer).not.toBe(input.buffer);
 expect([...copyFloat32Values(new Float32Array([4,5]))]).toEqual([4,5]);
 let worker;
 vi.stubGlobal('Worker',class {
  constructor(){worker=this;}
  postMessage(message,transfer){
   expect(message.values).toEqual(values);expect(transfer).toEqual([message.values.buffer]);
   queueMicrotask(()=>this.onmessage({data:{id:message.id,result:[]}}));
  }
 });
 try {expect(await findGridExtremaAsync(view,3,1)).toEqual([]);expect(worker).toBeDefined();expect([...view]).toEqual([1000,1001,NaN]);}
 finally {vi.unstubAllGlobals();}
});
