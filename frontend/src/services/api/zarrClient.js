/**
 * zarrClient.js — Zarr-over-HTTP field fetcher
 *
 * Replaces the protobuf path for sources that have `zarr_transport: true` in
 * the catalog.  Instead of the backend decompressing arrays and re-serialising
 * them as protobuf, the raw (Blosc/LZ4/zstd-compressed) zarr chunk bytes
 * travel over the wire and are decompressed by zarr.js + numcodecs WASM in
 * the browser.
 *
 * ── Why this saves bandwidth ───────────────────────────────────────────────
 *
 *   Old path:  zarr (compressed) → Python decompresses → float16/int16 →
 *              protobuf bytes → wire → JS decode → Float32Array
 *
 *   New path:  zarr (compressed) → raw bytes → wire → zarr.js decompress →
 *              TypedArray → Float32Array
 *
 *   The compressed bytes travel on the wire — the compression ratio you
 *   achieved at ingest time (uint8+Blosc for imagery, float16+zstd for
 *   analyses) is fully realised as reduced network traffic.
 *
 * ── URL layout served by zarr_proxy.py ────────────────────────────────────
 *
 *   /api/v1/zarr/{sourceId}/{key}/.zattrs
 *   /api/v1/zarr/{sourceId}/{key}/.zgroup
 *   /api/v1/zarr/{sourceId}/{key}/{variable}/.zarray
 *   /api/v1/zarr/{sourceId}/{key}/{variable}/{chunkCoords}
 *
 * ── Client-side cache ─────────────────────────────────────────────────────
 *
 *   Results are stored in a byte-bounded LRU keyed by
 *   "sourceId|varNames|key". The app also evicts source keys when the final
 *   displayed frame referencing them leaves a rolling loop.
 *
 * ── Compression codec support ─────────────────────────────────────────────
 *
 *   zarrita supports Zarr v2 and v3, and handles blosc, zstd, gzip, zlib,
 *   and raw (uncompressed) arrays.  Float16 dtype is also supported natively.
 */

import { FetchStore, open, get, root } from 'zarrita';
import {Float16Array} from '../decoding/float16.js';
import {validatePreparationConcurrency} from '../framePreparation.js';
import {normalizeZarrTransportOrigin} from '../zarrTransportOrigin.js';
import {createZarrMetadataFetch} from '../zarrMetadataCache.js';
import {instrumentZarrFetch} from '../zarrDeliveryDiagnostics.js';
import {openZarrMetadataStore} from '../zarrConsolidatedStore.js';
import {tagFieldTiming} from '../fieldTimingContext.js';
import * as apgl from 'autumnplot-gl';
import { makeApglGrid } from '../../domain/gridFactory.js';
import { runRollingFramePipeline, yieldToBrowser } from '../rollingFramePipeline.js';
import { decodeZarrFrameInWorker } from '../zarrDecodeWorkerClient.js';
import { recordDiagnostic } from '../mapDiagnostics.js';
import {decodeFloat16Grid, makeDecodedScalarField, fieldStorageBytes} from '../decoding/float16Grid.js';
import { decodePackedZarr } from '../decoding/packedZarr.js';

const ZARR_API_BASE = '/api/v1/zarr';

// ─── Byte-bounded result cache ─────────────────────────────────────────────
// Keys: "sourceId|var1,var2|frameKey"
/** @type {Map<string, object>} */
const _cache = new Map();
const _CACHE_MAX_BYTES = 64 * 1024 * 1024;
let _cacheBytes = 0;

// Grid instances can be large (MRMS is 7000×3500) and are immutable for a
// given geometry. Cache by the complete geometry descriptor so fixed grids are
// shared while future moving grids naturally receive distinct instances.
const _gridCache = new Map();
const _fetchWithForecastMetadataCache = createZarrMetadataFetch();

function _gridCacheKey(gridInfo) {
    const projParams = Object.fromEntries(
        Object.entries(gridInfo.proj_params || {}).sort(([a], [b]) => a.localeCompare(b))
    );
    return JSON.stringify({
        grid_type: gridInfo.grid_type,
        ni: gridInfo.ni, nj: gridInfo.nj,
        lat_min: gridInfo.lat_min, lat_max: gridInfo.lat_max,
        lon_min: gridInfo.lon_min, lon_max: gridInfo.lon_max,
        dx: gridInfo.dx, dy: gridInfo.dy,
        ll_x: gridInfo.ll_x, ll_y: gridInfo.ll_y,
        ur_x: gridInfo.ur_x, ur_y: gridInfo.ur_y,
        sat_lon: gridInfo.sat_lon,
        proj_params: projParams,
    });
}

