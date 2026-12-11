import {createCatalogInventoryCache, restrictCycles} from './catalogInventoryCache.js';
/**
 * CatalogClient.js
 *
 * Thin wrapper around the Python catalog API endpoints.
 * All API knowledge lives here — the rest of the JavaScript codebase
 * calls these functions and never constructs URLs directly.
 * 
 */

import {fetchCatalog} from './catalogRequestDiagnostics.js';

const API_BASE = '/api/v1/catalog';

export async function listTrackOptions(sourceId, cycle, {queryParams} = {}) {
    const url = new URL(`${API_BASE}/${sourceId}/track_options`, window.location.origin);
    url.searchParams.set('cycle', cycle);
    _appendQueryParams(url, queryParams);
    const response = await fetchCatalog(url.toString());
    if (!response.ok) throw new Error(`Track inventory failed: ${response.status}`);
    return response.json();
}
const inventoryCache = createCatalogInventoryCache();
export function invalidateTimeInventory(sourceId) {
    const path = `${API_BASE}/${sourceId}/times`;
    inventoryCache.invalidate(url => new URL(url).pathname === path);
}
async function inventoryJSON(url) {
    return inventoryCache.read(url.toString(), async () => {
        const response = await fetchCatalog(url.toString());
        if (!response.ok) throw new Error(`Catalog inventory failed: ${response.status}`);
        return response.json();
    });
}
function fhrsURL(sourceId, cycle, queryParams) {
    const url = new URL(`${API_BASE}/${sourceId}/cycles/${cycle}/fhrs`, window.location.origin);
    _appendQueryParams(url, queryParams);
    return url;
}
function seedForecastHours(sourceId, cycles, queryParams, expires) {
    for (const cycle of cycles) {
        if (!Array.isArray(cycle.keys) || cycle.keys.length !== cycle.fhrs.length) continue;
        inventoryCache.put(fhrsURL(sourceId, cycle.cycle, queryParams), {...cycle, source_id: sourceId}, expires);
    }
}


function _appendQueryParams(url, queryParams = {}) {
    Object.entries(queryParams || {}).forEach(([k, v]) => {
        if (v === undefined || v === null || v === '') return;
        if (Array.isArray(v)) {
            url.searchParams.set(k, v.join(','));
            return;
        }
        url.searchParams.set(k, String(v));
    });
}

// ---------------------------------------------------------------------------
// Category constants
// ---------------------------------------------------------------------------
const DataCategory = Object.freeze({
    MODEL_DET:    'MODEL_DET',
    MODEL_ENS:    'MODEL_ENS',
    ANALYSIS:     'ANALYSIS',
    SATELLITE:    'SATELLITE',
    RADAR_MOSAIC: 'RADAR_MOSAIC',
    RADAR_NEXRAD: 'RADAR_NEXRAD',
    OBS_UPPERAIR: 'OBS_UPPERAIR',
    OBS_SURFACE:  'OBS_SURFACE',
    MISC:         'MISC',
});

const DataCategoryLabel = Object.freeze({
    MODEL_DET:    'Deterministic Models',
    MODEL_ENS:    'Ensemble Models',
    ANALYSIS:     'Analyses',
    SATELLITE:    'Satellite',
    RADAR_MOSAIC: 'Radar Mosaics',
    RADAR_NEXRAD: 'NEXRAD (Single Site)',
    OBS_UPPERAIR: 'Upper Air Observations',
    OBS_SURFACE:  'Surface Observations',
    MISC:         'Miscellaneous',
});

// ─── Sources ──────────────────────────────────────────────────────────────────
// These functions get all of the information about the sources that are available
// in the catalog.
//
// The Data Sources available are obtained upon initialization of the application, and are used to populate the
// source selection dropdowns in the UI.  
//
/**
 * List all configured data sources.
 * @returns {Promise<Array<{source_id, label, data_category, has_cycles, has_fhrs}>>}
 */
