// Shared by the main thread and each decode worker (each owns its own cache).
const responseCacheHits = new WeakMap();

export function isZarrMetadataUrl(value) {
    return /\/(?:\.zarray|\.zattrs|\.zgroup|\.zmetadata|zarr\.json)$/.test(new URL(value).pathname);
}

export function zarrMetadataCacheKey(value) {
    const url = new URL(value);
    // Only virtual forecast stores share metadata between hours. Keep analysis
    // frames, origins, cycles, variables and query/revision parameters distinct.
    url.pathname = url.pathname.replace(
        /(\/api\/v1\/zarr\/[^/]+\/[^/]+\/fhr\/)\d+(?:\.\d+)?\//,
        '$1{fhr}/',
    );
    return url.href;
}

export const wasZarrMetadataCacheHit = response => responseCacheHits.get(response) === true;

function freshnessMs(response, maximumMs) {
    const control = response.headers.get('cache-control') || '';
    if (/(?:^|,)\s*(?:no-store|no-cache)\b/i.test(control)) return 0;
    const maxAge = control.match(/(?:^|,)\s*max-age\s*=\s*"?(\d+)"?/i);
    const age = Number(response.headers.get('age')) || 0;
    return Math.min(maximumMs, Math.max(0, (maxAge ? Number(maxAge[1]) * 1000 : maximumMs) - age * 1000));
}

function validConsolidatedIndex(bytes) {
    try {
        const index = JSON.parse(new TextDecoder().decode(bytes));
        return index?.zarr_consolidated_format === 1 && index.metadata !== null &&
            typeof index.metadata === 'object' && !Array.isArray(index.metadata);
    } catch {
        return false;
    }
}

export function createZarrMetadataFetch({maxEntries = 256, maxAgeMs = 300000,
    fetcher = request => fetch(request), now = () => Date.now()} = {}) {
    const cache = new Map();
    return async request => {
        if (request.method !== 'GET' || !isZarrMetadataUrl(request.url) ||
            ['no-store', 'reload', 'no-cache'].includes(request.cache)) return fetcher(request);
        const key = zarrMetadataCacheKey(request.url);
        let entry = cache.get(key);
        if (entry && entry.expiresAt <= now()) {cache.delete(key); entry = null;}
        const hit = Boolean(entry);
        if (!entry) {
            entry = {expiresAt: Infinity};
            entry.pending = (async () => {
                const response = await fetcher(request);
                const bytes = await response.arrayBuffer();
                // Virtual forecast stores intentionally expose v2 metadata.
                // Briefly retain their expected v3-detection 404 to avoid one
                // probe per field/frame, while allowing it to be retried soon.
                const formatProbe = response.status === 404 &&
                    /\/fhr\/\d+(?:\.\d+)?\/(?:[^/]+\/)?zarr\.json$/.test(new URL(request.url).pathname);
                // A successful HTML/error/truncated index must not pin the
                // fallback path in memory for the metadata TTL.
                const invalidIndex = new URL(request.url).pathname.endsWith('/.zmetadata') &&
                    !validConsolidatedIndex(bytes);
                const lifetime = response.ok ? (invalidIndex ? 0 : freshnessMs(response, maxAgeMs))
                    : formatProbe ? freshnessMs(response, Math.min(5000, maxAgeMs)) : 0;
                entry.expiresAt = now() + lifetime;
                if (!lifetime && cache.get(key) === entry) cache.delete(key);
                return {status: response.status, headers: [...response.headers], bytes};
            })().catch(error => {
                if (cache.get(key) === entry) cache.delete(key);
                throw error;
            });
            cache.set(key, entry);
            while (cache.size > maxEntries) cache.delete(cache.keys().next().value);
        }
        const cached = await entry.pending;
        const response = new Response([204, 205, 304].includes(cached.status) ? null : cached.bytes.slice(0), {
            status: cached.status, headers: cached.headers,
        });
        responseCacheHits.set(response, hit);
        return response;
    };
}
