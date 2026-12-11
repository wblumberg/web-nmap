import {afterEach, describe, expect, it, vi} from 'vitest';
import fixture from './fixtures/rrfs-frame-bundle-v1.json';
import packed from './fixtures/model-packed-v1.json';
import {Float16Array} from '../services/decoding/float16.js';
import {parseFrameBundle} from '../services/decoding/frameBundle.js';
import {forecastFrameBundleOptions} from '../services/frameBundleOptions.js';
import {normalizeZarrTransportOrigin} from '../services/zarrTransportOrigin.js';

const bytes = () => Uint8Array.from(Buffer.from(fixture.bundleBase64, 'base64'));
const expected = {sourceId: fixture.sourceId, cycle: fixture.cycle, fhr: fixture.fhr, variables: fixture.variables};
const baseUrl = `http://localhost/api/v1/zarr/${fixture.sourceId}/${fixture.cycle}/fhr/${fixture.fhr}`;

function changedHeader(change) {
    const original = bytes();
    const size = new DataView(original.buffer).getUint32(4, true);
    const header = JSON.parse(new TextDecoder().decode(original.subarray(8, 8 + size)));
    change(header);
    const encoded = new TextEncoder().encode(JSON.stringify(header));
    const output = new Uint8Array(8 + encoded.length + original.length - 8 - size);
    output.set(original.subarray(0, 4));
    new DataView(output.buffer).setUint32(4, encoded.length, true);
    output.set(encoded, 8);
    output.set(original.subarray(8 + size), 8 + encoded.length);
    return output.buffer;
}

afterEach(() => {vi.unstubAllGlobals(); vi.resetModules();});

describe('backend-produced frame envelope', () => {
    it('exposes unchanged chunks and virtual metadata as an in-memory Zarr store', async () => {
        const result = parseFrameBundle(bytes().buffer, expected);
        expect(result.info).toMatchObject({version: 1, fieldCount: 5, logicalChunkCount: 5, responseBytes: bytes().length});
        expect(result.info.payloadBytes + result.info.envelopeBytes).toBe(bytes().length);
        for (const field of packed.fields) {
            const chunk = await result.store.get(`/${field.name}/0.0`);
            expect(chunk).toEqual(Uint8Array.from(Buffer.from(field.chunkBase64, 'base64')));
            // A codec may mutate its input; the next get must still return original bytes.
            chunk.fill(0);
            expect(await result.store.get(`/${field.name}/0.0`)).not.toEqual(chunk);
            const attrs = JSON.parse(new TextDecoder().decode(await result.store.get(`/${field.name}/.zattrs`)));
            expect(attrs).toEqual(field.attrs);
        }
        expect(await result.store.get('/missing')).toBeUndefined();
    });

    it.each([
        ['wrong version', h => h.version = 2],
        ['wrong source', h => h.sourceId = 'SPC_REFS'],
        ['wrong cycle', h => h.cycle = '2026111301'],
        ['wrong hour', h => h.fhr = 2],
        ['missing field', h => h.fields.pop()],
        ['duplicate field', h => h.fields[1].name = h.fields[0].name],
        ['wrong order', h => h.fields.reverse()],
        ['unsafe name', h => h.fields[0].name = '../time'],
        ['overlap', h => h.fields[1].offset = 0],
        ['gap', h => h.fields[0].offset = 1],
        ['truncated payload', h => h.fields[0].length = h.payloadBytes + 1],
        ['unused payload', h => h.fields[4].length--],
        ['wrong payload size', h => h.payloadBytes++],
        ['tiled spatial array', h => h.fields[0].metadata.chunks = [1, 2]],
        ['wrong rank', h => h.fields[0].metadata.shape = [1, 2, 2]],
    ])('rejects %s', (_, change) => {
        expect(() => parseFrameBundle(changedHeader(change), expected)).toThrow();
    });

    it('rejects invalid magic and oversized or truncated headers before decoding', () => {
        const badMagic = bytes(); badMagic[0] = 0;
        expect(() => parseFrameBundle(badMagic.buffer, expected)).toThrow('magic');
        const tooLarge = bytes(); new DataView(tooLarge.buffer).setUint32(4, 1024 * 1024 + 1, true);
        expect(() => parseFrameBundle(tooLarge.buffer, expected)).toThrow('header length');
        expect(() => parseFrameBundle(bytes().buffer.slice(0, 10), expected)).toThrow('header length');
    });
});