function _getOrMakeGrid(gridInfo) {
    const key = _gridCacheKey(gridInfo);
    const cached = _gridCache.get(key);
    if (cached) return { grid: cached, cacheHit: true, buildMs: 0 };

    const started = performance.now();
    const grid = makeApglGrid(gridInfo);
    const buildMs = performance.now() - started;
    _gridCache.set(key, grid);
    return { grid, cacheHit: false, buildMs };
}

function _resolveGrid(gridInfo, suppliedGrid) {
    const key = _gridCacheKey(gridInfo);
    if (suppliedGrid) {
        const cached = _gridCache.get(key);
        if (cached) return { grid: cached, cacheHit: true, supplied: cached === suppliedGrid, buildMs: 0 };
        _gridCache.set(key, suppliedGrid);
        return { grid: suppliedGrid, cacheHit: false, supplied: true, buildMs: 0 };
    }
    return { ..._getOrMakeGrid(gridInfo), supplied: false };
}

function _makeScalarField(grid, data, timing) {
    return makeDecodedScalarField(apgl, grid, data, timing?.packing);
}

function _ck(sourceId, variables, key) {
    const vs = Array.isArray(variables) ? variables.join(',') : variables;
    return `${sourceId}|${vs}|${key}`;
}

function _cacheGet(ck) {
    const entry = _cache.get(ck);
    if (!entry) return null;
    _cache.delete(ck);
    _cache.set(ck, entry);
    return entry.result;
}

function _cachePut(ck, result) {
    let bytes = 0;
    for (const field of Object.values(result?.fields || {})) {
        bytes += fieldStorageBytes(field);
    }
    if (!bytes) return;
    if (bytes > _CACHE_MAX_BYTES) return;
    const existing = _cache.get(ck);
    if (existing) {
        _cache.delete(ck);
        _cacheBytes -= existing.bytes;
    }
    while (_cacheBytes + bytes > _CACHE_MAX_BYTES && _cache.size) {
        const [oldKey, oldEntry] = _cache.entries().next().value;
        _cache.delete(oldKey);
        _cacheBytes -= oldEntry.bytes;
    }
    _cache.set(ck, {result, bytes});
    _cacheBytes += bytes;
}

function _logVariableTimings(sourceId, key, entries) {
    for (const [name, field, timing] of entries) {
        if (field === null || timing === null) continue;
        console.info(`[NMAP Zarr variable timing] ${sourceId}/${key}/${name}`, {
            openMetadataMs: +timing.openMetadataMs.toFixed(1),
            fetchDecodeMs: +timing.fetchDecodeMs.toFixed(1),
            convertMs: +timing.convertMs.toFixed(1),
            maxEventLoopLagMs: +timing.maxEventLoopLagMs.toFixed(1),
            postDecodeYieldMs: +timing.postDecodeYieldMs.toFixed(1),
            totalMs: +timing.totalMs.toFixed(1),
            elements: timing.elements,
            decodedBytes: timing.decodedBytes,
            sourceType: timing.sourceType ?? 'Float16Array',
        });
    }
}

export function invalidateZarrSourceCache(sourceId) {
    const prefix = `${sourceId}|`;
    for (const [k, entry] of _cache) {
        if (k.startsWith(prefix)) {
            _cache.delete(k);
            _cacheBytes -= entry.bytes;
        }
    }
}

export function evictZarrCacheKey(sourceId, key) {
    const prefix = `${sourceId}|`;
    const suffix = `|${key}`;
    let reclaimedBytes = 0;
    for (const [cacheKey, entry] of _cache) {
        if (cacheKey.startsWith(prefix) && cacheKey.endsWith(suffix)) {
            _cache.delete(cacheKey);
            _cacheBytes -= entry.bytes;
            reclaimedBytes += entry.bytes;
        }
    }
    return reclaimedBytes;
}

export function getZarrCacheStats() {
    return {
        entries: _cache.size,
        bytes: _cacheBytes,
        maxBytes: _CACHE_MAX_BYTES,
        utilizationPct: Math.round(_cacheBytes / _CACHE_MAX_BYTES * 100),
    };
}

// ─── Core fetch helpers ────────────────────────────────────────────────────

/**
 * Open the HTTPStore for a given source + frame key.
 * The store base URL is the zarr_proxy endpoint for this source/key.
 */
function _openStore(sourceId, key, requests) {
    const baseUrl = `${window.location.origin}${ZARR_API_BASE}/${sourceId}/${key}`;
    return openZarrMetadataStore(new FetchStore(baseUrl, {fetch: instrumentZarrFetch(_fetchWithForecastMetadataCache, requests)}), baseUrl);
}

const ARRAY_CONSTRUCTORS = {
    Float16Array,
    Float32Array,
    Uint8Array,
    Uint16Array,
    Uint32Array,
    Int8Array,
    Int16Array,
    Int32Array,
};

