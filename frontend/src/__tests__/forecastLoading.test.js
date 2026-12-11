import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {Float16Array} from '../services/decoding/float16.js';

vi.mock('autumnplot-gl', () => ({RawScalarField: class {
    constructor(grid, data) {Object.assign(this, {grid, data});}
}}));
vi.mock('autumnplot-gl-extensions/src/PolarStereographicGrid.js', () => ({PolarStereographicGrid: class {}}));
vi.mock('../services/zarrDecodeWorkerClient.js', () => ({decodeZarrFrameInWorker: vi.fn()}));
import {decodeZarrFrameInWorker} from '../services/zarrDecodeWorkerClient.js';
import {fetchZarrForecastFields, streamZarrForecastFrames, invalidateZarrSourceCache} from '../services/api/zarrClient.js';
import {fetchForecastFieldsAuto, streamForecastFramesAuto, fetchAnalysisFieldsAuto, streamAnalysisFramesAuto} from '../services/api/dataClient.js';
import {clearDiagnosticEvents, getDiagnosticEvents} from '../services/mapDiagnostics.js';

const source = 'TEST_RRFS';
const cycle = '2026111406';
const grid = {};
const policy = {enabled: true, maxBytes: 1024, ttlMs: 1000};
const entry = {zarr_transport: true, zarr_decode_worker: true, zarr_stream_concurrency: 1,
    zarr_chunk_cache_enabled: true, zarr_chunk_cache_max_bytes: policy.maxBytes,
    zarr_chunk_cache_ttl_ms: policy.ttlMs, variable_map: {height: 'geopotential_height_700hpa'}};

beforeEach(() => {
    invalidateZarrSourceCache(source);
    vi.stubGlobal('window', {location: {origin: 'http://localhost'}});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    decodeZarrFrameInWorker.mockReset().mockImplementation(async () => {
        const data = new Float16Array([3000, 3002]);
        return {fields: [{name: 'height', arrayType: 'Float16Array', buffer: data.buffer, length: 2,
            timing: {openMetadataMs: 0, fetchDecodeMs: 0, convertMs: 0, maxEventLoopLagMs: 0,
                postDecodeYieldMs: 0, totalMs: 0, decodedBytes: 4}}]};
    });
});
afterEach(() => {vi.unstubAllGlobals(); vi.restoreAllMocks();});

