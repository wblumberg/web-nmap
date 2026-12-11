import { FetchStore, open, get, root } from 'zarrita';
import {decodeFloat16Grid} from '../services/decoding/float16Grid.js';
import { decodePackedZarr } from '../services/decoding/packedZarr.js';
import {fetchFrameBundle, FrameBundleUnavailable} from '../services/decoding/frameBundle.js';
import {createZarrMetadataFetch, isZarrMetadataUrl} from '../services/zarrMetadataCache.js';
import {captureZarrResponse, completeZarrResponse} from '../services/zarrDeliveryDiagnostics.js';
import {openZarrMetadataStore} from '../services/zarrConsolidatedStore.js';

const fetchWithMetadataCache = createZarrMetadataFetch({maxEntries: 128});
const CHUNK_CACHE_DB = 'web-nmap-zarr-chunks-v1';
const CHUNK_CACHE_STORE = 'chunks';
const CHUNK_CACHE_META_STORE = 'chunkMeta';
const CHUNK_CACHE_STATE_STORE = 'state';
let chunkCacheDbPromise = null;

function openChunkCache() {
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    if (chunkCacheDbPromise) return chunkCacheDbPromise;
    chunkCacheDbPromise = new Promise(resolve => {
        const req = indexedDB.open(CHUNK_CACHE_DB, 2);
        req.onupgradeneeded = () => {
            const db = req.result;
            const chunks = db.objectStoreNames.contains(CHUNK_CACHE_STORE)
                ? req.transaction.objectStore(CHUNK_CACHE_STORE)
                : db.createObjectStore(CHUNK_CACHE_STORE, {keyPath: 'url'});
            // Version 1 stored LRU metadata beside the potentially huge body.
            // Clear it once so future eviction can inspect metadata without
            // materializing every compressed chunk in JS memory.
            if (req.oldVersion < 2) chunks.clear();
            if (!db.objectStoreNames.contains(CHUNK_CACHE_META_STORE)) {
                const meta = db.createObjectStore(CHUNK_CACHE_META_STORE, {keyPath: 'url'});
                meta.createIndex('lastAccess', 'lastAccess');
            }
            if (!db.objectStoreNames.contains(CHUNK_CACHE_STATE_STORE)) {
                db.createObjectStore(CHUNK_CACHE_STATE_STORE, {keyPath: 'key'});
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
    });
    return chunkCacheDbPromise;
}

async function readCachedChunk(url, ttlMs) {
    const db = await openChunkCache();
    if (!db) return null;
    return new Promise(resolve => {
        const tx = db.transaction(
            [CHUNK_CACHE_STORE, CHUNK_CACHE_META_STORE, CHUNK_CACHE_STATE_STORE],
            'readwrite',
        );
        const chunks = tx.objectStore(CHUNK_CACHE_STORE);
        const metaStore = tx.objectStore(CHUNK_CACHE_META_STORE);
        const metaReq = metaStore.get(url);
        metaReq.onsuccess = () => {
            const meta = metaReq.result;
            if (!meta || Date.now() - meta.createdAt > ttlMs) {
                if (meta) {
                    metaStore.delete(url);
                    const state = tx.objectStore(CHUNK_CACHE_STATE_STORE);
                    const usageReq = state.get('usage');
                    usageReq.onsuccess = () => state.put({
                        key: 'usage',
                        bytes: Math.max(0, (usageReq.result?.bytes || 0) - (meta.size || 0)),
                    });
                }
                chunks.delete(url);
                resolve(null);
                return;
            }
            meta.lastAccess = Date.now();
            metaStore.put(meta);
            const chunkReq = chunks.get(url);
            chunkReq.onsuccess = () => resolve(chunkReq.result ? {...chunkReq.result, ...meta} : null);
            chunkReq.onerror = () => resolve(null);
        };
        metaReq.onerror = () => resolve(null);
    });
}

async function trimChunkCache(db, maxBytes) {
    await new Promise(resolve => {
        const tx = db.transaction(
            [CHUNK_CACHE_STORE, CHUNK_CACHE_META_STORE, CHUNK_CACHE_STATE_STORE],
            'readwrite',
        );
        const chunks = tx.objectStore(CHUNK_CACHE_STORE);
        const meta = tx.objectStore(CHUNK_CACHE_META_STORE);
        const state = tx.objectStore(CHUNK_CACHE_STATE_STORE);
        const usageReq = state.get('usage');
        usageReq.onsuccess = () => {
            let total = usageReq.result?.bytes || 0;
            if (total <= maxBytes) return;
            const cursorReq = meta.index('lastAccess').openCursor();
            cursorReq.onsuccess = () => {
                const cursor = cursorReq.result;
                if (!cursor || total <= maxBytes) {
                    state.put({key: 'usage', bytes: Math.max(0, total)});
                    return;
                }
                total -= cursor.value.size || 0;
                chunks.delete(cursor.value.url);
                cursor.delete();
                cursor.continue();
            };
        };
        tx.oncomplete = resolve;
        tx.onerror = resolve;
        tx.onabort = resolve;
    });
}

async function writeCachedChunk(url, bytes, headers, policy) {
    const db = await openChunkCache();
    if (!db || bytes.byteLength > policy.maxBytes) return;
    await new Promise(resolve => {
        const tx = db.transaction(
            [CHUNK_CACHE_STORE, CHUNK_CACHE_META_STORE, CHUNK_CACHE_STATE_STORE],
            'readwrite',
        );
        const chunks = tx.objectStore(CHUNK_CACHE_STORE);
        const meta = tx.objectStore(CHUNK_CACHE_META_STORE);
        const state = tx.objectStore(CHUNK_CACHE_STATE_STORE);
        chunks.put({
            url, bytes,
            contentType: headers.get('content-type'),
        });
        const oldReq = meta.get(url);
        oldReq.onsuccess = () => {
            const oldSize = oldReq.result?.size || 0;
            meta.put({
                url, size: bytes.byteLength, createdAt: Date.now(), lastAccess: Date.now(),
            });
            const usageReq = state.get('usage');
            usageReq.onsuccess = () => state.put({
                key: 'usage',
                bytes: Math.max(0, (usageReq.result?.bytes || 0) - oldSize + bytes.byteLength),
            });
        };
        tx.oncomplete = resolve;
        tx.onerror = resolve;
        tx.onabort = resolve;
    });
    await trimChunkCache(db, policy.maxBytes);
}

async function readVariable(store, name, tIdx, preserveNativeDtype, normalizePressure, requestMetrics) {
    const started = performance.now();
    const openStarted = performance.now();
    const array = await open(root(store).resolve(name), {kind: 'array'});
    const openMetadataMs = performance.now() - openStarted;
    const selection = array.shape.length === 3 ? [tIdx, null, null] : [null, null];
    const fetchStarted = performance.now();
    const result = await get(array, selection);
    const fetchFinished = performance.now();
    const fetchDecodeMs = fetchFinished - fetchStarted;
    const chunkRequests = requestMetrics.filter(metric => metric.isChunk);
    const completedChunks = chunkRequests.filter(metric => metric.bodyCompletedAtMs != null);
    const lastBodyCompletedAtMs = completedChunks.length
        ? Math.max(...completedChunks.map(metric => metric.bodyCompletedAtMs)) : null;
    const source = result.data;
    const convertStarted = performance.now();
    const copyStarted = performance.now();
    // Never transfer Zarrita/codec-owned buffers directly. postMessage would
    // detach that buffer and can force the codec to rebuild or corrupt its
    // reusable memory on the next frame. slice() preserves the native dtype
    // while creating an independently transferable backing store.
    const unpacked = preserveNativeDtype
        ? decodePackedZarr(source, array.attrs, array.fillValue)
        : null;
    const decoded = preserveNativeDtype ? null : decodeFloat16Grid(source, array.attrs, normalizePressure, true, array.fillValue);
    const output = preserveNativeDtype ? unpacked ?? source.slice() : decoded.data;
    const transferCopyMs = preserveNativeDtype ? performance.now() - copyStarted : 0;
    return {
        name,
        packing: decoded?.packing ?? null,
        buffer: output.buffer,
        byteOffset: output.byteOffset,
        length: output.length,
        arrayType: output.constructor?.name,
        timing: {
            openMetadataMs,
            fetchDecodeMs,
            postLastChunkBodyMs: lastBodyCompletedAtMs == null ? null
                : Math.max(0, fetchFinished - lastBodyCompletedAtMs),
            chunkRequestCount: chunkRequests.length,
            convertMs: performance.now() - convertStarted,
            maxEventLoopLagMs: 0,
            postDecodeYieldMs: 0,
            totalMs: performance.now() - started,
            elements: output.length,
            decodedBytes: output.byteLength,
            sourceType: source.constructor?.name,
            outputType: output.constructor?.name,
            preservedNativeDtype: preserveNativeDtype === true && unpacked === null,
            transferCopyMs,
        },
    };
}

self.onmessage = async event => {
    const {id, request, requestPostedEpochMs} = event.data;
    const requestReceivedEpochMs = Date.now();
    const started = performance.now();
    if (request.operation === 'warmup') {
        try {
            const {default: Blosc} = await import('numcodecs/blosc');
            const codec = Blosc.fromConfig({cname: 'lz4', clevel: 1, shuffle: 0});
            const input = Uint8Array.from({length: 16}, (_, i) => i);
            const decoded = await codec.decode(await codec.encode(input));
            if (!input.every((value, i) => decoded[i] === value)) throw Error('Blosc warmup roundtrip failed');
            self.postMessage({id, result: {warmed: true, codec: 'blosc', codecWarmMs: performance.now() - started,
                requestReceivedEpochMs, requestPostedEpochMs, returnReadyEpochMs: Date.now()}});
        } catch (error) {
            self.postMessage({id, result: {warmed: false, error: error.message,
                requestReceivedEpochMs, requestPostedEpochMs, returnReadyEpochMs: Date.now()}});
        }
        return;
    }
    const requests = [];
    try {
        let bundle = null, bundleFallback = null;
        if (request.frameBundles) {
            try {
                bundle = await fetchFrameBundle(request, requests);
            } catch (error) {
                if (!(error instanceof FrameBundleUnavailable)) {
                    error.noFallback = true;
                    throw error;
                }
                bundleFallback = {status: error.status, message: error.message};
            }
        }
        const instrumentedFetch = async (fetchRequest, fieldRequests) => {
            const requestStarted = performance.now();
            const cachePolicy = request.compressedChunkCache;
            const isChunk = fetchRequest.method === 'GET' && !isZarrMetadataUrl(fetchRequest.url);
            const cachedChunk = cachePolicy?.enabled && isChunk
                ? await readCachedChunk(fetchRequest.url, cachePolicy.ttlMs)
                : null;
            const response = cachedChunk
                ? new Response(cachedChunk.bytes.slice(0), {status: 200, headers: {
                    'content-type': cachedChunk.contentType || 'application/octet-stream',
                    'content-length': String(cachedChunk.size),
                }})
                : await fetchWithMetadataCache(fetchRequest);
            const metric = {
                path: new URL(fetchRequest.url).pathname,
                origin: new URL(fetchRequest.url).origin,
                isChunk,
                durationMs: performance.now() - requestStarted,
                headersMs: performance.now() - requestStarted,
                bodyMs: null,
                totalMs: null,
                status: response.status,
                responseBytes: Number(response.headers.get('content-length')) || null,
                contentEncoding: response.headers.get('content-encoding') || 'identity',
                backendRequestId: response.headers.get('x-webnmap-request-id'),
                indexedDbHit: Boolean(cachedChunk),
            };
            captureZarrResponse(metric, response);
            requests.push(metric);
            fieldRequests.push(metric);
            return new Proxy(response, {
                get(target, property) {
                    if (property === 'arrayBuffer') {
                        return async () => {
                            const bodyStarted = performance.now();
                            try {
                                const bytes = await target.arrayBuffer();
                                metric.responseBytes = bytes.byteLength;
                                if (cachePolicy?.enabled && isChunk && !cachedChunk && target.ok) {
                                    // The decoder can proceed immediately; persistence and
                                    // budget trimming happen off its critical path.
                                    void writeCachedChunk(fetchRequest.url, bytes.slice(0), target.headers, cachePolicy);
                                }
                                return bytes;
                            } finally {
                                metric.bodyMs = performance.now() - bodyStarted;
                                metric.totalMs = performance.now() - requestStarted;
                                metric.bodyCompletedAtMs = performance.now();
                                completeZarrResponse(metric, fetchRequest.url, requestStarted);
                                metric.bodyThroughputMbps = metric.responseBytes && metric.bodyMs > 0
                                    ? (metric.responseBytes * 8) / (metric.bodyMs * 1000)
                                    : null;
                            }
                        };
                    }
                    const value = Reflect.get(target, property, target);
                    return typeof value === 'function' ? value.bind(target) : value;
                },
            });
        };
        const fieldRequestsByName = new Map(request.variables.map(variable => [variable.zarrName, []]));
        const nativeStore = bundle ? null : new FetchStore(request.baseUrl, {
            fetch: fetchRequest => {
                const relative = new URL(fetchRequest.url).pathname.slice(new URL(request.baseUrl).pathname.replace(/\/$/, '').length + 1);
                return instrumentedFetch(fetchRequest, fieldRequestsByName.get(relative.slice(0, relative.lastIndexOf('/'))) ?? []);
            },
        });
        const metadata = bundle ? {store: bundle.store, metadataMode: 'frame-bundle', metadataLoadMs: 0}
            : await openZarrMetadataStore(nativeStore, request.baseUrl);
        const decodeStarted = performance.now();
        let fields;
        try {
            fields = await Promise.all(request.variables.map(async variable => {
                const fieldRequests = fieldRequestsByName.get(variable.zarrName);
                const result = await readVariable(metadata.store, variable.zarrName, request.tIdx || 0,
                    request.preserveNativeDtype === true, request.baseUrl.includes('/SPC_SFCOA_HRRR/'),
                    fieldRequests);
                return {...result, name: variable.name,
                    ...(bundle ? {timing: {...result.timing, bundleChunkCount: 1,
                        postBundleBodyMs: performance.now() - bundle.bodyCompletedAtMs}} : {})};
            }));
        } catch (error) {
            if (bundle) error.noFallback = true;
            throw error;
        }
        self.postMessage(
            {id, result: {
                fields,
                workerMs: performance.now() - started,
                requestPostedEpochMs,
                requestReceivedEpochMs,
                returnReadyEpochMs: Date.now(),
                requests,
                metadataMode: metadata.metadataMode,
                metadataLoadMs: metadata.metadataLoadMs,
                metadataFallback: metadata.metadataFallback,
                deliveryMode: bundle ? 'frame-bundle' : 'individual-chunks',
                bundle: bundle ? {...bundle.info, decodeMs: performance.now() - decodeStarted} : null,
                bundleFallback,
            }},
            fields.map(field => field.buffer),
        );
    } catch (error) {
        self.postMessage({id, error: error?.message || String(error), noFallback: error?.noFallback === true, requests});
    }
};