async function _readVariablesInWorker(baseUrl, variables, zarrVarMap, tIdx, preserveNativeDtype = false, compressedChunkCache = null, frameBundles = false) {
    const requestedAt = performance.now();
    const workerResult = await decodeZarrFrameInWorker({
        baseUrl,
        variables: variables.map(name => ({name, zarrName: zarrVarMap[name] ?? name})),
        tIdx,
        preserveNativeDtype,
        compressedChunkCache,
        frameBundles,
    });
    const deliveredAt = performance.now();
    const reconstructionStarted = performance.now();
    const entries = workerResult.fields.map(field => {
        const ArrayType = ARRAY_CONSTRUCTORS[field.arrayType] ?? Float16Array;
        return [
            field.name,
            new ArrayType(field.buffer, field.byteOffset || 0, field.length),
            {...field.timing, packing: field.packing ?? null, workerMs: workerResult.workerMs, messageDeliveryMs: workerResult.messageDeliveryMs},
        ];
    });
    const reconstructionMs = performance.now() - reconstructionStarted;
    return {
        entries,
        totalMs: deliveredAt - requestedAt,
        workerMs: workerResult.workerMs,
        poolQueueMs: workerResult.poolQueueMs,
        workerConstructMs: workerResult.workerConstructMs,
        workerStartupAndQueueMs: workerResult.workerStartupAndQueueMs,
        messageDeliveryMs: workerResult.messageDeliveryMs,
        reconstructionMs,
        requests: workerResult.requests ?? [],
        metadataMode: workerResult.metadataMode,
        metadataLoadMs: workerResult.metadataLoadMs,
        metadataFallback: workerResult.metadataFallback,
        deliveryMode: workerResult.deliveryMode ?? 'individual-chunks',
        bundle: workerResult.bundle ?? null,
        bundleFallback: workerResult.bundleFallback ?? null,
    };
}

/**
 * Read a single 2-D variable from a zarr store and return it as a Float16Array.
 *
 * Handles Zarr v2 and v3, and all on-disk dtypes (uint8, uint16, float16,
 * float32).  zarrita manages codec/decompression automatically.
 *
 * @param {object} store   - zarrita FetchStore
 * @param {string} varName - zarr array name, e.g. "mean_MSLMA"
 * @param {number} [tIdx]  - time index for 3-D (t, nj, ni) stores; default 0
 * @returns {Promise<Float16Array>}
 */
async function _readArray(store, varName, tIdx = 0, preserveNativeDtype = false, normalizePressure = false) {
    const started = performance.now();
    const openStarted = performance.now();
    const arr = await open(root(store).resolve(varName), { kind: 'array' });
    const openFinished = performance.now();
    const shape = arr.shape;

    // Build selection: scalar index collapses the time axis; null = all elements.
    let selection;
    if (shape.length === 3) {
        selection = [tIdx, null, null];
    } else {
        selection = [null, null];
    }

    const getStarted = performance.now();
    let maxEventLoopLagMs = 0;
    const lagSampleMs = 25;
    let expectedTick = performance.now() + lagSampleMs;
    const lagTimer = setInterval(() => {
        const now = performance.now();
        maxEventLoopLagMs = Math.max(maxEventLoopLagMs, now - expectedTick);
        expectedTick = now + lagSampleMs;
    }, lagSampleMs);

    try {
        const result = await get(arr, selection);
        // Promise continuations run as microtasks. Yield once so a timer delayed
        // by synchronous codec work can record that delay before it is cleared.
        await new Promise(resolve => setTimeout(resolve, 0));
        const getFinished = performance.now();

        // zarrita returns an ndarray-like object; .data is the flat TypedArray.
        const flat = result.data;
        if (preserveNativeDtype) {
            const decoded = decodePackedZarr(flat, arr.attrs, arr.fillValue) ?? flat;
            const postDecodeYieldMs = await yieldToBrowser();
            return {
                data: decoded,
                timing: {
                    openMetadataMs: openFinished - openStarted,
                    fetchDecodeMs: getFinished - getStarted,
                    convertMs: 0,
                    maxEventLoopLagMs,
                    postDecodeYieldMs,
                    totalMs: performance.now() - started,
                    elements: flat.length,
                    decodedBytes: decoded.byteLength,
                    sourceType: flat.constructor?.name,
                    outputType: decoded.constructor?.name,
                    preservedNativeDtype: decoded === flat,
                },
            };
        }

        const convertStarted = performance.now();
        const {data: out, packing} = decodeFloat16Grid(flat, arr.attrs, normalizePressure, false, arr.fillValue);
        const convertFinished = performance.now();
        const postDecodeYieldMs = await yieldToBrowser();
        return {
            data: out,
            timing: {
                packing,
                openMetadataMs: openFinished - openStarted,
                fetchDecodeMs: getFinished - getStarted,
                convertMs: convertFinished - convertStarted,
                maxEventLoopLagMs,
                postDecodeYieldMs,
                totalMs: performance.now() - started,
                elements: out.length,
                decodedBytes: out.byteLength,
                sourceType: flat.constructor?.name,
                outputType: out.constructor?.name,
            },
        };
    } finally {
        clearInterval(lagTimer);
    }
}

