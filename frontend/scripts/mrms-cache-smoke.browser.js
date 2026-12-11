// Real radar store + real decode worker + persistent IndexedDB, across workers.
const report=window.modelContoursReport={done:false,errors:[]};
function decode(fixture) {
    const worker=new Worker(new URL('../src/workers/zarrDecode.worker.js',import.meta.url),{type:'module'});
    return new Promise((resolve,reject) => {
        worker.onerror=event => {worker.terminate();reject(Error(event.message));};
        worker.onmessage=({data}) => {
            setTimeout(() => {
                worker.terminate();data.error ? reject(Error(data.error)) : resolve(data.result);
            },100);
        };
        worker.postMessage({id:1,request:{baseUrl:new URL('/fixture.zarr',location.href).href,
            variables:[{name:fixture.variable,zarrName:fixture.variable}],preserveNativeDtype:true,
            compressedChunkCache:fixture.policy}});
    });
}
(async () => {
    const fixture=await(await fetch('/fixture.json')).json();
    const first=await decode(fixture);
    // Persistence is deliberately asynchronous. Wait for its committed record
    // before terminating/replacing workers for the cache-read assertion.
    const deadline=performance.now()+5000;
    let second,chunks;
    do {
        await new Promise(resolve => setTimeout(resolve,50));
        second=await decode(fixture);
        chunks=second.requests.filter(request => request.isChunk);
    } while ((!chunks.length || chunks.some(request => !request.indexedDbHit)) && performance.now()<deadline);
    Object.assign(report,{source:fixture.source,firstChunkRequests:first.requests.filter(r => r.isChunk),
        secondChunkRequests:chunks,firstBytes:first.fields[0].buffer.byteLength,secondBytes:second.fields[0].buffer.byteLength});
    if (!chunks.length || chunks.some(request => !request.indexedDbHit)) throw Error('Radar chunks were not read from IndexedDB');
    const a=new Uint8Array(first.fields[0].buffer),b=new Uint8Array(second.fields[0].buffer);
    if (a.length!==b.length || a.some((value,i) => value!==b[i])) throw Error('Cached radar decode changed the data');
})().catch(error => report.errors.push(String(error)+'\n'+error.stack)).finally(() => {report.done=true;});
