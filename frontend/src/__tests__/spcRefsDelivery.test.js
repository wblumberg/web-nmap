import {afterEach, expect, it, vi} from 'vitest';
import fixture from './fixtures/spc-refs-native.json';
import {Float16Array} from '../services/decoding/float16.js';

afterEach(() => {vi.unstubAllGlobals(); vi.resetModules();});
it('decodes native SPC Blosc chunks through the real worker, preserving float32 heights and float16 winds/temperature', async () => {
    const postMessage = vi.fn();
    vi.stubGlobal('self', {postMessage});
    vi.stubGlobal('fetch', vi.fn(async request => {
        const url = new URL(typeof request === 'string' ? request : request.url);
        if (url.pathname.endsWith('/zarr.json')) return new Response(null, {status: 404});
        const field = fixture.fields.find(f => url.pathname.includes('/' + f.name + '/'));
        if (!field) throw Error(`Unexpected request ${url}`);
        if (url.pathname.endsWith('/.zarray')) return new Response(JSON.stringify(field.metadata));
        if (url.pathname.endsWith('/.zattrs')) return new Response(JSON.stringify(field.attrs));
        return new Response(Uint8Array.from(Buffer.from(field.chunkBase64, 'base64')));
    }));
    await import('../workers/zarrDecode.worker.js');
    await self.onmessage({data: {id: 1, request: {
        baseUrl: 'http://localhost/api/v1/zarr/SPC_REFS/2026111706/fhr/1', preserveNativeDtype: true,
        variables: fixture.fields.map(f => ({name: f.name, zarrName: f.name})),
    }}});
    const response = postMessage.mock.calls[0][0];
    expect(response.error).toBeUndefined();
    expect(response.result.fields).toHaveLength(4);
    for (const stored of fixture.fields) {
        const field = response.result.fields.find(f => f.name === stored.name);
        const type = stored.metadata.dtype === '<f4' ? Float32Array : Float16Array;
        expect(field.arrayType).toBe(type.name);
        expect(Array.from(new type(field.buffer))).toEqual(Array(6).fill(stored.expected));
    }
    expect(response.result.requests.filter(r => r.isChunk)).toHaveLength(4);
});
