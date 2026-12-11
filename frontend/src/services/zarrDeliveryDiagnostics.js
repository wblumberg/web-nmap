import {isZarrMetadataUrl, wasZarrMetadataCacheHit} from './zarrMetadataCache.js';

const CDN_REUSE = new Set(['HIT', 'STALE', 'UPDATING', 'REVALIDATED']);

export function captureZarrResponse(metric, response) {
    const age = response.headers.get('age');
    Object.assign(metric, {
        cfCacheStatus: response.headers.get('cf-cache-status')?.trim().toUpperCase() || null,
        ageSeconds: age != null && /^\d+$/.test(age.trim()) ? Number(age) : null,
        serverTiming: response.headers.get('server-timing'),
        backendRequestId: response.headers.get('x-webnmap-request-id'),
        metadataCacheHit: wasZarrMetadataCacheHit(response),
        browserCacheHit: null,
        resourceTiming: null,
    });
    classifyDelivery(metric);
}

function classifyDelivery(metric) {
    metric.cacheSource = metric.indexedDbHit ? 'indexeddb'
        : metric.metadataCacheHit ? 'metadata-memory'
        : metric.browserCacheHit ? 'browser-cache'
        : metric.resourceTiming?.transferSize > 0
            ? (['HIT', 'STALE', 'UPDATING'].includes(metric.cfCacheStatus) ? 'cloudflare-cache' : 'network')
            : 'unknown';
    // These headers may be replayed by any cache. A missing resource timing
    // entry is not evidence that a new request reached the backend.
    metric.backendHeadersReplayed = metric.indexedDbHit || metric.metadataCacheHit ||
        metric.browserCacheHit === true || CDN_REUSE.has(metric.cfCacheStatus) ? true : null;
}

export function completeZarrResponse(metric, url, started, timing = globalThis.performance) {
    if (!metric.indexedDbHit && !metric.metadataCacheHit) {
        const entry = timing?.getEntriesByName?.(url, 'resource')?.filter(item =>
            item.initiatorType === 'fetch' && item.startTime >= started - 1 && item.responseEnd >= started,
        ).at(-1);
        if (entry) {
            const timestamps = Object.fromEntries(['startTime', 'fetchStart', 'domainLookupStart', 'domainLookupEnd',
                'connectStart', 'secureConnectionStart', 'connectEnd', 'requestStart', 'responseStart', 'responseEnd', 'duration']
                .map(name => [name, Number.isFinite(entry[name]) ? entry[name] : null]));
            const detailed = entry.requestStart > 0 && entry.responseStart > 0;
            const elapsed = (end, start) => detailed && Number.isFinite(entry[end]) && Number.isFinite(entry[start]) &&
                entry[end] >= entry[start] ? entry[end] - entry[start] : null;
            metric.resourceTiming = {
                ...timestamps, timeOrigin: timing.timeOrigin ?? null,
                timingVisibility: detailed ? 'detailed' : 'restricted-or-unavailable',
                transferSize: entry.transferSize, encodedBodySize: entry.encodedBodySize,
                decodedBodySize: entry.decodedBodySize, nextHopProtocol: entry.nextHopProtocol,
                deliveryType: entry.deliveryType || null,
                phases: {
                    beforeRequestMs: elapsed('requestStart', 'startTime'),
                    dnsMs: elapsed('domainLookupEnd', 'domainLookupStart'),
                    connectionMs: elapsed('connectEnd', 'connectStart'),
                    tlsMs: entry.secureConnectionStart > 0 ? elapsed('connectEnd', 'secureConnectionStart') : null,
                    requestToFirstByteMs: elapsed('responseStart', 'requestStart'),
                    downloadMs: elapsed('responseEnd', 'responseStart'),
                },
            };
            // Cross-origin responses without Timing-Allow-Origin also report
            // zero transfer size; a nonzero body or explicit cache flag is needed.
            metric.browserCacheHit = entry.deliveryType === 'cache' ||
                (entry.transferSize === 0 && entry.decodedBodySize > 0) ? true
                : entry.transferSize > 0 ? false : null;
        }
    }
    classifyDelivery(metric);
}

/** Instrument main-thread Zarr fetches; the worker additionally persists chunks. */
export function instrumentZarrFetch(fetcher, requests) {
    return async request => {
        const started = performance.now();
        const response = await fetcher(request);
        const metric = {
            path: new URL(request.url).pathname, origin: new URL(request.url).origin,
            isChunk: !isZarrMetadataUrl(request.url), status: response.status,
            headersMs: performance.now() - started, durationMs: performance.now() - started,
            responseBytes: Number(response.headers.get('content-length')) || null,
            contentEncoding: response.headers.get('content-encoding') || 'identity', indexedDbHit: false,
        };
        captureZarrResponse(metric, response);
        requests.push(metric);
        return new Proxy(response, {get(target, property) {
            if (property === 'arrayBuffer') return async () => {
                const bodyStarted = performance.now();
                try {
                    const bytes = await target.arrayBuffer();
                    metric.responseBytes = bytes.byteLength;
                    return bytes;
                } finally {
                    metric.bodyMs = performance.now() - bodyStarted;
                    metric.totalMs = performance.now() - started;
                    completeZarrResponse(metric, request.url, started);
                }
            };
            const value = Reflect.get(target, property, target);
            return typeof value === 'function' ? value.bind(target) : value;
        }});
    };
}

export function zarrDeliveryRequests(events) {
    return events.flatMap(event => [...(event.workerRequests || []), ...(event.mainThreadRequests || [])]
        .map(request => withZarrRequestContext(request, event)));
}

export function withZarrRequestContext(request, event) {
    let relative = (request.path?.split('/') ?? []).slice(6);
    if (relative[0] === 'fhr') relative = relative.slice(2);
    const field = request.isBundle || relative.length < 2 ? null : relative.slice(0, -1).join('/');
    return {...request, source: event.source, frameKey: event.frameKey ?? event.key,
        field, levelGroup: null};
}

export function summarizeZarrDelivery(requests) {
    const summary = {observations: requests.length, cacheSources: {}, cfCacheStatuses: {},
        responseBytes: 0, measuredTransferBytes: 0, resourceTimingCount: 0, ageSeconds: {minimum: null, maximum: null}};
    for (const request of requests) {
        const source = request.cacheSource || 'unknown';
        summary.cacheSources[source] = (summary.cacheSources[source] || 0) + 1;
        const status = request.cfCacheStatus || 'unavailable';
        summary.cfCacheStatuses[status] = (summary.cfCacheStatuses[status] || 0) + 1;
        summary.responseBytes += request.responseBytes || 0;
        if (request.resourceTiming?.transferSize != null) {
            summary.resourceTimingCount++;
            summary.measuredTransferBytes += request.resourceTiming.transferSize;
        }
        if (request.ageSeconds != null) {
            summary.ageSeconds.minimum = Math.min(summary.ageSeconds.minimum ?? Infinity, request.ageSeconds);
            summary.ageSeconds.maximum = Math.max(summary.ageSeconds.maximum ?? 0, request.ageSeconds);
        }
    }
    return summary;
}
