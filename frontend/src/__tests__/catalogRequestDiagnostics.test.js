import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {fetchCatalog} from '../services/api/catalogRequestDiagnostics.js';
import {clearDiagnosticEvents, getDiagnosticEvents, getZarrDeliveryRequests} from '../services/mapDiagnostics.js';

beforeEach(() => clearDiagnosticEvents());
afterEach(() => vi.unstubAllGlobals());

it('records headers, body and JSON phases with correlation, excluding query values', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"times":[]}', {headers: {'x-webnmap-request-id':'request-1'}})));
    const response = await fetchCatalog('http://localhost/api/v1/catalog/SFCOA/times?token=private');
    expect(getDiagnosticEvents()).toHaveLength(0);
    await expect(response.json()).resolves.toEqual({times: []});
    const events = getDiagnosticEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({type:'catalog-request',source:'SFCOA',operation:'times',status:200,
        path:'/api/v1/catalog/SFCOA/times',backendRequestId:'request-1'});
    for (const key of ['headersMs','bodyReadMs','parseMs','durationMs']) expect(events[0][key]).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(events)).not.toContain('private');
    expect(getZarrDeliveryRequests()).toHaveLength(0);
});

it('reports HTTP, malformed JSON, and network errors exactly once', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response('down', {status:503}))
        .mockResolvedValueOnce(new Response('invalid')).mockRejectedValueOnce(Error('offline')));
    expect((await fetchCatalog('/api/v1/catalog/status')).ok).toBe(false);
    await expect((await fetchCatalog('/api/v1/catalog/sources')).json()).rejects.toThrow();
    await expect(fetchCatalog('/api/v1/catalog/sources')).rejects.toThrow('offline');
    expect(getDiagnosticEvents()).toHaveLength(3);
    expect(getDiagnosticEvents()[1].error).toBeTruthy();
    expect(getDiagnosticEvents()[2].error).toBe('offline');
});
