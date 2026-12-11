import {backingBuffer} from './arrayBufferBytes.js';
import {validatePreparationConcurrency} from './framePreparation.js';

/**
 * Run frame fetches through a bounded rolling pipeline.
 *
 * Requests overlap up to `networkConcurrency`. Preparation is serial unless
 * a larger preparation window is explicitly enabled by a caller with ordered frame
 * publication. The first callback always finishes alone. Active preparation
 * remains charged against settled count/byte backpressure until it completes.
 */

export const DEFAULT_FRAME_PIPELINE_OPTIONS = Object.freeze({
    networkConcurrency: 4,
    maxBufferedItems: 3,
    maxBufferedBytes: 128 * 1024 * 1024,
});

/** Give pending worker messages, input, and a browser paint an opportunity to run. */
export async function yieldToBrowser() {
    const requestedAt = performance.now();
    if (typeof requestAnimationFrame === 'function' &&
        (typeof document === 'undefined' || document.visibilityState !== 'hidden')) {
        await new Promise(resolve => requestAnimationFrame(() => resolve()));
    }
    await new Promise(resolve => setTimeout(resolve, 0));
    return performance.now() - requestedAt;
}

/** Estimate the typed-array memory retained by a fetched frame result. */
export function estimateFrameBytes(value, seen = new Set(), seenBuffers = new Set()) {
    if (value == null || typeof value !== 'object' || seen.has(value)) return 0;
    seen.add(value);

    const buffer = backingBuffer(value);
    if (buffer) {
        if (seenBuffers.has(buffer)) return 0;
        seenBuffers.add(buffer);
        return buffer.byteLength;
    }
    if (value instanceof Map) return [...value].reduce((sum, entry) =>
        sum + estimateFrameBytes(entry, seen, seenBuffers), 0);
    if (value instanceof Set) return [...value].reduce((sum, child) =>
        sum + estimateFrameBytes(child, seen, seenBuffers), 0);

    let total = 0;
    for (const child of Object.values(value)) {
        total += estimateFrameBytes(child, seen, seenBuffers);
    }
    return total;
}

/**
 * @template T,R
 * @param {T[]} items
 * @param {(item:T, index:number) => Promise<R>} fetchItem
 * @param {(result:R, item:T, index:number) => (void|Promise<void>)} prepareItem
 * @param {object} [options]
 */
export async function runRollingFramePipeline(items, fetchItem, prepareItem, options = {}) {
    if (!items.length) return;

    const networkConcurrency = Math.max(
        1,
        Math.floor(options.networkConcurrency ?? DEFAULT_FRAME_PIPELINE_OPTIONS.networkConcurrency),
    );
    const maxBufferedItems = Math.max(
        1,
        Math.floor(options.maxBufferedItems ?? DEFAULT_FRAME_PIPELINE_OPTIONS.maxBufferedItems),
    );
    const maxBufferedBytes = Math.max(
        1,
        options.maxBufferedBytes ?? DEFAULT_FRAME_PIPELINE_OPTIONS.maxBufferedBytes,
    );
    const estimateBytes = options.estimateBytes ?? estimateFrameBytes;
    if (![networkConcurrency, maxBufferedItems, maxBufferedBytes].every(Number.isFinite)) {
        throw new Error('Frame pipeline limits must be finite');
    }
    const onError = options.onError ?? (() => {});
    const prepareConcurrency = validatePreparationConcurrency(options.prepareConcurrency ?? 1);
    const preparations = [];
    const requests = new Map();
    let nextToLaunch = 0, activeFetches = 0, activePreparations = 0;
    let settledItems = 0, settledBytes = 0, stopping = false, failure = null;
    const stats = {peakActiveFetches: 0, peakOutstandingItems: 0, peakBufferedBytes: 0};
    const sample = () => {
        stats.peakActiveFetches = Math.max(stats.peakActiveFetches, activeFetches);
        stats.peakOutstandingItems = Math.max(stats.peakOutstandingItems, requests.size + activePreparations);
        stats.peakBufferedBytes = Math.max(stats.peakBufferedBytes, settledBytes);
    };
    const launch = index => {
        activeFetches++;
        const request = Promise.resolve()
            .then(() => fetchItem(items[index], index))
            .then(value => {
                const bytes = estimateBytes(value);
                if (!Number.isFinite(bytes) || bytes < 0) throw Error('Invalid estimated frame byte size');
                return {status: 'fulfilled', value, bytes};
            })
            .catch(reason => ({status: 'rejected', reason, bytes: 0}))
            .then(outcome => {
                activeFetches--;
                settledItems++;
                settledBytes += outcome.bytes;
                sample();
                // A completed fetch is buffered work, not an occupied fetch
                // slot. Refill even while the ordered consumer waits on a head.
                fillNetworkSlots();
                return outcome;
            });
        requests.set(index, request);
        sample();
    };
    const fillNetworkSlots = () => {
        while (!stopping && nextToLaunch < items.length &&
            activeFetches < networkConcurrency &&
            requests.size + activePreparations < maxBufferedItems &&
            settledItems < maxBufferedItems && settledBytes < maxBufferedBytes) {
            launch(nextToLaunch++);
        }
    };
    const observePreparation = async promise => {
        const completed = await promise;
        if (!completed.ok) throw completed.error;
    };

    fillNetworkSlots();
    try {
        for (let index = 0; index < items.length; index++) {
            while (!requests.has(index)) {
                if (failure) throw failure;
                fillNetworkSlots();
                if (requests.has(index)) break;
                if (!preparations.length) throw Error('Frame pipeline cannot admit the next frame');
                await observePreparation(preparations.shift());
            }
            const outcome = await requests.get(index);
            if (failure) throw failure;
            requests.delete(index);
            activePreparations++;
            const preparing = Promise.resolve().then(async () => {
                if (outcome.status === 'fulfilled') await prepareItem(outcome.value, items[index], index);
                else await onError(outcome.reason, items[index], index);
            }).catch(error => {
                stopping = true;
                failure = error;
                throw error;
            }).finally(() => {
                activePreparations--;
                settledItems--;
                settledBytes -= outcome.bytes;
                fillNetworkSlots();
            });
            preparations.push(preparing.then(() => ({ok: true}), error => {
                stopping = true;
                failure = error;
                return {ok: false, error};
            }));
            // Preserve bootstrap and ordered preparation windows. Network
            // lookahead remains independent, bounded by count and byte pressure.
            if (index === 0 || preparations.length >= prepareConcurrency) {
                await observePreparation(preparations.shift());
            }
            await yieldToBrowser();
            fillNetworkSlots();
        }
        for (const preparing of preparations) await observePreparation(preparing);
        return stats;
    } finally {
        stopping = true;
        // No completion callback may refill after failure or outlive the stream.
        await Promise.all(preparations);
        await Promise.all(requests.values());
    }
}