// ─── Public API ────────────────────────────────────────────────────────────

/**
 * Fetch multiple gridded fields from a zarr store for one frame.
 *
 * The variable name mapping (generic app name → zarr array name) should be
 * provided via `zarrVarMap`; if a variable is absent from the map the
 * generic name is used directly as the zarr array name.
 *
 * @param {string}   sourceId    - e.g. "MESOANALYSIS_GRID"
 * @param {string}   key         - frame key, e.g. "20260430_1200"
 * @param {string[]} variables   - generic variable names, e.g. ["mean_MSLMA", "mlcape"]
 * @param {object}   gridInfo    - grid descriptor from CatalogClient.fetchGridInfoCached()
 * @param {object}   [opts]
 * @param {Object<string,string>} [opts.zarrVarMap] - map generic name → zarr array name
 * @param {number}               [opts.tIdx]        - time index for 3-D stores (default 0)
 * @returns {Promise<{fields: Object<string, RawScalarField>, grid: object, gridInfo: object, key: string}>}
 */
export async function fetchZarrFields(sourceId, key, variables, gridInfo, opts = {}) {
    const frameStarted = performance.now();
    const ck = _ck(sourceId, variables, key);
    const cacheResult = opts.cacheResult !== false;
    const cached = cacheResult ? _cacheGet(ck) : null;
    if (cached) {
        console.info(`[NMAP Zarr timing] ${sourceId}/${key}: cache hit`, {
            totalMs: +(performance.now() - frameStarted).toFixed(1),
        });
        return cached;
    }

    const { zarrVarMap = {}, tIdx = 0, apglGrid: suppliedGrid = null, decodeWorker = false, preserveNativeDtype = false, compressedChunkCache = null } = opts;
    const mainThreadRequests = [];
    let metadata = null;
    const gridResult = _resolveGrid(gridInfo, suppliedGrid);
    const apglGrid = gridResult.grid;

    // Fetch all variables in parallel
    let workerTiming = null;
    let decodedEntries = null;
    let workerFallback = false;
    if (decodeWorker) {
        try {
            decodedEntries = await _readVariablesInWorker(`${window.location.origin}${ZARR_API_BASE}/${sourceId}/${key}`, variables, zarrVarMap, tIdx, preserveNativeDtype, compressedChunkCache);
        } catch (error) {
            workerFallback = true;
            console.warn(`[NMAP] Zarr worker failed for ${sourceId}/${key}; using main-thread decode:`, error.message);
            recordDiagnostic('zarr-worker-fallback', {source: sourceId, key, message: error.message});
        }
    }
    if (decodedEntries) workerTiming = decodedEntries;
    if (!decodedEntries) metadata = await _openStore(sourceId, key, mainThreadRequests);
    const fieldConstructionStarted = performance.now();
    const entries = decodedEntries ? decodedEntries.entries.map(([name, data, timing]) => [name, _makeScalarField(apglGrid, data, timing), timing]) : await Promise.all(
        variables.map(async (varName) => {
            const zarrName = zarrVarMap[varName] ?? varName;
            try {
                const { data, timing } = await _readArray(metadata.store, zarrName, tIdx, preserveNativeDtype, sourceId === 'SPC_SFCOA_HRRR');
                return [varName, _makeScalarField(apglGrid, data, timing), timing];
            } catch (err) {
                console.warn(
                    `[zarrClient] Failed to read "${zarrName}" from ` +
                    `${sourceId}/${key}:`, err.message
                );
                return [varName, null, null];
            }
        })
    );
    const fieldConstructionMs = performance.now() - fieldConstructionStarted;

    // Drop variables that failed to load (null) so make_layers() sees the same
    // shape as it would from the protobuf path (missing keys simply absent).
    const fields = Object.fromEntries(entries.filter(([, v]) => v !== null).map(([k, v]) => [k, v]));
    for (const [field, value] of Object.entries(fields)) tagFieldTiming(value, {source: sourceId, frameKey: key, field});

    const result = { fields, grid: apglGrid, gridInfo, key };
    const cacheInsertStarted = performance.now();
    if (cacheResult) _cachePut(ck, result);
    const cacheInsertMs = performance.now() - cacheInsertStarted;
    _logVariableTimings(sourceId, key, entries);
    const frameReadyMs = performance.now() - frameStarted;
    const attributedClientMs = gridResult.buildMs + (workerTiming?.totalMs || 0) +
        (metadata?.metadataLoadMs || 0) + fieldConstructionMs + cacheInsertMs;
    recordDiagnostic('zarr-frame-ready', {
        source: sourceId, key,
        durationMs: frameReadyMs,
        workerMs: workerTiming?.workerMs,
        workerRequestMs: workerTiming?.totalMs,
        workerPoolQueueMs: workerTiming?.poolQueueMs,
        workerConstructMs: workerTiming?.workerConstructMs,
        workerStartupAndQueueMs: workerTiming?.workerStartupAndQueueMs,
        workerMessageDeliveryMs: workerTiming?.messageDeliveryMs,
        transferredArrayReconstructionMs: workerTiming?.reconstructionMs,
        workerRequests: workerTiming?.requests,
        mainThreadRequests,
        metadataMode: workerTiming?.metadataMode ?? metadata?.metadataMode,
        metadataLoadMs: workerTiming?.metadataLoadMs ?? metadata?.metadataLoadMs,
        metadataFallback: workerTiming?.metadataFallback ?? metadata?.metadataFallback,
        workerTransportOrigin: decodeWorker ? window.location.origin : null,
        slowestWorkerRequestMs: workerTiming?.requests?.length
            ? Math.max(...workerTiming.requests.map(request => request.durationMs || 0)) : null,
        slowestWorkerBodyMs: workerTiming?.requests?.length
            ? Math.max(...workerTiming.requests.map(request => request.bodyMs || 0)) : null,
        fieldConstructionMs,
        cacheInsertMs,
        gridBuildMs: gridResult.buildMs,
        unattributedClientMs: Math.max(0, frameReadyMs - attributedClientMs),
        variables: entries.filter(([, field]) => field).map(([name, , timing]) => ({name, ...timing})),
        bytes: entries.reduce((sum, [, field]) => sum + fieldStorageBytes(field), 0),
        message: decodeWorker && !workerFallback ? 'worker decode' : workerFallback ? 'main-thread fallback' : 'main-thread decode',
    });
    console.info(`[NMAP Zarr timing] ${sourceId}/${key}: frame ready`, {
        gridCacheHit: gridResult.cacheHit,
        suppliedGridReused: gridResult.supplied,
        gridBuildMs: +gridResult.buildMs.toFixed(1),
        variables: Object.fromEntries(entries.filter(([, v]) => v !== null).map(([name, , timing]) => [
            name,
            {
                openMetadataMs: +timing.openMetadataMs.toFixed(1),
                fetchDecodeMs: +timing.fetchDecodeMs.toFixed(1),
                convertMs: +timing.convertMs.toFixed(1),
                maxEventLoopLagMs: +timing.maxEventLoopLagMs.toFixed(1),
                postDecodeYieldMs: +timing.postDecodeYieldMs.toFixed(1),
                totalMs: +timing.totalMs.toFixed(1),
                elements: timing.elements,
                decodedBytes: timing.decodedBytes,
                ...(timing.sourceType ? { sourceType: timing.sourceType } : {}),
            },
        ])),
        frameTotalMs: +(performance.now() - frameStarted).toFixed(1),
    });
    return result;
}