export async function listSources({timeoutMs = 10_000} = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const resp = await fetchCatalog(`${API_BASE}/sources`, {signal: controller.signal});
        if (!resp.ok) throw new Error(`listSources failed: ${resp.status}`);
        const json = await resp.json();
        return json.sources;
    } catch (error) {
        if (controller.signal.aborted) throw new Error('Data source catalog request timed out');
        throw error;
    } finally {
        clearTimeout(timer);
    }
}

/** Return the latest availability/freshness snapshot for every source. */
export async function getDatasetStatus({ refresh = false } = {}) {
    const url = new URL(`${API_BASE}/status`, window.location.origin);
    if (refresh) url.searchParams.set('refresh', 'true');
    const resp = await fetchCatalog(url.toString());
    if (!resp.ok) throw new Error(`getDatasetStatus failed: ${resp.status}`);
    return resp.json();
}

// ─── Valid times (analysis / observation sources) ─────────────────────────────
// These functions get the available valid-time keys for an observations or analysis
// source such as:
//
//  - SURFACE_OBS
//  - Hourly Mesoanalysis
//  - Upper air observations
// 
// which are used to fetch data for that source. The keys are typically timestamps in ISO format,
// but they can be any string that uniquely identifies a dataset for a given source.

/**
 * List available valid-time keys for a non-forecast source.
 * @param {string} sourceId
 * @param {{after?: string, before?: string, limit?: number}} [opts]
 * @returns {Promise<string[]>}  array of key strings, newest first
 */
export async function listTimes(sourceId, opts = {}) {
    const url = new URL(`${API_BASE}/${sourceId}/times`, window.location.origin);
    if (opts.after)  url.searchParams.set('after',  opts.after);
    if (opts.before) url.searchParams.set('before', opts.before);
    if (opts.limit)  url.searchParams.set('limit',  opts.limit);
    _appendQueryParams(url, opts.queryParams);
    const resp = await fetchCatalog(url.toString());
    if (!resp.ok) throw new Error(`listTimes(${sourceId}) failed: ${resp.status}`);
    const json = await resp.json();
    return json.times.map(t => t.key);
}

/**
 * List available times with full metadata (key, valid_time, cycle, fhr).
 *
 * Same API call as listTimes(), but returns the complete time objects instead
 * of just key strings.  Used by appController for time-matching frames to
 * actual API keys.
 *
 * @param {string} sourceId
 * @param {{after?: string, before?: string, limit?: number}} [opts]
 * @returns {Promise<Array<{key: string, valid_time: string, cycle: string|null, fhr: number|null}>>}
 */
export async function listTimesDetailed(sourceId, opts = {}) {
    const url = new URL(`${API_BASE}/${sourceId}/times`, window.location.origin);
    if (opts.after)  url.searchParams.set('after',  opts.after);
    if (opts.before) url.searchParams.set('before', opts.before);
    if (opts.limit)  url.searchParams.set('limit',  opts.limit);
    _appendQueryParams(url, opts.queryParams);
    return (await inventoryJSON(url)).times;
}

/** Read a time window without silently truncating dense imagery inventories. */
export async function listTimesInRange(sourceId, opts = {}) {
    const limit = 2000;
    const times = new Map();
    let before = opts.before;
    while (true) {
        const page = await listTimesDetailed(sourceId, {...opts, before, limit});
        if (opts.isCurrent && !opts.isCurrent()) return [];
        for (const time of page) times.set(time.key, time);
        if (page.length < limit) break;
        const oldest = Math.min(...page.map(time => new Date(time.valid_time).getTime()));
        const nextBefore = oldest - 1; // API bounds are inclusive.
        if (!Number.isFinite(nextBefore) || (before && nextBefore >= new Date(before).getTime())) {
            throw new Error(`Time inventory for ${sourceId} did not advance`);
        }
        if (opts.after && nextBefore < new Date(opts.after).getTime()) break;
        before = new Date(nextBefore).toISOString();
    }
    return [...times.values()].sort((a, b) => new Date(b.valid_time) - new Date(a.valid_time));
}

/**
 * Get the most recent available key for a source.
 * @param {string} sourceId
 * @returns {Promise<string>}
 */