async function runWorker(bundleStatus = 200, body = bytes(), requestOverrides = {}) {
    const postMessage = vi.fn();
    vi.stubGlobal('self', {postMessage});
    const fetcher = vi.fn(async request => {
        const url = new URL(request.url);
        expect(url.origin).toBe(new URL(requestOverrides.baseUrl ?? baseUrl).origin);
        if (url.pathname.includes('/frame/')) {
            expect(url.searchParams.get('variables')).toBe(fixture.variables.join(','));
            return new Response(body, {status: bundleStatus, headers: {'server-timing': 'bundle-read;dur=0.1',
                'cf-cache-status': 'HIT', age: '24', 'x-webnmap-request-id': 'bundle-original'}});
        }
        if (url.pathname.endsWith('/zarr.json')) return new Response(null, {status: 404});
        const field = packed.fields.find(f => url.pathname.includes('/' + f.name + '/'));
        if (!field) throw Error(`Unexpected request ${url}`);
        if (url.pathname.endsWith('/.zarray')) return new Response(JSON.stringify(field.metadata));
        if (url.pathname.endsWith('/.zattrs')) return new Response(JSON.stringify(field.attrs));
        return new Response(Uint8Array.from(Buffer.from(field.chunkBase64, 'base64')));
    });
    vi.stubGlobal('fetch', fetcher);
    await import('../workers/zarrDecode.worker.js');
    await self.onmessage({data: {id: 1, request: {baseUrl, frameBundles: true, preserveNativeDtype: true,
        variables: fixture.variables.map(name => ({name, zarrName: name})), ...requestOverrides}}});
    return {response: postMessage.mock.calls[0][0], fetcher};
}

function expectPhysicalFields(result) {
    expect(result.fields).toHaveLength(5);
    for (const stored of packed.fields) {
        const field = result.fields.find(f => f.name === stored.name);
        const actual = new Float16Array(field.buffer);
        const expected = new Float16Array(stored.expectedPhysical.map(v => v === null ? NaN : v));
        expect(new Uint16Array(actual.buffer)).toEqual(new Uint16Array(expected.buffer));
        expect(Number.isNaN(actual[2])).toBe(true);
    }
}

describe('real worker and Zarrita codecs', () => {
    it('fetches one bundle from the direct backend origin with identical physical values', async () => {
        const directUrl = baseUrl.replace('http://localhost', 'http://localhost:8000');
        const {response, fetcher} = await runWorker(200, bytes(), {baseUrl: directUrl});
        expect(response.error).toBeUndefined();
        expectPhysicalFields(response.result);
        expect(fetcher).toHaveBeenCalledTimes(1);
        expect(response.result.requests[0]).toMatchObject({origin: 'http://localhost:8000', isBundle: true});
    });

    it('keeps unsupported-bundle fallback chunks on the direct backend origin', async () => {
        const directUrl = baseUrl.replace('http://localhost', 'http://localhost:8000');
        const {response} = await runWorker(501, '{}', {baseUrl: directUrl});
        expect(response.error).toBeUndefined();
        expectPhysicalFields(response.result);
        expect(response.result.bundleFallback.status).toBe(501);
        expect(response.result.requests.every(r => r.origin === 'http://localhost:8000')).toBe(true);
        expect(response.result.requests.filter(r => r.isChunk && !r.isBundle)).toHaveLength(5);
    });

    it('decodes five packed fields identically with one HTTP request and no metadata requests', async () => {
        const {response, fetcher} = await runWorker();
        expect(response.error).toBeUndefined();
        expect(fetcher).toHaveBeenCalledTimes(1);
        expectPhysicalFields(response.result);
        expect(response.result.deliveryMode).toBe('frame-bundle');
        expect(response.result.requests).toHaveLength(1);
        const metric = response.result.requests[0];
        expect(metric).toMatchObject({isChunk: true, isBundle: true, responseBytes: bytes().length, status: 200});
        expect(metric).toMatchObject({cfCacheStatus: 'HIT', ageSeconds: 24,
            backendRequestId: 'bundle-original', backendHeadersReplayed: true});
        expect(metric.chunkPayloadBytes).toBe(response.result.bundle.payloadBytes);
        expect(response.result.bundle).toMatchObject({fieldCount: 5, logicalChunkCount: 5, serverTiming: 'bundle-read;dur=0.1'});
        for (const key of ['fetchMs', 'unpackMs', 'decodeMs']) expect(response.result.bundle[key]).toBeGreaterThanOrEqual(0);
        for (const f of response.result.fields) {
            expect(f.timing).toMatchObject({chunkRequestCount: 0, bundleChunkCount: 1});
            expect(f.timing.postBundleBodyMs).toBeGreaterThanOrEqual(0);
        }
    });

    it.each([404, 405, 501])('falls back to unchanged individual chunks on HTTP %s', async status => {
        const {response, fetcher} = await runWorker(status, '{}');
        expect(response.error).toBeUndefined();
        expectPhysicalFields(response.result);
        expect(response.result).toMatchObject({deliveryMode: 'individual-chunks', bundle: null, bundleFallback: {status}});
        expect(fetcher.mock.calls.filter(([request]) => request.url.includes('/frame/'))).toHaveLength(1);
        expect(response.result.requests.filter(r => r.isBundle)).toHaveLength(1);
        expect(response.result.requests.filter(r => r.isChunk && !r.isBundle)).toHaveLength(5);
    });

    it.each([['wrong frame', 200, changedHeader(h => h.fhr = 2)], ['server failure', 500, '{}']])(
        'reports %s without silently re-downloading fields', async (_, status, body) => {
            const {response, fetcher} = await runWorker(status, body);
            expect(response.error).toBeTruthy();
            expect(response.noFallback).toBe(true);
            expect(fetcher).toHaveBeenCalledTimes(1);
            expect(response.requests).toHaveLength(1);
        });
});