// ─── Forecast (fhr-slice) API ──────────────────────────────────────────────
//
// The backend exposes a virtual 2-D store per forecast hour at:
//   /api/v1/zarr/{sourceId}/{cycle}/fhr/{fhr}/...
//
// From zarr.js's perspective this looks identical to a regular 2-D analysis
// store.  The backend hides the time axis, maps the fhr → t_idx, and either
// serves the raw chunk verbatim (fast path, chunk_t==1) or decompresses/
// re-slices (slow path, chunk_t>1).

/**
 * Open the HTTPStore for a specific forecast hour.
 * @param {string} sourceId
 * @param {string} cycle    - e.g. "2026050700"
 * @param {number} fhr      - e.g. 24
 */
function _openForecastStore(sourceId, cycle, fhr, transportOrigin, requests) {
    const baseUrl = `${transportOrigin}${ZARR_API_BASE}/${sourceId}/${cycle}/fhr/${fhr}`;
    return openZarrMetadataStore(new FetchStore(baseUrl, {fetch: instrumentZarrFetch(_fetchWithForecastMetadataCache, requests)}), baseUrl);
}

/**
 * Fetch multiple gridded forecast fields for one cycle + fhr.
 *
 * The variable name mapping (generic app name → zarr array name) should be
 * provided via `zarrVarMap`; if a variable is absent the generic name is used.
 *
 * @param {string}   sourceId   - e.g. "HREF"
 * @param {string}   cycle      - model init time key, e.g. "2026050700"
 * @param {number}   fhr        - forecast hour, e.g. 12
 * @param {string[]} variables  - generic variable names
 * @param {object}   gridInfo   - grid descriptor from catalog
 * @param {object}   [opts]
 * @param {Object<string,string>} [opts.zarrVarMap] - generic name → zarr array name
 * @returns {Promise<{fields: Object<string, RawScalarField>, grid, gridInfo, key, fhr}>}
 */
