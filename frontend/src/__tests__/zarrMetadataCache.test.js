import {describe, expect, it, vi} from 'vitest';
import {createZarrMetadataFetch, zarrMetadataCacheKey, wasZarrMetadataCacheHit} from '../services/zarrMetadataCache.js';

const base = 'https://caelumforge.org/api/v1/zarr/HRRR/2026112912';
const request = (hour, leaf = 'dewpoint/.zarray', query = '') => new Request(`${base}/fhr/${hour}/${leaf}${query}`);
const jsonResponse = (data = {shape: [2, 2]}, headers = {}) => new Response(JSON.stringify(data), {
    headers: {'cache-control': 'public, max-age=300', ...headers},
});

describe('shared Zarr metadata cache', () => {
    it('reuses fractional and integer forecast metadata, with independent response bodies', async () => {
        const fetcher = vi.fn(async () => jsonResponse());
        const fetchMetadata = createZarrMetadataFetch({fetcher});
        const first = await fetchMetadata(request(0.25));
        const second = await fetchMetadata(request(0.5));
        const third = await fetchMetadata(request(1));
        expect(fetcher).toHaveBeenCalledTimes(1);
        expect(wasZarrMetadataCacheHit(first)).toBe(false);
        expect(wasZarrMetadataCacheHit(second)).toBe(true);
        for (const response of [first, second, third]) expect(await response.json()).toEqual({shape: [2, 2]});
    });

    it('keeps origin, source, cycle, variable, revision query and analysis frame separate', () => {
        const key = zarrMetadataCacheKey(request(0.25).url);
        for (const url of [request(1).url.replace('caelumforge.org', 'other.org'),
            request(1).url.replace('/HRRR/', '/RRFS/'), request(1).url.replace('2026112912', '2026112918'),
            request(1, 'temperature/.zarray').url, request(1, 'dewpoint/.zarray', '?revision=2').url]) {
            expect(zarrMetadataCacheKey(url)).not.toBe(key);
        }
        const analysis = 'https://caelumforge.org/api/v1/zarr/GOES/20261129_1200/CMI/.zarray';
        expect(zarrMetadataCacheKey(analysis)).not.toBe(zarrMetadataCacheKey(analysis.replace('1200', '1210')));
        expect(zarrMetadataCacheKey(request(1, 'dewpoint/.zarray', '?next=/fhr/0.25/').url))
            .not.toBe(zarrMetadataCacheKey(request(1, 'dewpoint/.zarray', '?next=/fhr/0.5/').url));
    });

    it('coalesces overlapping reads before the first metadata response arrives', async () => {
        let release;
        const fetcher = vi.fn(() => new Promise(resolve => {release = resolve;}));
        const fetchMetadata = createZarrMetadataFetch({fetcher});
        const pending = [fetchMetadata(request(0.25)), fetchMetadata(request(0.5))];
        expect(fetcher).toHaveBeenCalledTimes(1);
        release(jsonResponse());
        const responses = await Promise.all(pending);
        expect(await responses[0].json()).toEqual(await responses[1].json());
        expect(wasZarrMetadataCacheHit(responses[1])).toBe(true);
    });

    it('expires metadata using its remaining HTTP lifetime and bounds long lifetimes', async () => {
        let clock = 0;
        const fetcher = vi.fn(async () => jsonResponse({}, {'cache-control': 'max-age=3600', age: '3590'}));
        const fetchMetadata = createZarrMetadataFetch({fetcher, now: () => clock});
        await fetchMetadata(request(0.25));
        clock = 9999; await fetchMetadata(request(0.5)); expect(fetcher).toHaveBeenCalledTimes(1);
        clock = 10000; await fetchMetadata(request(0.75)); expect(fetcher).toHaveBeenCalledTimes(2);
        fetcher.mockImplementation(async () => jsonResponse({}, {'cache-control': 'max-age=86400'}));
        clock = 20000; await fetchMetadata(request(1));
        clock += 300000; await fetchMetadata(request(2)); expect(fetcher).toHaveBeenCalledTimes(4);
    });

    it.each([404, 429, 500, 503])('retries failed array metadata after HTTP %s', async status => {
        const fetcher = vi.fn().mockResolvedValueOnce(new Response('not ready', {status}))
            .mockImplementation(async () => jsonResponse());
        const fetchMetadata = createZarrMetadataFetch({fetcher});
        expect((await fetchMetadata(request(0.25))).status).toBe(status);
        expect((await fetchMetadata(request(0.5))).status).toBe(200);
        expect(fetcher).toHaveBeenCalledTimes(2);
    });

    it('briefly shares expected v3 probes but retries them after five seconds', async () => {
        let clock = 0;
        const fetcher = vi.fn(async () => new Response(null, {status: 404}));
        const fetchMetadata = createZarrMetadataFetch({fetcher, now: () => clock});
        await fetchMetadata(request(0.25, 'dewpoint/zarr.json'));
        await fetchMetadata(request(0.5, 'dewpoint/zarr.json'));
        expect(fetcher).toHaveBeenCalledTimes(1);
        clock = 5000; await fetchMetadata(request(1, 'dewpoint/zarr.json'));
        expect(fetcher).toHaveBeenCalledTimes(2);
    });

    it('retries network and body-read failures', async () => {
        const fetcher = vi.fn().mockRejectedValueOnce(Error('offline'))
            .mockResolvedValueOnce({arrayBuffer: async () => {throw Error('truncated');}})
            .mockImplementation(async () => jsonResponse());
        const fetchMetadata = createZarrMetadataFetch({fetcher});
        await expect(fetchMetadata(request(0.25))).rejects.toThrow('offline');
        await expect(fetchMetadata(request(0.5))).rejects.toThrow('truncated');
        expect((await fetchMetadata(request(1))).status).toBe(200);
    });

    it.each(['no-store', 'no-cache', 'max-age=0'])('honors response %s', async control => {
        const fetcher = vi.fn(async () => jsonResponse({}, {'cache-control': control}));
        const fetchMetadata = createZarrMetadataFetch({fetcher});
        await fetchMetadata(request(0.25)); await fetchMetadata(request(0.5));
        expect(fetcher).toHaveBeenCalledTimes(2);
    });

    it('bounds cache entries and leaves chunks and explicit reloads to HTTP fetch', async () => {
        const fetcher = vi.fn(async () => jsonResponse());
        const fetchMetadata = createZarrMetadataFetch({fetcher, maxEntries: 1});
        await fetchMetadata(request(1)); await fetchMetadata(request(1, 'temperature/.zarray'));
        await fetchMetadata(request(2)); expect(fetcher).toHaveBeenCalledTimes(3);
        await fetchMetadata(request(1, 'dewpoint/0.0')); await fetchMetadata(request(1, 'dewpoint/0.0'));
        await fetchMetadata(new Request(request(1), {cache: 'reload'}));
        expect(fetcher).toHaveBeenCalledTimes(6);
    });
});
