import {backingBuffer} from './arrayBufferBytes.js';
import {summarizeZarrDelivery, zarrDeliveryRequests, withZarrRequestContext} from './zarrDeliveryDiagnostics.js';

// A full 85-frame loop emits ~700 decode, contour, collection and frame events.
// Retain the start of the load as well as its final renderer completions.
const MAX_EVENTS = 2000;
const MAX_LOAD_EVENTS = 5000;
const MAX_SNAPSHOTS = 600;
const BACKEND_INSTANCE_RETENTION_MS = 10 * 60 * 1000;
const events = [];
const loadEvents = [];
let capturingLoad = false;
let loadTraceTruncated = false;
const snapshots = [];
const backendSnapshots = [];
const backendInstanceSnapshots = [];
const backendRequests = [];
const latestBackendByInstance = new Map();
let backendPollStatus = {
    attempts: 0, successes: 0, failures: 0,
    lastAttemptAt: null, lastSuccessAt: null, lastErrorAt: null,
    lastError: null, backendInstanceId: null,
};
const listeners = new Set();
let snapshotProvider = () => ({});

export function estimateValueBytes(value, seen = new Set(), seenBuffers = new Set()) {
    if (value == null) return 0;
    if (typeof value === 'string') return value.length * 2;
    if (typeof value === 'number') return 8;
    if (typeof value === 'boolean') return 4;
    if (typeof value !== 'object' || seen.has(value)) return 0;
    seen.add(value);
    const buffer = backingBuffer(value);
    if (buffer) {
        if (seenBuffers.has(buffer)) return 0;
        seenBuffers.add(buffer);
        return buffer.byteLength;
    }
    let bytes = 0;
    if (value instanceof Map) {
        for (const [key, child] of value) {
            bytes += estimateValueBytes(key, seen, seenBuffers);
            bytes += estimateValueBytes(child, seen, seenBuffers);
        }
        return bytes;
    }
    if (value instanceof Set) {
        for (const child of value) bytes += estimateValueBytes(child, seen, seenBuffers);
        return bytes;
    }
    for (const [key, child] of Object.entries(value)) {
        if (key === 'grid' || key === 'map' || key === 'gl' || key === 'gl_elems') continue;
        bytes += key.length * 2 + estimateValueBytes(child, seen, seenBuffers);
    }
    return bytes;
}

export function recordDiagnostic(type, details = {}) {
    if (type === 'map-load-start') {
        loadEvents.length = 0; capturingLoad = true; loadTraceTruncated = false;
    }
    const event = {
        id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
        timestamp: new Date().toISOString(),
        type,
        phase: capturingLoad ? 'load' : 'interaction',
        ...details,
    };
    if (event.frameKey == null && event.key != null) event.frameKey = event.key;
    for (const list of ['workerRequests', 'mainThreadRequests']) {
        if (event[list]) event[list] = event[list].map(request => withZarrRequestContext(request, event));
    }
    events.push(event);
    if (events.length > MAX_EVENTS) events.splice(0, events.length - MAX_EVENTS);
    if (capturingLoad) {
        loadEvents.push(event);
        if (loadEvents.length > MAX_LOAD_EVENTS) {loadEvents.splice(1, 1); loadTraceTruncated = true;}
    }
    if (type === 'map-load-complete') capturingLoad = false;
    listeners.forEach(listener => listener(event));
    return event;
}

export function getDiagnosticEvents() { return events.slice(); }
export function clearDiagnosticEvents() {
    events.length = 0;
    loadEvents.length = 0; capturingLoad = false; loadTraceTruncated = false;
    listeners.forEach(listener => listener(null));
}
export function subscribeDiagnostics(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
}
export function setDiagnosticSnapshotProvider(provider) {
    snapshotProvider = typeof provider === 'function' ? provider : () => ({});
}
export function getDiagnosticSnapshot() {
    return {capturedAt: new Date().toISOString(), ...snapshotProvider()};
}

export function sampleDiagnosticSnapshot() {
    const snapshot = getDiagnosticSnapshot();
    snapshots.push(snapshot);
    if (snapshots.length > MAX_SNAPSHOTS) snapshots.splice(0, snapshots.length - MAX_SNAPSHOTS);
    return snapshot;
}

