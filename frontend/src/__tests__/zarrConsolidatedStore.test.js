import {afterEach, describe, expect, it, vi} from 'vitest';
import {FetchStore, get, open, root} from 'zarrita';
import {openZarrMetadataStore} from '../services/zarrConsolidatedStore.js';
import {createZarrMetadataFetch} from '../services/zarrMetadataCache.js';

vi.mock('autumnplot-gl', () => ({RawScalarField: class {
    constructor(grid, data) {Object.assign(this, {grid, data});}
}}));

const baseUrl = 'http://localhost/api/v1/zarr/SPC_SFCOA_HRRR/20261129_1200_final_0123456789abcdef';
const metadata = Object.fromEntries(['ml_cape', 'ml_cinh'].flatMap(name => [
    [`${name}/.zarray`, {zarr_format: 2, shape: [2, 2], chunks: [2, 2], dtype: '<i2',
        fill_value: -1, compressor: null, filters: null, order: 'C'}],
    [`${name}/.zattrs`, {units: 'J kg-1'}],
]));
const index = {zarr_consolidated_format: 1, metadata: {'.zgroup': {zarr_format: 2}, '.zattrs': {}, ...metadata}};

afterEach(() => {vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.resetModules();});

function fetcher(indexResponse = () => new Response(JSON.stringify(index))) {
    return vi.fn(async request => {
        const path = new URL(request.url).pathname;
        if (path.endsWith('/.zmetadata')) return indexResponse();
        if (path.endsWith('/zarr.json')) return new Response(null, {status: 404});
        const key = path.slice(new URL(baseUrl).pathname.length + 1);
        if (metadata[key]) return new Response(JSON.stringify(metadata[key]));
        if (path.endsWith('/0.0')) return new Response(new Int16Array([10, 20, 30, 40]));
        throw Error(`Unexpected request ${request.url}`);
    });
}

async function readFields(store) {
    return Promise.all(['ml_cape', 'ml_cinh'].map(async name => {
        const array = await open(root(store).resolve(name), {kind: 'array'});
        const result = await get(array, [null, null]);
        return [...result.data];
    }));
}

describe('native consolidated Zarr delivery', () => {
    it('opens two fields with one index and two unchanged chunks', async () => {
        const fetch = fetcher();
        const metadataStore = await openZarrMetadataStore(new FetchStore(baseUrl, {fetch}), baseUrl);
        expect(metadataStore.metadataMode).toBe('consolidated');
        expect(await readFields(metadataStore.store)).toEqual([[10, 20, 30, 40], [10, 20, 30, 40]]);
        expect(fetch.mock.calls.map(([request]) => request.url.slice(baseUrl.length)))
            .toEqual(['/.zmetadata', '/ml_cape/0.0', '/ml_cinh/0.0']);
    });

    it.each([404, 500])('falls back to individual metadata when the optional index returns %s', async status => {
        const fetch = fetcher(() => new Response(null, {status}));
        const metadataStore = await openZarrMetadataStore(new FetchStore(baseUrl, {fetch}), baseUrl);
        expect(metadataStore.metadataMode).toBe('individual-fallback');
        expect(await readFields(metadataStore.store)).toEqual([[10, 20, 30, 40], [10, 20, 30, 40]]);
        expect(fetch.mock.calls.filter(([request]) => request.url.endsWith('/.zmetadata'))).toHaveLength(1);
    });

    it('does not retain a malformed index when a later load can retry', async () => {
        let ready = false;
        const fetch = fetcher(() => new Response(ready ? JSON.stringify(index) : 'not json'));
        const raw = new FetchStore(baseUrl, {fetch: createZarrMetadataFetch({fetcher: fetch})});
        expect((await openZarrMetadataStore(raw, baseUrl)).metadataMode).toBe('individual-fallback');
        ready = true;
        expect((await openZarrMetadataStore(raw, baseUrl)).metadataMode).toBe('consolidated');
    });

    it('keeps virtual forecast-hour stores on their synthesized metadata path', async () => {
        const fetch = vi.fn();
        const url = 'http://localhost/api/v1/zarr/RRFS/2026112912/fhr/0.25';
        const raw = new FetchStore(url, {fetch});
        expect(await openZarrMetadataStore(raw, url)).toMatchObject({store: raw,
            metadataMode: 'individual-virtual', metadataLoadMs: 0});
        expect(fetch).not.toHaveBeenCalled();
    });

    it('uses one shared consolidated store in the real decode worker and reports the HTTP count', async () => {
        const fetch = fetcher();
        vi.stubGlobal('fetch', fetch);
        const postMessage = vi.fn(); vi.stubGlobal('self', {postMessage});
        await import('../workers/zarrDecode.worker.js');
        await self.onmessage({data: {id: 1, request: {baseUrl, preserveNativeDtype: true,
            variables: ['ml_cape', 'ml_cinh'].map(name => ({name, zarrName: name}))}}});
        const reply = postMessage.mock.calls[0][0];
        expect(reply.error).toBeUndefined();
        expect(reply.result.metadataMode).toBe('consolidated');
        expect(reply.result.requests).toHaveLength(3);
        expect(reply.result.requests.filter(request => request.isChunk)).toHaveLength(2);
        for (const field of reply.result.fields) {
            expect([...new Int16Array(field.buffer)]).toEqual([10, 20, 30, 40]);
            expect(field.timing.chunkRequestCount).toBe(1);
        }
    });

    it('uses the index in the main-thread client and exposes metadata timing in diagnostics', async () => {
        const fetch = fetcher();
        vi.stubGlobal('fetch', fetch);
        vi.stubGlobal('window', {location: {origin: 'http://localhost'}});
        vi.spyOn(console, 'info').mockImplementation(() => {});
        const {fetchZarrFields} = await import('../services/api/zarrClient.js');
        const {clearDiagnosticEvents, getDiagnosticEvents} = await import('../services/mapDiagnostics.js');
        clearDiagnosticEvents();
        const key = baseUrl.split('/').at(-1);
        const result = await fetchZarrFields('SPC_SFCOA_HRRR', key, ['ml_cape', 'ml_cinh'], {},
            {apglGrid: {}, preserveNativeDtype: true, cacheResult: false});
        for (const field of Object.values(result.fields)) expect([...field.data]).toEqual([10, 20, 30, 40]);
        expect(Object.keys(result.fields)).toHaveLength(2);
        expect(fetch).toHaveBeenCalledTimes(3);
        expect(getDiagnosticEvents().find(event => event.type === 'zarr-frame-ready'))
            .toMatchObject({metadataMode: 'consolidated', metadataLoadMs: expect.any(Number),
                mainThreadRequests: expect.arrayContaining([expect.objectContaining({path: expect.stringContaining('/.zmetadata')})])});
    });
});
