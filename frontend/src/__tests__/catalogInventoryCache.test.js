import {afterEach, describe, expect, it, vi} from 'vitest';
import {createCatalogInventoryCache, restrictCycles} from '../services/api/catalogInventoryCache.js';
import {listCycles, listFhrs} from '../services/api/catalogClient.js';

afterEach(() => vi.unstubAllGlobals());
const cycle = {cycle: '2026120200', cycle_time: '2026-12-02T00:00:00Z',
    fhrs: [0, .25, 1, 2], keys: ['zero', 'quarter', 'one', 'two'],
    field_hours: {reflectivity: [0, .25, 1, 2], pressure: [0, 1, 2], cape: [1, 2]},
    local_progress: {available: 4, expected: 4}};

describe('catalog inventory reuse', () => {
    it('shares pending requests, normalizes variable order, expires, and keeps other parameters separate', async () => {
        let time = 0;
        const cache = createCatalogInventoryCache({now: () => time, ttlMs: 15});
        const fetcher = vi.fn(async () => ({fhrs: [0, 1]}));
        await Promise.all([cache.read('https://example.test/cycles?variables=b,a', fetcher),
            cache.read('https://example.test/cycles?variables=a,b', fetcher)]);
        expect(fetcher).toHaveBeenCalledTimes(1);
        await cache.read('https://example.test/cycles?variables=a,b&member=2', fetcher);
        time = 16;
        await cache.read('https://example.test/cycles?variables=b,a', fetcher);
        expect(fetcher).toHaveBeenCalledTimes(3);
    });
    it('retries errors and bounds retained inventories', async () => {
        const cache = createCatalogInventoryCache({maxEntries: 1});
        await expect(cache.read('https://example.test/a', () => Promise.reject(Error('offline')))).rejects.toThrow();
        await expect(cache.read('https://example.test/a', () => [1])).resolves.toEqual([1]);
        cache.put('https://example.test/b', [2]);
        expect(cache.peek('https://example.test/a')).toBeNull();
    });
    it('invalidates a source time inventory without discarding unrelated model inventories', async () => {
        const cache = createCatalogInventoryCache();
        const times = 'https://example.test/catalog/GOES/times';
        const cycles = 'https://example.test/catalog/GEFS/cycles';
        cache.put(times, {times: ['old']}); cache.put(cycles, {cycles: ['run']});
        cache.invalidate(url => new URL(url).pathname.endsWith('/GOES/times'));
        expect(cache.peek(times)).toBeNull();
        expect(cache.peek(cycles).value).toEqual({cycles: ['run']});
        const fetcher = vi.fn(async () => ({times: ['new']}));
        expect(await cache.read(times, fetcher)).toEqual({times: ['new']});
        expect(fetcher).toHaveBeenCalledOnce();
    });
    it('uses field intersections, retains real keys and fractional hours, and does not guess unsupported inventories', () => {
        const restricted = restrictCycles([cycle], ['pressure', 'cape'])[0];
        expect(restricted.fhrs).toEqual([1, 2]);
        expect(restricted.keys).toEqual(['one', 'two']);
        expect(restricted.local_progress).toBeUndefined();
        expect(restrictCycles([cycle], ['missing'])).toEqual([]);
        expect(restrictCycles([{fhrs: [0]}], ['pressure'])).toBeNull();
        expect(cycle.fhrs).toEqual([0, .25, 1, 2]);
    });
    it('reuses a broad cycle request for product cycles and the manager forecast hours without another HTTP request', async () => {
        vi.stubGlobal('window', {location: {origin: 'https://inventory-test.test'}});
        const fetch = vi.fn(async () => new Response(JSON.stringify({cycles: [cycle]})));
        vi.stubGlobal('fetch', fetch);
        const options = {limit: 20, sharedInventory: true, queryParams: {variables: 'pressure'}};
        const [broad, filtered] = await Promise.all([listCycles('CACHE_TEST', {limit: 20}), listCycles('CACHE_TEST', options)]);
        expect(broad[0].fhrs).toEqual([0, .25, 1, 2]);
        expect(filtered[0].fhrs).toEqual([0, 1, 2]);
        const hours = await listFhrs('CACHE_TEST', cycle.cycle, {queryParams: {variables: 'pressure'}});
        expect(hours.keys).toEqual(['zero', 'one', 'two']);
        expect(fetch).toHaveBeenCalledTimes(1);
        await listFhrs('CACHE_TEST', cycle.cycle, {queryParams: {variables: 'other'}});
        expect(fetch).toHaveBeenCalledTimes(2);
    });
});
