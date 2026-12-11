import {afterEach, describe, expect, it, vi} from 'vitest';

afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
});

describe('Zarr worker request diagnostics', () => {
    it('records actual chunk bytes and per-variable post-body timing', async () => {
        const postMessage = vi.fn();
        vi.stubGlobal('self', {postMessage});
        vi.stubGlobal('fetch', vi.fn(async request => {
            const url = new URL(request.url);
            if (url.pathname.endsWith('/zarr.json')) return new Response(null, {status: 404});
            if (url.pathname.endsWith('/.zarray')) return new Response(JSON.stringify({
                zarr_format: 2, shape: [2, 2], chunks: [2, 2], dtype: '<i2',
                compressor: null, filters: null, fill_value: -1, order: 'C',
            }));
            if (url.pathname.endsWith('/.zattrs')) return new Response('{}');
            return new Response(new Uint8Array(new Int16Array([1, 2, 3, 4]).buffer), {
                headers: {'cf-cache-status': 'HIT', age: '24', 'server-timing': 'app;dur=4.089',
                    'x-webnmap-request-id': 'cached-original'},
            });
        }));
        await import('../workers/zarrDecode.worker.js');
        await self.onmessage({data: {id: 1, request: {
            baseUrl: 'http://localhost/api/v1/zarr/DYNAMICAL_RRFS/cycle/fhr/1',
            preserveNativeDtype: true,
            variables: [{name: 'height', zarrName: 'height'}, {name: 'temperature', zarrName: 'temp'}],
        }}});
        const result = postMessage.mock.calls[0][0].result;
        expect(result.fields).toHaveLength(2);
        for (const field of result.fields) {
            expect(field.timing.chunkRequestCount).toBe(1);
            expect(field.timing.postLastChunkBodyMs).toBeGreaterThanOrEqual(0);
            expect(field.timing.postLastChunkBodyMs).toBeLessThanOrEqual(field.timing.fetchDecodeMs);
        }
        const chunks = result.requests.filter(request => request.isChunk);
        expect(chunks).toHaveLength(2);
        expect(chunks.every(request => request.responseBytes === 8 && request.bodyMs >= 0)).toBe(true);
        expect(chunks[0]).toMatchObject({cfCacheStatus: 'HIT', ageSeconds: 24,
            serverTiming: 'app;dur=4.089', backendRequestId: 'cached-original', backendHeadersReplayed: true});
    });

    it('shares metadata across fractional forecast frames while fetching each chunk', async () => {
        const postMessage = vi.fn();
        vi.stubGlobal('self', {postMessage});
        const fetcher = vi.fn(async request => {
            const path = new URL(request.url).pathname;
            if (path.endsWith('/zarr.json')) return new Response(null, {status: 404});
            if (path.endsWith('/.zarray')) return new Response(JSON.stringify({
                zarr_format: 2, shape: [2, 2], chunks: [2, 2], dtype: '<i2',
                compressor: null, filters: null, fill_value: -1, order: 'C',
            }));
            if (path.endsWith('/.zattrs')) return new Response('{}');
            return new Response(new Int16Array([1, 2, 3, 4]));
        });
        vi.stubGlobal('fetch', fetcher);
        await import('../workers/zarrDecode.worker.js');
        for (const hour of [0.25, 0.5]) await self.onmessage({data: {id: hour, request: {
            baseUrl: `http://localhost/api/v1/zarr/RRFS/cycle/fhr/${hour}`,
            preserveNativeDtype: true, variables: [{name: 'height', zarrName: 'height'}],
        }}});
        const replies = postMessage.mock.calls.map(([reply]) => reply);
        expect(replies.every(reply => !reply.error)).toBe(true);
        expect(fetcher.mock.calls.filter(([r]) => r.url.endsWith('/.zarray'))).toHaveLength(1);
        expect(fetcher.mock.calls.filter(([r]) => r.url.endsWith('/0.0'))).toHaveLength(2);
        expect(replies[1].result.requests.filter(r => !r.isChunk).every(r => r.metadataCacheHit)).toBe(true);
    });
});
