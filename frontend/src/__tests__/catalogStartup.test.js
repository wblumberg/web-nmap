import {afterEach, describe, expect, it, vi} from 'vitest';
import {listSources} from '../services/api/catalogClient.js';

afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

describe('startup catalog request', () => {
    it('aborts a stalled response and releases the timeout', async () => {
        vi.useFakeTimers();
        let signal;
        vi.stubGlobal('fetch', vi.fn((_url, options) => {
            signal = options.signal;
            return new Promise((_resolve, reject) => signal.addEventListener('abort',
                () => reject(new DOMException('Aborted', 'AbortError'))));
        }));
        const request = listSources({timeoutMs: 100});
        const result = expect(request).rejects.toThrow('catalog request timed out');
        await vi.advanceTimersByTimeAsync(100);
        await result;
        expect(signal.aborted).toBe(true);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('also bounds a response that stalls while reading JSON', async () => {
        vi.useFakeTimers();
        vi.stubGlobal('fetch', vi.fn(async (_url, {signal}) => ({
            ok: true,
            json: () => new Promise((_resolve, reject) => signal.addEventListener('abort',
                () => reject(new DOMException('Aborted', 'AbortError')))),
        })));
        const result = expect(listSources({timeoutMs: 100})).rejects.toThrow('catalog request timed out');
        await vi.advanceTimersByTimeAsync(100);
        await result;
        expect(vi.getTimerCount()).toBe(0);
    });

    it('returns sources and removes its timer after success or an HTTP error', async () => {
        vi.useFakeTimers();
        vi.stubGlobal('fetch', vi.fn()
            .mockResolvedValueOnce({ok: true, json: async () => ({sources: [{source_id: 'SHIP'}]})})
            .mockResolvedValueOnce({ok: false, status: 503}));
        await expect(listSources()).resolves.toEqual([{source_id: 'SHIP'}]);
        await expect(listSources()).rejects.toThrow('listSources failed: 503');
        expect(vi.getTimerCount()).toBe(0);
    });
});
