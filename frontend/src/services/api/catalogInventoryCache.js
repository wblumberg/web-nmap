/** Short-lived, bounded inventory cache. Failed requests are never retained. */
export function createCatalogInventoryCache({ttlMs = 15000, maxEntries = 128, now = () => Date.now()} = {}) {
    const entries = new Map(), pending = new Map();
    const key = url => {
        const value = new URL(url);
        if (value.searchParams.has('variables')) value.searchParams.set('variables',
            [...new Set(value.searchParams.get('variables').split(',').filter(Boolean))].sort().join(','));
        value.searchParams.sort();
        return value.toString();
    };
    function put(url, value, expires = now() + ttlMs) {
        const id = key(url);
        entries.delete(id);
        entries.set(id, {value, expires});
        while (entries.size > maxEntries) entries.delete(entries.keys().next().value);
    }
    function peek(url) {
        const entry = entries.get(key(url));
        return entry && entry.expires > now() ? entry : null;
    }
    return {put, peek,
        invalidate(matches) {
            for (const id of entries.keys()) if (matches(id)) entries.delete(id);
        },
        async read(url, fetcher) {
            const cached = peek(url);
            if (cached) return cached.value;
            const id = key(url);
            if (pending.has(id)) return pending.get(id);
            const promise = Promise.resolve().then(fetcher).then(value => {put(url, value); return value;})
                .finally(() => pending.delete(id));
            pending.set(id, promise);
            return promise;
        },
    };
}

/** Restrict a complete model inventory without requesting the same run again. */
export function restrictCycles(cycles, variables) {
    if (!cycles.every(cycle => cycle.field_hours)) return null;
    return cycles.flatMap(cycle => {
        const fhrs = cycle.fhrs.filter(hour => variables.every(field => cycle.field_hours[field]?.includes(hour)));
        if (!fhrs.length) return [];
        const keys = cycle.keys?.filter((_, index) => fhrs.includes(cycle.fhrs[index]));
        const result = {...cycle, fhrs, keys, fhr_count: fhrs.length, fhr_min: fhrs[0], fhr_max: fhrs.at(-1)};
        // When initialization-only gaps change expected counts, a broad-run
        // progress denominator cannot describe this product reliably.
        if (fhrs.length !== cycle.fhrs.length) delete result.local_progress;
        return [result];
    });
}