export async function latestTime(sourceId, opts = {}) {
    const url = new URL(`${API_BASE}/${sourceId}/times/latest`, window.location.origin);
    _appendQueryParams(url, opts.queryParams);
    const resp = await fetchCatalog(url.toString());
    if (!resp.ok) throw new Error(`latestTime(${sourceId}) failed: ${resp.status}`);
    const json = await resp.json();
    return json.latest.key;
}

/**
 * Find the key nearest to a target key.  This is a time matching function for sources
 * that have valid-time keys.  The API will return the key that is closest to the 
 * target key, within a specified window of hours.
 * 
 * TODO: Add a direction parameter to allow searching only forward, only backward, 
 * or both directions in time.
 * 
 * @param {string} sourceId
 * @param {string} targetKey
 * @param {number} [windowHours=3]
 * @returns {Promise<string>}
 */
export async function nearestTime(sourceId, targetKey, windowHours = 3, opts = {}) {
    const url = new URL(`${API_BASE}/${sourceId}/times/nearest`, window.location.origin);
    url.searchParams.set('target', targetKey);
    url.searchParams.set('window_hours', windowHours);
    _appendQueryParams(url, opts.queryParams);
    const resp = await fetchCatalog(url.toString());
    if (!resp.ok) throw new Error(`nearestTime(${sourceId}/${targetKey}) failed`);
    const json = await resp.json();
    return json.matched_key;
}

// ─── Cycles and forecast hours (NWP forecast sources) ─────────────────────────
// These functions get the available valid-time keys for NWP forecast sources such as:
//
//  - GEFS
//  - HREF
//  - ECMWF High Resolution
// 
// which are used to fetch data for that source. The keys are typically timestamps in ISO format,
// but they can be any string that uniquely identifies a dataset for a given source.

/**
 * List available model cycles.
 *
 * @param {string} sourceId
 * @param {{after?: string, before?: string, limit?: number}} [opts]
 * @returns {Promise<Array<{cycle, cycle_time, fhr_count, fhr_min, fhr_max, fhrs}>>}
 */
export async function listCycles(sourceId, opts = {}) {
    const url = new URL(`${API_BASE}/${sourceId}/cycles`, window.location.origin);
    if (opts.after)  url.searchParams.set('after',  opts.after);
    if (opts.before) url.searchParams.set('before', opts.before);
    if (opts.limit)  url.searchParams.set('limit',  opts.limit ?? 10);
    _appendQueryParams(url, opts.queryParams);
    const variables = String(opts.queryParams?.variables ?? '').split(',').filter(Boolean);
    if (variables.length) {
        const broadURL = new URL(url);
        broadURL.searchParams.delete('variables');
        if (opts.sharedInventory && !inventoryCache.peek(broadURL)) await inventoryJSON(broadURL);
        const broad = inventoryCache.peek(broadURL);
        const cycles = broad && restrictCycles(broad.value.cycles, variables);
        if (cycles) {
            inventoryCache.put(url, {cycles}, broad.expires);
            seedForecastHours(sourceId, cycles, opts.queryParams, broad.expires);
            return cycles;
        }
    }
    const json = await inventoryJSON(url);
    seedForecastHours(sourceId, json.cycles, opts.queryParams, inventoryCache.peek(url)?.expires);
    return json.cycles;
}

/**
 * Get the most recent available cycle and its forecast hours.
 *
 * This is the primary call made when a forecast source slot is first added.
 *
 * @param {string} sourceId
 * @returns {Promise<{cycle, cycle_time, fhrs, fhr_min, fhr_max, fhr_count}>}
 */
export async function latestCycle(sourceId, opts = {}) {
    const url = new URL(`${API_BASE}/${sourceId}/cycles/latest`, window.location.origin);
    _appendQueryParams(url, opts.queryParams);
    const resp = await fetchCatalog(url.toString());
    if (!resp.ok) throw new Error(`latestCycle(${sourceId}) failed: ${resp.status}`);
    return await resp.json();
}