describe('forecast worker and cache delivery', () => {
    it('forwards the persistent chunk policy through MRMS analysis fetches and streams', async () => {
        const options={apglGrid:grid,preserveNativeDtype:true};
        await fetchAnalysisFieldsAuto(source,['height'],'20261203_120000',{},entry,options);
        await streamAnalysisFramesAuto(source,['height'],['20261203_120200'],{},vi.fn(),entry,options);
        expect(decodeZarrFrameInWorker).toHaveBeenCalledTimes(2);
        for (const [request] of decodeZarrFrameInWorker.mock.calls) {
            expect(request.compressedChunkCache).toEqual(policy);
            expect(request.preserveNativeDtype).toBe(true);
        }
    });
    it('uses bounded preparation for a warm loop and reports the selected window',async()=>{
        clearDiagnosticEvents();
        const opts={apglGrid:grid,decodeWorker:true,preparationConcurrency:2};
        for(const hour of [0,1,2])await fetchZarrForecastFields(source,cycle,hour,['height'],{},opts);
        let releaseFirst,releaseOthers;
        const first=new Promise(r=>releaseFirst=r),others=new Promise(r=>releaseOthers=r);
        let active=0,peak=0;const started=[];
        const stream=streamZarrForecastFrames(source,cycle,[0,1,2],['height'],{},async result=>{
            started.push(result.fhr);peak=Math.max(peak,++active);
            await (result.fhr===0?first:others);active--;
        },opts);
        await new Promise(r=>setTimeout(r,10));expect(started).toEqual([0]);
        releaseFirst();await new Promise(r=>setTimeout(r,15));expect(started).toEqual([0,1,2]);
        expect(peak).toBe(2);releaseOthers();await stream;
        expect(decodeZarrFrameInWorker).toHaveBeenCalledTimes(3);
        expect(getDiagnosticEvents().find(e=>e.type==='forecast-stream-start')).toMatchObject({preparationConcurrency:2});
    });
    it('forwards chunk policy and dtype through single-frame and streaming wrappers', async () => {
        const opts = {apglGrid: grid, preserveNativeDtype: true, frameBundles: true,
            zarrTransportOrigin: 'http://localhost:8000'};
        await fetchForecastFieldsAuto(source, ['height'], cycle, 1, {}, entry, opts);
        await streamForecastFramesAuto(source, ['height'], cycle, [2], {}, vi.fn(), entry, opts);
        expect(decodeZarrFrameInWorker).toHaveBeenCalledTimes(2);
        for (const [request] of decodeZarrFrameInWorker.mock.calls) {
            expect(request).toMatchObject({compressedChunkCache: policy, preserveNativeDtype: true, frameBundles: true,
                variables: [{name: 'height', zarrName: 'geopotential_height_700hpa'}]});
            expect(request.baseUrl).toMatch(/^http:\/\/localhost:8000\/api\/v1\/zarr\//);
        }
    });

    it('awaits each warm-cache callback before delivering another frame or completing', async () => {
        const opts = {apglGrid: grid, decodeWorker: true};
        for (const hour of [1, 2]) await fetchZarrForecastFields(source, cycle, hour, ['height'], {}, opts);
        let finish;
        const gate = new Promise(resolve => {finish = resolve;});
        const callback = vi.fn(() => gate);
        let complete = false;
        const stream = streamZarrForecastFrames(source, cycle, [1, 2], ['height'], {}, callback, opts)
            .then(() => {complete = true;});
        await new Promise(resolve => setTimeout(resolve, 5));
        expect(callback).toHaveBeenCalledTimes(1);
        expect(complete).toBe(false);
        finish();
        await stream;
        expect(callback).toHaveBeenCalledTimes(2);
        expect(decodeZarrFrameInWorker).toHaveBeenCalledTimes(2);
    });

    it('bypasses existing decoded cache entries when cacheResult is disabled', async () => {
        const opts = {apglGrid: grid, decodeWorker: true};
        await fetchZarrForecastFields(source, cycle, 1, ['height'], {}, opts);
        await streamZarrForecastFrames(source, cycle, [1], ['height'], {}, vi.fn(), {...opts, cacheResult: false});
        expect(decodeZarrFrameInWorker).toHaveBeenCalledTimes(2);
    });
    it('includes worker request metrics in forecast diagnostics', async () => {
        clearDiagnosticEvents();
        const request = {path: '/field/0.0', isChunk: true, responseBytes: 123, bodyMs: 2};
        const data = new Float16Array([1, 2]);
        decodeZarrFrameInWorker.mockResolvedValueOnce({
            fields: [{name: 'height', arrayType: 'Float16Array', buffer: data.buffer, length: 2,
                timing: {openMetadataMs: 0, fetchDecodeMs: 0, convertMs: 0,
                    postDecodeYieldMs: 0, maxEventLoopLagMs: 0, totalMs: 0}}],
            requests: [request],
        });
        await fetchZarrForecastFields(source, cycle, 1, ['height'], {},
            {apglGrid: grid, decodeWorker: true, cacheResult: false});
        expect(getDiagnosticEvents().find(event => event.type === 'zarr-frame-ready'))
            .toMatchObject({workerRequests: [request], workerTransportOrigin: 'http://localhost'});
    });
    it('preserves bundle timings and HTTP counts in forecast diagnostics', async () => {
        clearDiagnosticEvents();
        const data = new Float16Array([1, 2]);
        const bundle = {payloadBytes: 100, responseBytes: 300, fetchMs: 10, unpackMs: 1, decodeMs: 2};
        const requests = [{isBundle: true, isChunk: true, responseBytes: 300, origin: 'http://localhost:8000'}];
        decodeZarrFrameInWorker.mockResolvedValueOnce({fields: [{name: 'height', arrayType: 'Float16Array',
            buffer: data.buffer, length: 2, timing: {openMetadataMs: 0, fetchDecodeMs: 0, convertMs: 0,
                maxEventLoopLagMs: 0, postDecodeYieldMs: 0, totalMs: 0}}], deliveryMode: 'frame-bundle', bundle, requests});
        await fetchZarrForecastFields(source, cycle, 1, ['height'], {},
            {apglGrid: grid, decodeWorker: true, cacheResult: false, frameBundles: true,
                zarrTransportOrigin: 'http://localhost:8000'});
        expect(getDiagnosticEvents().find(e => e.type === 'zarr-frame-ready')).toMatchObject({
            frameBundlesRequested: true, deliveryMode: 'frame-bundle', frameBundle: bundle, workerRequests: requests,
            workerTransportOrigin: 'http://localhost:8000', transportOrigin: 'http://localhost:8000',
            frontendOrigin: 'http://localhost', frontendProxyBypassed: true,
        });
    });
    it('propagates invalid bundle errors without a main-thread retry', async () => {
        const error = Object.assign(Error('Invalid frame bundle: frame identity'), {noFallback: true, requests: []});
        decodeZarrFrameInWorker.mockRejectedValueOnce(error);
        const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
        await expect(fetchZarrForecastFields(source, cycle, 1, ['height'], {},
            {apglGrid: grid, decodeWorker: true, cacheResult: false, frameBundles: true})).rejects.toBe(error);
        expect(fetcher).not.toHaveBeenCalled();
    });
    it('reports direct-route worker failure without falling back to the frontend', async () => {
        clearDiagnosticEvents();
        const error = Error('Failed to fetch');
        decodeZarrFrameInWorker.mockRejectedValueOnce(error);
        const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
        await expect(fetchZarrForecastFields(source, cycle, 1, ['height'], {},
            {apglGrid: grid, decodeWorker: true, cacheResult: false, frameBundles: true,
                zarrTransportOrigin: 'http://localhost:8000'})).rejects.toBe(error);
        expect(fetcher).not.toHaveBeenCalled();
        expect(getDiagnosticEvents().find(e => e.type === 'zarr-frame-bundle-error')).toMatchObject({
            transportOrigin: 'http://localhost:8000', frontendProxyBypassed: true, message: 'Failed to fetch',
        });
    });
    it('unpacks real integer Zarr chunks in the main-thread fallback path', async () => {
        clearDiagnosticEvents();
        const values = new Int16Array([123, -32768, -25, 0]);
        vi.stubGlobal('fetch', vi.fn(async request => {
            const url = typeof request === 'string' ? request : request.url;
            expect(url).toMatch(/^http:\/\/localhost:8000\/api\/v1\/zarr\//);
            if (url.endsWith('/.zarray')) return new Response(JSON.stringify({
                zarr_format: 2, shape: [2, 2], chunks: [2, 2], dtype: '<i2',
                compressor: null, filters: null, fill_value: -32768, order: 'C',
            }));
            if (url.endsWith('/.zattrs')) return new Response(JSON.stringify({
                scale_factor: 0.1, add_offset: 2, units: 'degree_Celsius',
            }));
            return new Response(new Uint8Array(values.buffer), {headers: {'cf-cache-status': 'HIT', age: '24'}});
        }));
        const result = await fetchZarrForecastFields('TEST_PACKED_FALLBACK', cycle, 1,
            ['height'], {}, {apglGrid: grid, cacheResult: false, zarrTransportOrigin: 'http://localhost:8000'});
        expect([...result.fields.height.data]).toEqual([...new Float16Array([14.3, NaN, -0.5, 2])]);
        const event = getDiagnosticEvents().find(event => event.type === 'zarr-frame-ready');
        expect(event.mainThreadRequests.find(request => request.isChunk)).toMatchObject({
            cfCacheStatus: 'HIT', ageSeconds: 24, backendHeadersReplayed: true,
        });
    });

});
