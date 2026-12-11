import {afterEach, expect, it, vi} from 'vitest';
import {createSourceCatalogRecovery} from '../services/sourceCatalogRecovery.js';

afterEach(() => vi.useRealTimers());
function recovery(load) {
    const callbacks = {loading: vi.fn(), ready: vi.fn(), failed: vi.fn()};
    return {...callbacks, controller: createSourceCatalogRecovery({load, ...callbacks})};
}

it('recovers after a transient failure without another page load', async () => {
    vi.useFakeTimers();
    const load = vi.fn().mockRejectedValueOnce(Error('catalog request timed out')).mockResolvedValueOnce([{source_id:'GOES'}]);
    const r = recovery(load);
    await r.controller.refresh();
    expect(r.failed).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(2000);
    expect(r.ready).toHaveBeenCalledWith([{source_id:'GOES'}]);
    expect(load).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
});

it('shares in-flight retries and cancels a scheduled retry when the user retries', async () => {
    vi.useFakeTimers();
    let finish;
    const load = vi.fn().mockRejectedValueOnce(Error('offline')).mockImplementationOnce(() => new Promise(resolve => {finish = resolve;}));
    const r = recovery(load);
    await r.controller.refresh();
    const one = r.controller.refresh({manual:true}), two = r.controller.refresh({manual:true});
    expect(one).toBe(two);
    await Promise.resolve();
    finish([]);
    await one;
    await vi.advanceTimersByTimeAsync(10000);
    expect(load).toHaveBeenCalledTimes(2);
});

it('bounds automatic attempts but allows a later manual recovery', async () => {
    vi.useFakeTimers();
    const load = vi.fn().mockRejectedValue(Error('offline'));
    const r = recovery(load);
    await r.controller.refresh();
    await vi.advanceTimersByTimeAsync(20000);
    expect(load).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
    load.mockResolvedValueOnce([{source_id:'RRFS'}]);
    await r.controller.refresh({manual:true});
    expect(r.ready).toHaveBeenCalledWith([{source_id:'RRFS'}]);
});
