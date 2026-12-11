/** Owned typed output buffers are transferred, not cloned. Inputs stay intact. */
export function createLineGeometryPool({size = 2, maxPending = 32,
    workerFactory = () => new Worker(new URL('./LineGeometry.worker.js', import.meta.url), {type: 'module'}),
    onTiming = () => {}} = {}) {
    if (!Number.isInteger(size) || size < 1 || size > 4) throw Error('Line geometry worker count must be 1–4');
    if (!Number.isInteger(maxPending) || maxPending < size) throw Error('Invalid line geometry queue capacity');
    const slots = [], queue = [], waiting = [];
    let sequence = 0, closed = false;
    function fail(error) {
        closed = true;
        for (const slot of slots) {slot.worker.terminate(); slot.job?.reject(error); slot.job = null;}
        queue.splice(0).forEach(job => job.reject(error));
        waiting.splice(0).forEach(job => job.reject(error));
    }
    function pump() {
        // Backpressure waits for admission rather than failing a valid frame.
        // The frame restoration scheduler bounds producers; only maxPending
        // jobs are admitted to the worker queue across all loaded sources.
        while (waiting.length && queue.length + slots.filter(slot => slot.job).length < maxPending) queue.push(waiting.shift());
        for (const slot of slots) {
            if (slot.job || !queue.length) continue;
            const job = slot.job = queue.shift();
            job.dispatched = performance.now();
            try {
                slot.worker.postMessage({id: job.id, lines: job.lines, postedAt: Date.now()});
                job.postMs = performance.now() - job.dispatched;
            } catch (error) {slot.job = null; job.reject(error); queueMicrotask(pump);}
        }
    }
    function addWorker() {
        const slot = {worker: workerFactory(), job: null};
        slot.worker.onmessage = ({data}) => {
            const job = slot.job;
            if (!job || job.id !== data.id) return;
            slot.job = null;
            if (data.error) job.reject(Error(data.error));
            else {
                onTiming({worker: slots.indexOf(slot), queueMs: job.dispatched - job.started,
                    inputPostMs: job.postMs, inputDeliveryMs: Math.max(0, data.receivedAt - data.postedAt),
                    computeMs: data.computeMs, resultDeliveryMs: Math.max(0, Date.now() - data.returnReadyAt),
                    roundTripMs: performance.now() - job.started, outputBytes: data.outputBytes,
                    paths: job.lines.length, workerCount: size});
                job.resolve(data.buffers);
            }
            pump();
        };
        slot.worker.onerror = event => fail(Error(event.message || 'Line geometry worker failed'));
        slots.push(slot);
    }
    return {
        calculate(lines) {
            if (closed) return Promise.reject(Error('Line geometry pool disposed'));
            try {while (slots.length < size) addWorker();} catch (error) {fail(error); return Promise.reject(error);}
            return new Promise((resolve, reject) => {
                const target = waiting.length || queue.length + slots.filter(slot => slot.job).length >= maxPending ? waiting : queue;
                target.push({id: ++sequence, lines, started: performance.now(), resolve, reject}); pump();
            });
        },
        dispose: () => fail(Error('Line geometry pool disposed')),
    };
}

export function installLineGeometryPool(PolylineCollection, {pool, onTiming = () => {}}) {
    const original = PolylineCollection.make;
    const packed = PolylineCollection.acceptsPackedLines;
    async function make(gl, lines, opts) {
        const buffers = await pool.calculate(lines);
        const started = performance.now();
        const collection = new PolylineCollection(gl, buffers, opts);
        onTiming({gpuSetupMs: performance.now() - started, paths: lines.length,
            outputBytes: Object.values(buffers).reduce((n, view) => n + view.byteLength, 0)});
        return collection;
    }
    PolylineCollection.make = make;
    PolylineCollection.acceptsPackedLines = true;
    return () => {
        if (PolylineCollection.make === make) {
            PolylineCollection.make = original;
            PolylineCollection.acceptsPackedLines = packed;
        }
        pool.dispose();
    };
}