export async function fetchZarrForecastFields(sourceId, cycle, fhr, variables, gridInfo, opts = {}) {
    const frameStarted = performance.now();
    const transportOrigin = normalizeZarrTransportOrigin(opts.zarrTransportOrigin, window.location.origin) ?? window.location.origin;
    const frontendProxyBypassed = transportOrigin !== window.location.origin;
    const fcKey = `${cycle}_f${String(fhr).padStart(3, '0')}`;
    const ck = _ck(sourceId, variables, fcKey);
    const cacheResult = opts.cacheResult !== false;
    const cached = cacheResult ? _cacheGet(ck) : null;
    if (cached) {
        console.info(`[NMAP Zarr timing] ${sourceId}/${fcKey}: cache hit`, {
            totalMs: +(performance.now() - frameStarted).toFixed(1),
        });
        return cached;
    }

    const { zarrVarMap = {}, apglGrid: suppliedGrid = null, decodeWorker = false, preserveNativeDtype = false, compressedChunkCache = null, frameBundles = false } = opts;
    const mainThreadRequests = [];
    let metadata = null;
    const gridResult = _resolveGrid(gridInfo, suppliedGrid);
    const apglGrid = gridResult.grid;

    let workerTiming = null;
    let decodedEntries = null;
    let workerFallback = false;
    if (decodeWorker) {
        try {
            decodedEntries = await _readVariablesInWorker(`${transportOrigin}${ZARR_API_BASE}/${sourceId}/${cycle}/fhr/${fhr}`, variables, zarrVarMap, 0, preserveNativeDtype, compressedChunkCache, frameBundles);
        } catch (error) {
            if (error.noFallback || frontendProxyBypassed) {
                recordDiagnostic(frameBundles ? 'zarr-frame-bundle-error' : 'zarr-transport-error', {
                    source: sourceId, key: fcKey, transportOrigin, frontendProxyBypassed,
                    message: error.message, workerRequests: error.requests});
                throw error;
            }
            workerFallback = true;
            console.warn(`[NMAP] Zarr worker failed for ${sourceId}/${fcKey}; using main-thread decode:`, error.message);
            recordDiagnostic('zarr-worker-fallback', {source: sourceId, key: fcKey, message: error.message});
        }
    }
    if (decodedEntries) workerTiming = decodedEntries;
    if (workerTiming?.bundleFallback) recordDiagnostic('zarr-frame-bundle-fallback', {
        source: sourceId, key: fcKey, ...workerTiming.bundleFallback,
    });
    if (!decodedEntries) metadata = await _openForecastStore(sourceId, cycle, fhr, transportOrigin, mainThreadRequests);
    const fieldConstructionStarted = performance.now();
    const entries = decodedEntries ? decodedEntries.entries.map(([name, data, timing]) => [name, _makeScalarField(apglGrid, data, timing), timing]) : await Promise.all(
        variables.map(async (varName) => {
            const zarrName = zarrVarMap[varName] ?? varName;
            try {
                // The virtual store is already 2-D — no tIdx needed.
                const { data, timing } = await _readArray(metadata.store, zarrName, 0, preserveNativeDtype);
                return [varName, _makeScalarField(apglGrid, data, timing), timing];
            } catch (err) {
                console.warn(
                    `[zarrClient] fetchZarrForecastFields: failed to read ` +
                    `"${zarrName}" from ${sourceId}/${cycle}/fhr/${fhr}:`, err.message
                );
                return [varName, null, null];
            }
        })
    );
    const fieldConstructionMs = performance.now() - fieldConstructionStarted;

    const fields = Object.fromEntries(entries.filter(([, v]) => v !== null).map(([k, v]) => [k, v]));
    for (const [field, value] of Object.entries(fields)) tagFieldTiming(value, {source: sourceId, frameKey: fcKey, field});
    const result = { fields, grid: apglGrid, gridInfo, key: fcKey, fhr };
    const cacheInsertStarted = performance.now();
    if (cacheResult) _cachePut(ck, result);
    const cacheInsertMs = performance.now() - cacheInsertStarted;
    _logVariableTimings(sourceId, fcKey, entries);
    const frameReadyMs = performance.now() - frameStarted;
    const attributedClientMs = gridResult.buildMs + (workerTiming?.totalMs || 0) +
        (metadata?.metadataLoadMs || 0) + fieldConstructionMs + cacheInsertMs;
    recordDiagnostic('zarr-frame-ready', {
        source: sourceId, key: fcKey,
        durationMs: frameReadyMs,
        workerMs: workerTiming?.workerMs,
        workerRequestMs: workerTiming?.totalMs,
        workerPoolQueueMs: workerTiming?.poolQueueMs,
        workerConstructMs: workerTiming?.workerConstructMs,
        workerStartupAndQueueMs: workerTiming?.workerStartupAndQueueMs,
        workerMessageDeliveryMs: workerTiming?.messageDeliveryMs,
        transferredArrayReconstructionMs: workerTiming?.reconstructionMs,
        workerRequests: workerTiming?.requests,
        mainThreadRequests,
        metadataMode: workerTiming?.metadataMode ?? metadata?.metadataMode,
        metadataLoadMs: workerTiming?.metadataLoadMs ?? metadata?.metadataLoadMs,
        metadataFallback: workerTiming?.metadataFallback ?? metadata?.metadataFallback,
        frameBundlesRequested: frameBundles,
        deliveryMode: workerTiming?.deliveryMode ?? 'individual-chunks',
        frameBundle: workerTiming?.bundle ?? null,
        frameBundleFallback: workerTiming?.bundleFallback ?? null,
        workerTransportOrigin: decodeWorker ? transportOrigin : null,
        frontendOrigin: window.location.origin, transportOrigin, frontendProxyBypassed,
        fieldConstructionMs,
        cacheInsertMs,
        gridBuildMs: gridResult.buildMs,
        unattributedClientMs: Math.max(0, frameReadyMs - attributedClientMs),
        variables: entries.filter(([, field]) => field).map(([name, , timing]) => ({name, ...timing})),
        bytes: entries.reduce((sum, [, field]) => sum + fieldStorageBytes(field), 0),
        message: decodeWorker && !workerFallback ? 'worker decode' : workerFallback ? 'main-thread fallback' : 'main-thread decode',
    });
    console.info(`[NMAP Zarr timing] ${sourceId}/${fcKey}: frame ready`, {
        gridCacheHit: gridResult.cacheHit,
        suppliedGridReused: gridResult.supplied,
        gridBuildMs: +gridResult.buildMs.toFixed(1),
        variables: Object.fromEntries(entries.filter(([, v]) => v !== null).map(([name, , timing]) => [
            name,
            {
                openMetadataMs: +timing.openMetadataMs.toFixed(1),
                fetchDecodeMs: +timing.fetchDecodeMs.toFixed(1),
                convertMs: +timing.convertMs.toFixed(1),
                maxEventLoopLagMs: +timing.maxEventLoopLagMs.toFixed(1),
                postDecodeYieldMs: +timing.postDecodeYieldMs.toFixed(1),
                totalMs: +timing.totalMs.toFixed(1),
                elements: timing.elements,
                decodedBytes: timing.decodedBytes,
                ...(timing.sourceType ? { sourceType: timing.sourceType } : {}),
            },
        ])),
        frameTotalMs: +(performance.now() - frameStarted).toFixed(1),
    });
    return result;
}

