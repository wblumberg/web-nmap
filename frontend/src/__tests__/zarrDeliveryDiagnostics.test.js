import {describe, expect, it} from 'vitest';
import {captureZarrResponse, completeZarrResponse, instrumentZarrFetch,
    summarizeZarrDelivery, zarrDeliveryRequests} from '../services/zarrDeliveryDiagnostics.js';
import {createZarrMetadataFetch} from '../services/zarrMetadataCache.js';

const url = 'https://caelumforge.org/api/v1/zarr/HRRR/2026112912/fhr/6/dewpoint/0.0';
const response = () => new Response('chunk', {headers: {'cf-cache-status': 'HIT', age: '24',
    'x-webnmap-request-id': 'original-request', 'server-timing': 'app;dur=4.089'}});
const timing = entry => ({getEntriesByName: () => [{initiatorType: 'fetch', startTime: 10,
    responseEnd: 15, transferSize: 305, encodedBodySize: 5, decodedBodySize: 5,
    nextHopProtocol: 'h3', ...entry}]});

describe('Zarr delivery diagnostics', () => {
    it('records browser phase timestamps and durations without calling TTFB server time', () => {
        const metric = {};
        captureZarrResponse(metric, response());
        const clock = timing({fetchStart: 10, domainLookupStart: 11, domainLookupEnd: 12,
            connectStart: 12, secureConnectionStart: 13, connectEnd: 14,
            requestStart: 16, responseStart: 26, responseEnd: 30, duration: 20});
        clock.timeOrigin = 1000;
        completeZarrResponse(metric, url, 10, clock);
        expect(metric.resourceTiming).toMatchObject({timeOrigin: 1000, startTime: 10,
            connectStart: 12, requestStart: 16, responseStart: 26, responseEnd: 30,
            timingVisibility: 'detailed', phases: {beforeRequestMs: 6, dnsMs: 1,
                connectionMs: 2, tlsMs: 1, requestToFirstByteMs: 10, downloadMs: 4}});
    });

    it('leaves protected phases unknown and reports measured connection reuse as zero', () => {
        const metric = {};
        captureZarrResponse(metric, response());
        completeZarrResponse(metric, url, 10, timing({requestStart: 0, responseStart: 0}));
        expect(Object.values(metric.resourceTiming.phases).every(value => value === null)).toBe(true);
        completeZarrResponse(metric, url, 10, timing({requestStart: 11, responseStart: 14,
            connectStart: 10, connectEnd: 10, secureConnectionStart: 0}));
        expect(metric.resourceTiming.phases).toMatchObject({connectionMs: 0, tlsMs: null, requestToFirstByteMs: 3});
    });

    it('correlates native, virtual and shared metadata requests to their frame and field', () => {
        const requests = zarrDeliveryRequests([{source: 'HRRR', key: '2026112912/f6', workerRequests: [
            {path: new URL(url).pathname}, {path: new URL(url.replace('dewpoint/0.0', '.zmetadata')).pathname},
            {path: '/api/v1/zarr/HRRR/2026112912/fhr/6/.zattrs'},
        ]}, {source: 'SFCOA', key: 'revision', mainThreadRequests: [
            {path: '/api/v1/zarr/SFCOA/revision/ml_cape/.zarray'},
        ]}]);
        expect(requests.map(({field}) => field)).toEqual(['dewpoint', null, null, 'ml_cape']);
        expect(requests[0]).toMatchObject({source: 'HRRR', frameKey: '2026112912/f6', levelGroup: null});
    });
    it('records Cloudflare headers and identifies a measured CDN delivery', () => {
        const metric = {};
        captureZarrResponse(metric, response());
        completeZarrResponse(metric, url, 10, timing());
        expect(metric).toMatchObject({cfCacheStatus: 'HIT', ageSeconds: 24,
            backendRequestId: 'original-request', serverTiming: 'app;dur=4.089',
            backendHeadersReplayed: true, cacheSource: 'cloudflare-cache', browserCacheHit: false,
            resourceTiming: {transferSize: 305, nextHopProtocol: 'h3'}});
    });

    it('distinguishes browser reuse of a prior HIT or MISS from a new CDN request', () => {
        for (const status of ['HIT', 'MISS']) {
            const metric = {};
            captureZarrResponse(metric, new Response('chunk', {headers: {'cf-cache-status': status}}));
            completeZarrResponse(metric, url, 10, timing({transferSize: 0}));
            expect(metric).toMatchObject({cfCacheStatus: status, cacheSource: 'browser-cache',
                browserCacheHit: true, backendHeadersReplayed: true});
        }
    });

    it('does not infer a network hit from headers alone or zeroed cross-origin timing', () => {
        for (const performance of [{}, timing({transferSize: 0, encodedBodySize: 0, decodedBodySize: 0})]) {
            const metric = {};
            captureZarrResponse(metric, response());
            completeZarrResponse(metric, url, 10, performance);
            expect(metric).toMatchObject({cfCacheStatus: 'HIT', cacheSource: 'unknown', browserCacheHit: null});
        }
    });

    it('ignores old resource timings for the same URL', () => {
        const metric = {};
        captureZarrResponse(metric, response());
        completeZarrResponse(metric, url, 20, timing());
        expect(metric.resourceTiming).toBeNull();
        expect(metric.cacheSource).toBe('unknown');
    });

    it('keeps missing and invalid Age values unknown, including on a local API', () => {
        for (const age of [null, '', '-1', 'invalid']) {
            const metric = {};
            captureZarrResponse(metric, new Response(null, {headers: age == null ? {} : {age}}));
            expect(metric).toMatchObject({ageSeconds: null, cfCacheStatus: null, backendHeadersReplayed: null});
        }
        const metric = {}; captureZarrResponse(metric, new Response(null, {headers: {age: '0'}}));
        expect(metric.ageSeconds).toBe(0);
    });

    it('instruments main-thread metadata reuse without counting it as another network fetch', async () => {
        const requests = [];
        let calls = 0;
        const cachedFetch = createZarrMetadataFetch({fetcher: async () => {calls++; return response();}});
        const fetcher = instrumentZarrFetch(cachedFetch, requests);
        for (const hour of ['0.25', '0.5']) {
            const request = new Request(url.replace('/6/', `/${hour}/`).replace('/0.0', '/.zarray'));
            await (await fetcher(request)).arrayBuffer();
        }
        expect(calls).toBe(1);
        expect(requests[1]).toMatchObject({cfCacheStatus: 'HIT', ageSeconds: 24,
            metadataCacheHit: true, cacheSource: 'metadata-memory', backendHeadersReplayed: true, responseBytes: 5});
        expect(requests[1].resourceTiming).toBeNull();
    });

    it('summarizes observations separately from measured transferred bytes', () => {
        const summary = summarizeZarrDelivery([
            {cfCacheStatus: 'HIT', ageSeconds: 24, cacheSource: 'cloudflare-cache', responseBytes: 5,
                resourceTiming: {transferSize: 305}},
            {cfCacheStatus: 'HIT', ageSeconds: 24, cacheSource: 'browser-cache', responseBytes: 5,
                resourceTiming: {transferSize: 0}},
            {cfCacheStatus: 'HIT', ageSeconds: 24, cacheSource: 'metadata-memory', responseBytes: 5},
            {cacheSource: 'indexeddb', responseBytes: 5}, {responseBytes: 5},
        ]);
        expect(summary).toMatchObject({observations: 5, responseBytes: 25, measuredTransferBytes: 305,
            resourceTimingCount: 2, cfCacheStatuses: {HIT: 3, unavailable: 2},
            cacheSources: {'cloudflare-cache': 1, 'browser-cache': 1, 'metadata-memory': 1, indexeddb: 1, unknown: 1},
            ageSeconds: {minimum: 24, maximum: 24}});
    });
});
