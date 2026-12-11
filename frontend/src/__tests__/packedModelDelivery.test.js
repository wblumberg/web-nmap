import {afterEach,describe,expect,it,vi} from 'vitest';
import fixture from './fixtures/model-packed-v1.json';
import {Float16Array} from '../services/decoding/float16.js';

afterEach(()=>{vi.unstubAllGlobals();vi.resetModules();});
describe('new model publication delivered through real Zarr decoder worker',()=>{
    it('decodes publisher-produced Blosc chunks to physical values and preserves missing cells',async()=>{
        const postMessage=vi.fn();vi.stubGlobal('self',{postMessage});
        vi.stubGlobal('fetch',vi.fn(async request=>{
            const url=new URL(typeof request==='string'?request:request.url);
            if(url.pathname.endsWith('/zarr.json'))return new Response(null,{status:404});
            const field=fixture.fields.find(field=>url.pathname.includes('/'+field.name+'/'));
            if(!field)throw Error(`Unexpected request ${url}`);
            if(url.pathname.endsWith('/.zarray'))return new Response(JSON.stringify(field.metadata));
            if(url.pathname.endsWith('/.zattrs'))return new Response(JSON.stringify(field.attrs));
            return new Response(Uint8Array.from(Buffer.from(field.chunkBase64,'base64')));
        }));
        await import('../workers/zarrDecode.worker.js');
        await self.onmessage({data:{id:1,request:{baseUrl:'http://localhost/api/v1/zarr/DYNAMICAL_RRFS/cycle/fhr/1',
            preserveNativeDtype:true,variables:fixture.fields.map(field=>({name:field.name,zarrName:field.name}))}}});
        const response=postMessage.mock.calls[0][0];expect(response.error).toBeUndefined();
        expect(response.result.fields).toHaveLength(5);
        for(const stored of fixture.fields){
            const field=response.result.fields.find(field=>field.name===stored.name);
            const actual=new Float16Array(field.buffer);
            const expected=new Float16Array(stored.expectedPhysical.map(v=>v===null?NaN:v));
            expect(new Uint16Array(actual.buffer)).toEqual(new Uint16Array(expected.buffer));
            expect(Number.isNaN(actual[2])).toBe(true);
        }
        expect(response.result.requests.filter(r=>r.isChunk)).toHaveLength(5);
    });
});