/**
 * Stream multiple forecast frames via the fhr-slice zarr passthrough.
 *
 * Analogous to dataClient.streamForecastFrames. Fetches frames through a
 * rolling, backpressured pool and prepares them in order. Already-cached frames are
 * delivered with awaited preparation before any network requests.
 *
 * @param {string}   sourceId    - e.g. "HREF"
 * @param {string}   cycle       - model init time key, e.g. "2026050700"
 * @param {number[]} fhrs        - forecast hours to load, e.g. [0, 1, 2, ..., 48]
 * @param {string[]} variables   - generic variable names
 * @param {object}   gridInfo    - grid descriptor from catalog
 * @param {function} onFrame     - called with ({ fields, grid, gridInfo, key, fhr }) for each frame
 * @param {object}   [opts]      - { zarrVarMap?, concurrency?, maxBufferedItems?, maxBufferedBytes? }
 */
export async function streamZarrForecastFrames(
    sourceId, cycle, fhrs, variables, gridInfo, onFrame, opts = {}
) {
    const streamStarted = performance.now();
    let cachedFrames = 0;
    let fetchedFrames = 0;
    const {
        concurrency: requestedConcurrency,
        preparationConcurrency: requestedPreparationConcurrency = 1,
        maxBufferedItems = 3,
        maxBufferedBytes = 128 * 1024 * 1024,
        ...fetchOpts
    } = opts;
    const concurrency = requestedConcurrency ?? (fetchOpts.decodeWorker ? 2 : 4);
    const preparationConcurrency = validatePreparationConcurrency(requestedPreparationConcurrency);

    // One ordered pipeline for cached and fetched frames. Preparation may
    // overlap, but callbacks are invoked in request order and the progressive
    // layer builder publishes staged frames in that same order.
    recordDiagnostic('forecast-stream-start', {
        source: sourceId, frames: fhrs.length, networkConcurrency: concurrency,
        preparationConcurrency, maxBufferedItems, maxBufferedBytes,
        message: `prepare window ${preparationConcurrency}`,
    });
    const pipelineStats = await runRollingFramePipeline(
        fhrs,
        async fhr => {
            const fcKey = `${cycle}_f${String(fhr).padStart(3, '0')}`;
            const cached = fetchOpts.cacheResult !== false ? _cacheGet(_ck(sourceId, variables, fcKey)) : null;
            if (cached) {cachedFrames++; return {...cached, key: fcKey, fhr};}
            const result = await fetchZarrForecastFields(sourceId, cycle, fhr, variables, gridInfo, fetchOpts);
            fetchedFrames++;
            return {...result, fhr};
        },
        (result, fhr) => onFrame({...result, fhr}),
        {
            networkConcurrency: concurrency,
            prepareConcurrency: preparationConcurrency,
            maxBufferedItems, maxBufferedBytes,
            onError: (err, fhr) => console.warn(
                `[zarrClient] streamZarrForecastFrames: fhr=${fhr} for ${sourceId}/${cycle} failed:`, err?.message,
            ),
        },
    );
    const streamTotalMs = performance.now() - streamStarted;
    recordDiagnostic('forecast-stream-complete', {
        source: sourceId, durationMs: streamTotalMs, preparationConcurrency,
        pipelineStats,
        message: `${fhrs.length} frame(s) · ${fetchedFrames} fetched · ${cachedFrames} cached · concurrency ${concurrency} · prepare window ${preparationConcurrency}`,
    });
    console.info(`[NMAP Zarr timing] ${sourceId}: forecast stream complete`, {
        frames: fhrs.length, cachedFrames, fetchedFrames, preparationConcurrency,
        streamTotalMs: +streamTotalMs.toFixed(1),
    });
}