describe('frame delivery experiment scope', () => {
    const product = 'dynamical_suite_upper_air_500hpa_grid';
    it('enables only RRFS 500 mb by default with a separate A/B switch', () => {
        const storage = {getItem: key => key === 'webnmap.rendererOptimizations' ? 'off' : null};
        expect(forecastFrameBundleOptions('DYNAMICAL_RRFS', product, storage).frameBundles).toBe(true);
        expect(forecastFrameBundleOptions('DYNAMICAL_RRFS84', product, storage).frameBundles).toBe(true);
        expect(forecastFrameBundleOptions('SPC_REFS', product, storage).frameBundles).toBe(false);
        expect(forecastFrameBundleOptions('DYNAMICAL_HRRR', product, storage).frameBundles).toBe(false);
        expect(forecastFrameBundleOptions('DYNAMICAL_RRFS', '700hpa', storage).frameBundles).toBe(false);
        expect(forecastFrameBundleOptions('DYNAMICAL_RRFS', product, {getItem: () => 'off'}).frameBundles).toBe(false);
    });
    it('enables direct delivery only for RRFS 500 mb, independently of bundling', () => {
        const storage = {getItem: key => ({'webnmap.zarrFrameBundles': 'off',
            'webnmap.zarrDirectOrigin': ' http://localhost:8000/ '})[key] ?? null};
        expect(forecastFrameBundleOptions('DYNAMICAL_RRFS', product, storage, 'http://localhost:5173'))
            .toEqual({frameBundles: false, zarrTransportOrigin: 'http://localhost:8000'});
        expect(forecastFrameBundleOptions('SPC_REFS', product, storage)).toEqual({frameBundles: false});
        expect(forecastFrameBundleOptions('DYNAMICAL_RRFS', '700hpa', storage)).toEqual({frameBundles: false});
        expect(forecastFrameBundleOptions('DYNAMICAL_RRFS', product, {getItem: () => null}))
            .toEqual({frameBundles: true});
    });
    it.each(['http://localhost:8000/api', 'http://user:secret@localhost:8000', 'http://localhost:8000?x=1',
        'http://localhost:8000#api', 'localhost:8000', '/api', 'file:///tmp', 'javascript:alert(1)'])(
        'rejects invalid direct origins: %s', value => {
            expect(() => normalizeZarrTransportOrigin(value, 'http://localhost:5173')).toThrow('HTTP(S) origin');
        });
    it('rejects insecure endpoints from an HTTPS frontend', () => {
        expect(() => normalizeZarrTransportOrigin('http://localhost:8000', 'https://webnmap.example')).toThrow('HTTPS');
        expect(normalizeZarrTransportOrigin('https://api.example/', 'https://webnmap.example')).toBe('https://api.example');
        expect(normalizeZarrTransportOrigin('off')).toBeNull();
    });
});