export function getDiagnosticSnapshots() { return snapshots.slice(); }
export function clearDiagnosticSnapshots() { snapshots.length = 0; }
export function getBackendDiagnosticSnapshots() { return backendSnapshots.slice(); }
export function getBackendInstanceSnapshots() { return backendInstanceSnapshots.slice(); }
export function getBackendDiagnosticRequests() { return backendRequests.slice(); }
export function getBackendDiagnosticPollStatus() { return {...backendPollStatus}; }
export function recordBackendDiagnosticPoll({ok, error = null, backendInstanceId = null} = {}) {
    const now = new Date().toISOString();
    backendPollStatus.attempts++;
    backendPollStatus.lastAttemptAt = now;
    if (ok) {
        backendPollStatus.successes++;
        backendPollStatus.lastSuccessAt = now;
        backendPollStatus.lastError = null;
        if (backendInstanceId) backendPollStatus.backendInstanceId = backendInstanceId;
    } else {
        backendPollStatus.failures++;
        backendPollStatus.lastErrorAt = now;
        backendPollStatus.lastError = error || 'Unknown backend diagnostics polling error';
    }
    return getBackendDiagnosticPollStatus();
}
export function recordBackendDiagnosticSnapshot(report) {
    if (!report || typeof report !== 'object') return null;
    const snapshot = {
        ...report,
        capturedAt: new Date(Number(report.captured_at) * 1000 || Date.now()).toISOString(),
    };
    const instanceId = report.instance_id || 'legacy';
    backendInstanceSnapshots.push(snapshot);
    if (backendInstanceSnapshots.length > 240) backendInstanceSnapshots.splice(0, backendInstanceSnapshots.length - 240);
    latestBackendByInstance.set(instanceId, snapshot);
    const known = new Set(backendRequests.map(request => `${request.backend_instance_id || 'legacy'}:${request.sequence}`));
    for (const request of report.requests || []) {
        const requestKey = `${instanceId}:${request.sequence}`;
        if (!known.has(requestKey)) backendRequests.push({...request, backend_instance_id: instanceId});
    }
    if (backendRequests.length > 1000) backendRequests.splice(0, backendRequests.length - 1000);

    // A process behind a multi-worker load balancer may not answer a polling
    // request for several minutes even though it is still healthy. Keep it for
    // the same ten-minute window as the frontend timeline to avoid process
    // counts and aggregate totals oscillating with load-balancer selection.
    const cutoffMs = Date.now() - BACKEND_INSTANCE_RETENTION_MS;
    const activeInstances = [...latestBackendByInstance.entries()]
        .filter(([, item]) => Date.parse(item.capturedAt) >= cutoffMs);
    for (const [id, item] of latestBackendByInstance) {
        if (Date.parse(item.capturedAt) < cutoffMs) latestBackendByInstance.delete(id);
    }
    const sum = getter => activeInstances.reduce((total, [, item]) => total + (Number(getter(item)) || 0), 0);
    const requestCount = sum(item => item.window?.request_count);
    const weightedLatency = requestCount ? activeInstances.reduce((total, [, item]) =>
        total + (Number(item.window?.latency_ms?.average) || 0) * (Number(item.window?.request_count) || 0), 0) / requestCount : null;
    const weightedTtfb = requestCount ? activeInstances.reduce((total, [, item]) =>
        total + (Number(item.window?.ttfb_ms?.average) || 0) * (Number(item.window?.request_count) || 0), 0) / requestCount : null;
    const maximum = getter => {
        const values = activeInstances.map(([, item]) => getter(item)).filter(value => value != null)
            .map(Number).filter(Number.isFinite);
        return values.length ? Math.max(...values) : null;
    };
    const endpoints = new Map();
    for (const [, item] of activeInstances) {
        for (const [endpoint, count] of item.window?.top_endpoints || []) {
            endpoints.set(endpoint, (endpoints.get(endpoint) || 0) + (Number(count) || 0));
        }
    }
    const aggregate = {
        capturedAt: new Date().toISOString(),
        captured_at: Date.now() / 1000,
        aggregated: true,
        instance_count: activeInstances.length,
        instance_ids: activeInstances.map(([id]) => id),
        active_requests: sum(item => item.active_requests),
        garbage_collection: {
            enabled_processes: sum(item => item.garbage_collection?.enabled ? 1 : 0),
            maximum_ms: maximum(item => item.garbage_collection?.maximum_ms),
            total_pause_ms: sum(item => item.garbage_collection?.total_pause_ms),
            recent: activeInstances.flatMap(([id, item]) => (item.garbage_collection?.recent || [])
                .map(collection => ({...collection, backend_instance_id: id})))
                .sort((a, b) => b.timestamp - a.timestamp).slice(0, 128),
        },
        event_loop: {
            sample_count: sum(item => item.event_loop?.sample_count),
            maximum_ms: maximum(item => item.event_loop?.maximum_ms),
            p95_ms: maximum(item => item.event_loop?.p95_ms),
            recent_stalls: activeInstances.flatMap(([id, item]) =>
                (item.event_loop?.recent_stalls || []).map(stall => ({...stall, backend_instance_id: id}))),
            stack_samples: activeInstances.flatMap(([id, item]) =>
                (item.event_loop?.stack_samples || []).map(sample => ({...sample, backend_instance_id: id})))
                .sort((a, b) => b.timestamp - a.timestamp).slice(0, 48),
        },
        inventory_snapshots: activeInstances.flatMap(([id, item]) =>
            (item.inventory_snapshots || []).map(snapshot => ({...snapshot, backend_instance_id: id}))),
        grid_metadata_cache: {
            entries: sum(item => item.grid_metadata_cache?.entries),
            hits: sum(item => item.grid_metadata_cache?.hits),
            misses: sum(item => item.grid_metadata_cache?.misses),
        },
        inventory_scans: {
            recent: activeInstances.flatMap(([id, item]) =>
                (item.inventory_scans?.recent || []).map(scan => ({...scan, backend_instance_id: id})))
                .sort((a, b) => b.duration_ms - a.duration_ms).slice(0, 30),
        },
        totals: {
            requests: sum(item => item.totals?.requests),
            errors: sum(item => item.totals?.errors),
            response_bytes: sum(item => item.totals?.response_bytes),
        },
        window: {
            capacity: sum(item => item.window?.capacity),
            request_count: requestCount,
            error_count: sum(item => item.window?.error_count),
            response_bytes: sum(item => item.window?.response_bytes),
            latency_ms: {
                average: weightedLatency,
                p50: maximum(item => item.window?.latency_ms?.p50),
                p95: maximum(item => item.window?.latency_ms?.p95),
                maximum: maximum(item => item.window?.latency_ms?.maximum),
            },
            ttfb_ms: {
                average: weightedTtfb,
                p95: maximum(item => item.window?.ttfb_ms?.p95),
            },
            top_endpoints: [...endpoints.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8),
            percentile_note: 'Aggregated percentiles are the maximum reported by any active backend process.',
        },
        grid_cache: {
            entries: sum(item => item.grid_cache?.entries),
            bytes: sum(item => item.grid_cache?.bytes),
            // Every backend worker owns an independent cache configured with
            // the same limit. Present max_bytes as the configured per-process
            // limit instead of making a four-worker deployment look like one
            // 2 GiB cache. Keep the theoretical aggregate ceiling explicit for
            // capacity planning without conflating it with cache configuration.
            max_bytes: maximum(item => item.grid_cache?.max_bytes),
            max_bytes_per_process: maximum(item => item.grid_cache?.max_bytes),
            aggregate_max_bytes: sum(item => item.grid_cache?.max_bytes),
            capacity_scope: 'per-process',
            process_count: activeInstances.length,
            hits: sum(item => item.grid_cache?.hits),
            misses: sum(item => item.grid_cache?.misses),
        },
    };
    backendSnapshots.push(aggregate);
    if (backendSnapshots.length > 120) backendSnapshots.splice(0, backendSnapshots.length - 120);
    return aggregate;
}
export function clearBackendDiagnostics() {
    backendSnapshots.length = 0;
    backendInstanceSnapshots.length = 0;
    backendRequests.length = 0;
    latestBackendByInstance.clear();
    backendPollStatus = {
        attempts: 0, successes: 0, failures: 0,
        lastAttemptAt: null, lastSuccessAt: null, lastErrorAt: null,
        lastError: null, backendInstanceId: null,
    };
}