/**
 * Stream multiple analysis frames via the zarr passthrough.
 *
 * Analogous to dataClient.streamAnalysisFrames — calls onFrame for each
 * successfully loaded frame, in order.  Frames are fetched with limited
 * concurrency to avoid flooding the server with chunk requests.
 *
 * Already-cached frames are delivered synchronously before network requests.
 *
 * @param {string}   sourceId    - e.g. "MESOANALYSIS_GRID"
 * @param {string[]} variables   - generic variable names
 * @param {string[]} keys        - frame keys to load, oldest → newest
 * @param {object}   gridInfo    - grid descriptor
 * @param {function} onFrame     - called with ({ fields, grid, gridInfo, key }) for each frame
 * @param {object}   [opts]      - { zarrVarMap?, tIdx?, concurrency?, maxBufferedItems?, maxBufferedBytes? }
 */
export async function streamZarrAnalysisFrames(
    sourceId, variables, keys, gridInfo, onFrame, opts = {}
) {
    const streamStarted = performance.now();
    let cachedFrames = 0;
    let fetchedFrames = 0;
    const {
        concurrency: requestedConcurrency,
        maxBufferedItems = 3,
        maxBufferedBytes = 128 * 1024 * 1024,
        ...fetchOpts
    } = opts;
    const concurrency = requestedConcurrency ?? (fetchOpts.decodeWorker ? 2 : 4);

    // Serve cached frames first
    const uncachedKeys = [];
    for (const key of keys) {
        const ck = _ck(sourceId, variables, key);
        const cached = fetchOpts.cacheResult !== false ? _cacheGet(ck) : null;
        if (cached) {
            cachedFrames++;
            await onFrame({ ...cached, key });
            await new Promise(r => setTimeout(r, 0));
        } else {
            uncachedKeys.push(key);
        }
    }
    if (!uncachedKeys.length) {
        const streamTotalMs = performance.now() - streamStarted;
        recordDiagnostic('analysis-stream-complete', {
            source: sourceId,
            durationMs: streamTotalMs,
            networkConcurrency: concurrency,
            message: `${keys.length} frame(s) · ${cachedFrames} cached · concurrency ${concurrency}`,
        });
        console.info(`[NMAP Zarr timing] ${sourceId}: analysis stream complete`, {
            frames: keys.length, cachedFrames, fetchedFrames,
            streamTotalMs: +streamTotalMs.toFixed(1),
        });
        return;
    }

    await runRollingFramePipeline(
        uncachedKeys,
        key => fetchZarrFields(sourceId, key, variables, gridInfo, fetchOpts),
        async (result, key) => {
            fetchedFrames++;
            await onFrame({ ...result, key });
        },
        {
            networkConcurrency: concurrency,
            maxBufferedItems,
            maxBufferedBytes,
            onError: (err, key) => console.warn(
                `[zarrClient] Frame "${key}" for "${sourceId}" failed:`, err?.message
            ),
        },
    );
    const streamTotalMs = performance.now() - streamStarted;
    recordDiagnostic('analysis-stream-complete', {
        source: sourceId,
        durationMs: streamTotalMs,
        networkConcurrency: concurrency,
        message: `${keys.length} frame(s) · ${fetchedFrames} fetched · ${cachedFrames} cached · concurrency ${concurrency}`,
    });
    console.info(`[NMAP Zarr timing] ${sourceId}: analysis stream complete`, {
        frames: keys.length, cachedFrames, fetchedFrames,
        streamTotalMs: +streamTotalMs.toFixed(1),
    });
}
