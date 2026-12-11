import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

let client;
const collection = () => ({type:'FeatureCollection', features:[], webnmap:{exported_by:'unverified'}});
const profile = () => new Response(JSON.stringify({enabled:true, user:{id:'server-user',email:'user@example.com'}}),
    {headers:{'Content-Type':'application/json'}});

beforeEach(async () => {
    vi.resetModules();
    client = await import('../services/accountClient.js');
});
afterEach(() => {vi.unstubAllGlobals(); vi.useRealTimers();});

describe('Access account and attributed exports', () => {
    it('uses the verified backend export and sends no browser-selected identity', async () => {
        const fetcher = vi.fn().mockResolvedValueOnce(profile()).mockResolvedValueOnce(
            new Response('{"server":"stamp"}', {status:201,headers:{'Content-Type':'application/geo+json','X-WebNMAP-Export-ID':'saved-id'}}));
        vi.stubGlobal('fetch',fetcher);
        const result = await client.productExportBlob(collection());
        expect(result.attributed).toBe(true);
        expect(result.exportId).toBe('saved-id');
        expect(await result.blob.text()).toContain('server');
        expect(fetcher.mock.calls[1][0]).toBe('/api/v1/product-exports');
        expect(fetcher.mock.calls[1][1].body).not.toContain('server-user');
        expect(fetcher.mock.calls[1][1].credentials).toBe('same-origin');
        expect(fetcher.mock.calls[1][1].cache).toBe('no-store');
    });

    it('keeps local development exports available only when the API explicitly disables accounts', async () => {
        const fetcher = vi.fn().mockResolvedValue(new Response('{"enabled":false,"user":null}',{headers:{'Content-Type':'application/json'}}));
        vi.stubGlobal('fetch',fetcher);
        const result = await client.productExportBlob(collection());
        expect(result.attributed).toBe(false);
        expect(JSON.parse(await result.blob.text())).not.toHaveProperty('webnmap');
        expect(fetcher).toHaveBeenCalledTimes(1);
    });

    it.each([401,403,503])('never falls back to an unsigned export after account HTTP %s', async status => {
        vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response('{}',{status})));
        await expect(client.productExportBlob(collection())).rejects.toThrow();
    });

    it('never falls back after an export fails to save', async () => {
        vi.stubGlobal('fetch',vi.fn().mockResolvedValueOnce(profile()).mockResolvedValueOnce(
            new Response('{"detail":"Unable to save"}',{status:503,headers:{'Content-Type':'application/json'}})));
        await expect(client.productExportBlob(collection())).rejects.toThrow('Unable to save');
    });

    it('rejects a login page instead of treating it as a user account or export', async () => {
        vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response('<html>Sign in</html>',{headers:{'Content-Type':'text/html'}})));
        await expect(client.productExportBlob(collection())).rejects.toThrow(/sign in/);
    });

    it('bounds a profile response that stalls while its body is read', async () => {
        vi.useFakeTimers();
        vi.stubGlobal('fetch',vi.fn(async (_url,{signal}) => ({
            ok:true, headers:new Headers({'Content-Type':'application/json'}),
            json:() => new Promise((_resolve,reject) => signal.addEventListener('abort',
                () => reject(new DOMException('Aborted','AbortError')))),
        })));
        const result = expect(client.productExportBlob(collection())).rejects.toThrow('timed out');
        await vi.advanceTimersByTimeAsync(10001);
        await result;
        expect(vi.getTimerCount()).toBe(0);
    });
});