/**
 * Get forecast hours available for a specific cycle.
 *
 * Pass fhrMin / fhrMax to restrict the range returned.
 * Pass fhrs: 'all' in views.js — this function fetches the real list.
 *
 * @param {string} sourceId
 * @param {string} cycle       e.g. '2025030218'
 * @param {{fhrMin?: number, fhrMax?: number}} [opts]
 * @returns {Promise<{fhrs: number[], keys: string[], fhr_min, fhr_max, fhr_count}>}
 */
export async function listFhrs(sourceId, cycle, opts = {}) {
    const url = new URL(
        `${API_BASE}/${sourceId}/cycles/${cycle}/fhrs`,
        window.location.origin
    );
    if (opts.fhrMin != null) url.searchParams.set('fhr_min', opts.fhrMin);
    if (opts.fhrMax != null) url.searchParams.set('fhr_max', opts.fhrMax);
    _appendQueryParams(url, opts.queryParams);
    return inventoryJSON(url);
}

// ─── Grid info ────────────────────────────────────────────────────────────────

/**
 * Fetch the grid descriptor for a source from the API.
 *
 * Returns a GridInfo object:
 *   { grid_type, ni, nj, lat_min, lat_max, lon_min, lon_max, dx, dy, proj_params }
 *
 * Cache the result — the grid geometry never changes for a given source.
 *
 * @param {string} sourceId
 * @param {{key?: string, cycle?: string, fhr?: number, variable?: string}} [opts]
 * @returns {Promise<object>}  GridInfo dict
 */
export async function fetchGridInfo(sourceId, opts = {}) {
    const url = new URL(`${API_BASE}/${sourceId}/grid_info`, window.location.origin);
    if (opts.key)      url.searchParams.set('key',      opts.key);
    if (opts.cycle)    url.searchParams.set('cycle',    opts.cycle);
    if (opts.fhr)      url.searchParams.set('fhr',      opts.fhr);
    if (opts.variable) url.searchParams.set('variable', opts.variable);
    const resp = await fetchCatalog(url.toString());
    if (!resp.ok) throw new Error(`fetchGridInfo(${sourceId}) failed: ${resp.status}`);
    const json = await resp.json();
    return json.grid;
}

// ─── Grid info cache ──────────────────────────────────────────────────────────
// Cache by source and field: SPC companions have a different grid from the
// native ensemble fields even though they share a source ID.
const _gridInfoCache = new Map();

export async function fetchGridInfoCached(sourceId, opts = {}) {
    const cacheKey = `${sourceId}:${opts.variable ?? ''}`;
    if (_gridInfoCache.has(cacheKey)) {
        return _gridInfoCache.get(cacheKey);
    }
    const info = await fetchGridInfo(sourceId, opts);
    _gridInfoCache.set(cacheKey, info);
    return info;
}

// ─── Server-side time matching ────────────────────────────────────────────────

/**
 * Ask the backend to build a complete dominant→secondary time-match map.
 *
 * This replaces N separate /catalog/{source}/times/nearest calls with a
 * single POST that the server resolves from its full directory listings.
 *
 * @param {string}   dominantSourceId     - e.g. 'MRMS_CONUS_MergedBaseReflectivityQC'
 * @param {string[]} secondarySourceIds   - e.g. ['LIGHTNING', 'SURFACE_OBS']
 * @param {string[]} dominantKeys         - e.g. ['20260418_1926']
 * @param {number}   [windowHours=3]      - match tolerance (±hours)
 * @returns {Promise<{
 *   dominant_source_id: string,
 *   secondary_source_ids: string[],
 *   dominant_key_count: number,
 *   map: Record<string, Record<string, string|null>>,
 *   matched_times: Record<string, Record<string, string|null>>
 * }>}
 */
export async function buildTimemap(dominantSourceId, secondarySourceIds, dominantKeys, windowHours = 3) {
    const resp = await fetchCatalog('/api/v1/timematch/build_map', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            dominant_source_id:   dominantSourceId,
            secondary_source_ids: secondarySourceIds,
            dominant_keys:        dominantKeys,
            window_hours:         windowHours,
        }),
    }, {source: dominantSourceId});
    if (!resp.ok) throw new Error(`buildTimemap failed: ${resp.status}`);
    return resp.json();
}
