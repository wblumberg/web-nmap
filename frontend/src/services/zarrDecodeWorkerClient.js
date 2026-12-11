const POOL_SIZE = 2;
let sequence = 0, warming = null;
const queue = [];
const slots = Array.from({length: POOL_SIZE}, (_, index) => ({
    index, worker: null, busy: false, job: null,
}));

function failWorker(slot, error) {
    const job = slot.job;
    clearTimeout(job?.timeout);
    slot.worker?.terminate();
    slot.worker = null;
    slot.busy = false;
    slot.job = null;
    warming = null;
    job?.reject(error);
    queueMicrotask(dispatch);
}

function createWorker(slot) {
    const started = performance.now();
    const worker = new Worker(new URL('../workers/zarrDecode.worker.js', import.meta.url),
        {type: 'module', name: `web-nmap-zarr-decode-${slot.index + 1}`});
    worker.onmessage = event => {
        const job = slot.job;
        if (!job || event.data?.id !== job.id) return;
        clearTimeout(job.timeout);
        const result = event.data?.result;
        if (job.request.operation === 'warmup' && result?.warmed === false) {
            failWorker(slot, new Error(result.error || 'Zarr codec warmup failed'));
            return;
        }
        if (event.data?.error) job.reject(Object.assign(new Error(event.data.error), {
            noFallback: event.data.noFallback === true, requests: event.data.requests,
        }));
        else job.resolve({...result,
            clientRequestMs: performance.now() - job.enqueuedAt,
            poolQueueMs: job.dispatchedAt - job.enqueuedAt,
            workerConstructMs: job.workerConstructMs,
            workerStartupAndQueueMs: Math.max(0, Number(result?.requestReceivedEpochMs) - Number(result?.requestPostedEpochMs)),
            messageDeliveryMs: Math.max(0, Date.now() - Number(result?.returnReadyEpochMs)),
        });
        slot.busy = false;
        slot.job = null;
        dispatch();
    };
    worker.onerror = event => {
        if (slot.worker === worker) failWorker(slot, new Error(event.message || 'Zarr decode worker failed'));
    };
    slot.worker = worker;
    return performance.now() - started;
}

function dispatch() {
    for (const slot of slots) {
        if (slot.busy) continue;
        const index = queue.findIndex(job => job.slotIndex == null || job.slotIndex === slot.index);
        if (index < 0) continue;
        const job = queue.splice(index, 1)[0];
        slot.busy = true;
        slot.job = job;
        try {
            job.workerConstructMs = slot.worker ? 0 : createWorker(slot);
            job.dispatchedAt = performance.now();
            if (job.request.operation === 'warmup') job.timeout = setTimeout(() =>
                failWorker(slot, new Error('Zarr worker warmup timed out')), 15_000);
            slot.worker.postMessage({id: job.id, request: job.request, requestPostedEpochMs: Date.now()});
        } catch (error) {failWorker(slot, error);}
    }
}

function enqueue(request, slotIndex) {
    return new Promise((resolve, reject) => {
        queue.push({id: ++sequence, request, resolve, reject, slotIndex, enqueuedAt: performance.now()});
        dispatch();
    });
}

export const decodeZarrFrameInWorker = request => enqueue(request);

/** Best-effort startup work; each warmup is pinned to a different worker. */
export function warmZarrDecodeWorkers() {
    if (warming) return warming;
    const started = performance.now();
    return warming = Promise.allSettled(slots.map(slot => enqueue({operation: 'warmup'}, slot.index)))
        .then(results => ({durationMs: performance.now() - started,
            workers: results.map((result, index) => result.status === 'fulfilled'
                ? {worker: index, ...result.value} : {worker: index, warmed: false, error: result.reason.message})}));
}
