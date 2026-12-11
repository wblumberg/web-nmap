import {afterEach,expect,it,vi} from 'vitest';
afterEach(()=>{vi.unstubAllGlobals();vi.resetModules();vi.useRealTimers();});
function install(){
 const workers=[];
 vi.stubGlobal('Worker',class{
  constructor(){workers.push(this);this.messages=[];this.terminate=vi.fn();}
  postMessage(message){this.messages.push(message);}
  reply(result={}){const message=this.messages.at(-1);this.onmessage({data:{id:message.id,result:{requestReceivedEpochMs:Date.now(),requestPostedEpochMs:message.requestPostedEpochMs,returnReadyEpochMs:Date.now(),...result}}});}
 });return workers;
}
it('pins warmup to both workers, coalesces calls, and reuses the pool for real work',async()=>{
 const workers=install(),{warmZarrDecodeWorkers,decodeZarrFrameInWorker}=await import('../services/zarrDecodeWorkerClient.js');
 const warming=warmZarrDecodeWorkers();expect(warmZarrDecodeWorkers()).toBe(warming);expect(workers).toHaveLength(2);
 expect(workers.every(w=>w.messages[0].request.operation==='warmup')).toBe(true);
 const decoding=decodeZarrFrameInWorker({baseUrl:'fixture'});expect(workers.every(w=>w.messages.length===1)).toBe(true);
 workers[0].reply({warmed:true});workers[1].reply({warmed:true});expect((await warming).workers.every(w=>w.warmed)).toBe(true);
 workers.find(w=>w.messages.length===2).reply({fields:['decoded']});await expect(decoding).resolves.toMatchObject({fields:['decoded']});expect(workers).toHaveLength(2);
});
it('isolates a warmup timeout while real work uses the other slot',async()=>{
 vi.useFakeTimers();const workers=install(),{warmZarrDecodeWorkers,decodeZarrFrameInWorker}=await import('../services/zarrDecodeWorkerClient.js');
 const warming=warmZarrDecodeWorkers(),decoding=decodeZarrFrameInWorker({});workers[1].reply({warmed:true});workers[1].reply({fields:[]});await decoding;
 await vi.advanceTimersByTimeAsync(15000);expect((await warming).workers[0]).toMatchObject({warmed:false,error:'Zarr worker warmup timed out'});
 expect(workers[0].terminate).toHaveBeenCalledOnce();expect(vi.getTimerCount()).toBe(0);
});
it('rejects unavailable workers without trapping real requests',async()=>{
 vi.stubGlobal('Worker',class{constructor(){throw Error('unavailable');}});
 const {warmZarrDecodeWorkers,decodeZarrFrameInWorker}=await import('../services/zarrDecodeWorkerClient.js');
 expect((await warmZarrDecodeWorkers()).workers.every(w=>!w.warmed)).toBe(true);await expect(decodeZarrFrameInWorker({})).rejects.toThrow('unavailable');
});