function numericValues(path) {
    return snapshots.map(snapshot => path.split('.').reduce((value, key) => value?.[key], snapshot))
        .map(Number).filter(Number.isFinite);
}

function metricSummary(path) {
    const values = numericValues(path);
    if (!values.length) return null;
    return {
        first: values[0],
        latest: values.at(-1),
        minimum: Math.min(...values),
        maximum: Math.max(...values),
        change: values.at(-1) - values[0],
    };
}

export function getZarrDeliveryRequests() {
    const combined = [...new Map([...loadEvents, ...events].map(event => [event.id, event])).values()]
        .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    return zarrDeliveryRequests(combined);
}

/** Build a portable, versioned diagnostics report without mutating history. */
export function buildDiagnosticExport() {
    // Playback restoration emits new events. Preserve the most recent complete
    // load trace alongside bounded recent history so it cannot be pushed out.
    const events = [...new Map([...loadEvents, ...getDiagnosticEvents()].map(event => [event.id, event])).values()]
        .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    const durations = events.map(event => Number(event.durationMs)).filter(Number.isFinite).sort((a, b) => a - b);
    const eventTypeCounts = events.reduce((counts, event) => {
        counts[event.type] = (counts[event.type] || 0) + 1;
        return counts;
    }, {});
    const percentile = fraction => durations.length
        ? durations[Math.min(durations.length - 1, Math.floor((durations.length - 1) * fraction))]
        : null;
    return {
        schema: 'web-nmap-map-diagnostics',
        schemaVersion: 1,
        exportedAt: new Date().toISOString(),
        retention: {targetSnapshotIntervalMs: 1000, samplingPolicy: 'browser-idle', maximumSnapshots: MAX_SNAPSHOTS,
            maximumEvents: MAX_EVENTS, maximumPinnedLoadEvents: MAX_LOAD_EVENTS},
        latestLoad: {startedAt: loadEvents[0]?.timestamp ?? null,
            completedAt: loadEvents.at(-1)?.type === 'map-load-complete' ? loadEvents.at(-1).timestamp : null,
            eventCount: loadEvents.length, truncated: loadTraceTruncated},
        notes: {
            catalogTiming: 'catalog-request records header wait, body delivery, JSON parsing and available Resource Timing phases separately from Zarr requests. source-setup-stage covers grid-info (including local cache hits), grid-construction and time-matching before chunk streaming. Durations overlap with enclosing source-setup-complete and load events. Backend request IDs correlate only responses actually transferred; cached headers can be replayed.',
            backendScheduling: 'event_loop measures scheduling delay every 250ms per process. stack_samples retains up to 24 bounded Python stack captures per process while the heartbeat is overdue by 100ms (up to three samples per episode). A C extension holding the GIL can prevent sampling; sampling gaps and missing samples must not be interpreted as a healthy loop. No locals or source text are captured. inventory_snapshots reports shared full-source index reuse, validation age and refresh failures. inventory_scans reports actual scan duration and pool/source-lock waits. Dataset status reads shared indices and refreshes snapshots in the background. grid_metadata_cache counts off-loop descriptor reads and reuse. Watched raster indices apply ready-publication/removal events incrementally, with periodic full reconciliation. garbage_collection records process-lifetime collection counts and pause totals, retaining up to 64 collections of at least 10ms per process. started_at/timestamp bracket the collection; inventory identifies the allocating worker when known. Match those timestamps to loop stalls rather than comparing unrelated lifetime maxima.',
            requestPhases: 'Resource Timing timestamps are milliseconds from that execution context’s timeOrigin; worker and window origins can differ. Request-to-first-byte includes network, CDN and origin time, not just backend computation. Zero connection time can indicate reuse. Protected cross-origin detail and local application cache reads have unknown phases, not zero-cost network activity.',
            contourStages: 'contour-input-prepared records one shared range scan and optional smoothing per immutable field. contour-prepared carries frameKey, field, levelGroup and preparationId; skipped=true means no contour job was dispatched (jobId=null). Range checks apply to smoothed and unsmoothed fields and retain boundary levels. inputPreparationMs can include waiting for shared preparation and overlaps across level groups. queueMs waits for a pool slot; dispatchCopyMs measures synchronous postMessage serialization; dispatchToWorkerMs includes that copy plus delivery, worker startup and scheduling, so those two timings overlap. returnMs includes result transfer and main-thread scheduling. Epoch timestamps use performance.timeOrigin + performance.now(). unpackAndTransformMs runs on the main thread. contour-workers-warmed reports startup prewarming.',
            smoothingStages: 'smoothing-complete records executionThread, duration and actual backend. Shared contour smoothing is recorded once on contour-input-prepared and smoothing-complete; those events describe the same work and must not be summed. Its smoothingId follows the output field into contour events; levelGroup=null means the smoothed field is shared before contour level grouping. grid-diagnostics-prepared distinguishes javascript-float64 input smoothing from WASM derivative computation. fieldKind=derived-layer identifies a layer-derived field when source-field provenance is unavailable.',
            fieldCache: 'Decoded protobuf/JSON gridded fields only; Zarr-transport products are counted under zarrCache.',
            memory: 'Released references may not immediately reduce browser memory because garbage collection and GPU cleanup are asynchronous.',
            workerTiming: 'Request timings overlap across variables. postLastChunkBodyMs includes codec work and scheduling after the last body is read, not pure decompression time.',
            layerTiming: 'Layer setup timings are elapsed wall times and may overlap; they do not measure GPU execution time.',
            rendererReadiness: 'renderer-collection-ready records actual line/text collection completion, which may occur after map-load-complete. Use the last completion when measuring full loop readiness.',
            frameLookahead: 'forecast-stream-start reports preparationConcurrency. With two-frame lookahead, frame-added durations and layerSetupMs overlap across frames and cannot be summed as wall time. publicationWaitMs includes the ordered publication wait and commit.',
            componentPipeline: 'component-pipeline-start identifies the opt-in 500-mb path and its frame/fetch limits. component-field-ready, component-start and component-ready show independent progress across frames. component-frame-published includes time since admission. frame-added with componentPipeline=true measures final commit; earlier setup is in component-ready, not its layerSetupMs. zarr-frame-ready events describe single-field requests in this mode. Bundles are disabled.',
            rendererOptimizations: 'renderer-optimization-config records sharing, geometry-worker and GPU-cache settings. Line worker events separate queue, compute, transfer and GPU setup elapsed time. Visibility events identify background loading.',
            localFrameCache: 'cpuTypedArrayBytes includes decoded local-frame storage in addition to resident layers, deduplicated across both. GPU eviction retains this CPU data for restoration without downloading the frame again.',
            frameBundles: 'A frame-bundle HTTP response is counted once in workerRequests, with isBundle=true. responseBytes includes the envelope; chunkPayloadBytes counts unchanged compressed chunks. Per-field bundleChunkCount is logical, not another HTTP request. frameBundle separates fetch, unpack and decoding elapsed time.',
            consolidatedMetadata: 'Native Zarr stores first open .zmetadata once for all requested variables. metadataMode and metadataLoadMs identify consolidated loading or individual fallback. Virtual forecast-hour stores keep their existing synthesized metadata; frame bundles carry metadata inline. Index fetch time is included in worker/frame time and occurs before per-variable openMetadataMs.',
            zarrDelivery: 'workerRequests and mainThreadRequests include cfCacheStatus, ageSeconds, cacheSource, resourceTiming and backendHeadersReplayed. Cloudflare status and Age can be replayed by browser or metadata caches. Only resource timing with transferred bytes confirms a new HTTP exchange; unavailable or cross-origin-restricted timings remain unknown. Cached backend request IDs and Server-Timing describe the response that populated the cache, not a fresh backend call. No tiered-cache participation or origin-wide hit rate is inferred. Response bytes include local reuse; measuredTransferBytes covers only available Resource Timing samples.',
            directZarr: 'zarr-delivery-config and zarr-frame-ready record frontendOrigin, transportOrigin and frontendProxyBypassed. workerRequests.origin identifies the actual data endpoint, including unsupported-bundle fallback chunks. Catalog, diagnostics polling and worker/WASM assets still use the frontend origin. Direct connection errors do not fall back through its proxy.',
            loadTrace: 'Events with phase=load belong to the pinned load trace; interaction events include later playback restoration. Renderer readiness is awaited before map-load-complete on the updated path. Later playback collection events do not extend initial load time.',
        },
        summary: {
            zarrDelivery: summarizeZarrDelivery(zarrDeliveryRequests(events)),
            sampleCount: snapshots.length,
            eventCount: events.length,
            eventTypeCounts,
            totalReclaimedBytes: events.reduce((sum, event) => sum + (Number(event.reclaimedBytes) || 0), 0),
            latencyMs: durations.length ? {
                count: durations.length,
                average: durations.reduce((sum, value) => sum + value, 0) / durations.length,
                p50: percentile(0.5), p95: percentile(0.95), maximum: durations.at(-1),
            } : null,
            trends: {
                usedJSHeapBytes: metricSummary('browserMemory.usedJSHeapSize'),
                cpuTypedArrayBytes: metricSummary('cpuTypedArrayBytes'),
                gpuResourceCount: metricSummary('gpuResourceCount'),
                gpuResourceBytes: metricSummary('gpuResourceBytes'),
                cpuReleasedAfterUploadBytes: metricSummary('cpuReleasedAfterUploadBytes'),
                geometryRetainedBytes: metricSummary('geometry.retainedBytes'),
                geometrySharedBytes: metricSummary('geometry.sharedBytes'),
                fieldCacheBytes: metricSummary('caches.field.bytes'),
                zarrCacheBytes: metricSummary('caches.zarr.bytes'),
                pointCacheBytes: metricSummary('caches.point.bytes'),
                totalCacheBytes: metricSummary('totalCacheBytes'),
            },
        },
        currentSnapshot: getDiagnosticSnapshot(),
        snapshots: getDiagnosticSnapshots(),
        events,
        backend: {
            pollStatus: getBackendDiagnosticPollStatus(),
            snapshots: getBackendDiagnosticSnapshots(),
            instanceSnapshots: getBackendInstanceSnapshots(),
            requests: getBackendDiagnosticRequests(),
        },
    };
}
