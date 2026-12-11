import {filterContourLevels, emptyPackedContours} from './ContourRange.js';
import {smoothContourGeometry} from './ContourPathSmoothing.js';

/** Bulk WASM results cross the worker boundary as three transferable arrays.
 * Only this adapter recreates the representation expected by upstream lines and
 * labels, while transforming each vertex once. No installed dependency is edited.
 */
export function unpackContours({values, offsets, coordinates}, transform = (x, y) => [x, y]) {
    if (offsets.length !== values.length + 1 || offsets[0] !== 0 || coordinates.length !== offsets[offsets.length-1]*2) {
        throw new Error('Invalid packed contour result');
    }
    const result = {};
    for (let i = 0; i < values.length; i++) {
        if (offsets[i+1] < offsets[i]) throw new Error('Invalid packed contour offsets');
        const path = new Array(offsets[i+1]-offsets[i]);
        for (let j = offsets[i]; j < offsets[i+1]; j++) path[j-offsets[i]] = transform(coordinates[j*2], coordinates[j*2+1]);
        (result[values[i]] ??= []).push(path);
    }
    return result;
}

export function createPackedContourPool({size = 2, workerFactory = () => new Worker(new URL('./PackedContour.worker.js', import.meta.url))} = {}) {
    if (!Number.isInteger(size) || size < 1 || size > 8) throw new Error('Contour worker count must be 1–8');
    const slots = [], queue = [];
    let sequence = 0, closed = false, warming;
    const epochNow = () => performance.timeOrigin + performance.now();
    function pump() {
        for (const slot of slots) {
            if (slot.job || !queue.length) continue;
            const index = queue.findIndex(job => job.slotIndex == null || job.slotIndex === slot.index);
            if (index < 0) continue;
            const job = slot.job = queue.splice(index, 1)[0];
            job.dispatchedAt = performance.now();
            job.dispatchedEpochMs = epochNow();
            try {
                slot.worker.postMessage({id: job.id, ...job.request, dispatchedEpochMs: job.dispatchedEpochMs});
                job.dispatchCopyMs = performance.now() - job.dispatchedAt;
            }
            catch (error) {slot.job = null; job.reject(error); queueMicrotask(pump);}
        }
    }
    function addWorker() {
        const slot = {worker: workerFactory(), job: null, index: slots.length};
        slot.worker.onmessage = ({data}) => {
            if (!slot.job || data.id !== slot.job.id) return;
            const job = slot.job; slot.job = null;
            if (data.error) job.reject(new Error(data.error)); else job.resolve({...(data.prepared ?? data.packed),
                computeMs: data.computeMs, smoothingMs: data.smoothingMs, smoothingBackend: data.smoothingBackend,
                jobId: job.id, queueMs: job.dispatchedAt - job.enqueuedAt, dispatchCopyMs: job.dispatchCopyMs,
                dispatchToWorkerMs: Number.isFinite(data.receivedEpochMs) ? Math.max(0, data.receivedEpochMs - job.dispatchedEpochMs) : null,
                returnMs: Number.isFinite(data.returnReadyEpochMs) ? Math.max(0, epochNow() - data.returnReadyEpochMs) : null,
                enqueuedEpochMs: job.enqueuedEpochMs, dispatchedEpochMs: job.dispatchedEpochMs,
                receivedEpochMs: data.receivedEpochMs, returnReadyEpochMs: data.returnReadyEpochMs,
                completedEpochMs: epochNow(), initializationMs: data.initializationMs,
                workerConstructionMs: job.workerConstructionMs,
                range: data.prepared ? data.prepared.range : data.range, rangeScanMs: data.rangeScanMs,
                requestedLevelCount: data.requestedLevelCount, retainedLevelCount: data.retainedLevelCount,
                skippedLevelCount: data.skippedLevelCount,
                levelSelectionMs: data.levelSelectionMs, workerTotalMs: data.workerTotalMs,
                context: data.context ?? job.request.context});
            pump();
        };
        slot.worker.onerror = event => {
            const error = new Error(event.message || 'Packed contour worker failed');
            // Reject every waiter rather than leave a loop load hanging.
            api.dispose(error);
        };
        slots.push(slot);
    }
    function enqueue(request, slotIndex) {
        if (closed) return Promise.reject(new Error('Packed contour pool disposed'));
        const constructionStarted = performance.now();
        while (slots.length < size) addWorker();
        const workerConstructionMs = performance.now() - constructionStarted;
        return new Promise((resolve, reject) => {queue.push({id: ++sequence, request, resolve, reject, slotIndex,
            workerConstructionMs, enqueuedAt: performance.now(), enqueuedEpochMs: epochNow()}); pump();});
    }
    const api = {
        calculate: request => enqueue(request),
        prepare: request => enqueue({...request, operation: 'prepare'}),
        warmup() {
            if (closed) return Promise.reject(new Error('Packed contour pool disposed'));
            return warming ??= Promise.all(Array.from({length: size}, (_, index) => enqueue({operation: 'warmup'}, index)))
                .catch(error => {warming = null; throw error;});
        },
        dispose(error = new Error('Packed contour pool disposed')) {
            closed = true;
            for (const slot of slots) {slot.worker.terminate(); slot.job?.reject(error); slot.job = null;}
            queue.splice(0).forEach(job => job.reject(error));
        },
    };
    return api;
}

/** Install once during application initialization. Restore/dispose is explicit.
 * Cache ownership is weak and follows each immutable upstream scalar field.
 * Unsupported dtypes and worker failures retain the original renderer path.
 */
export function installPackedContours(RawScalarField, {pool = createPackedContourPool(), onFallback = console.warn, onTiming, onPrepared,
    getContext = () => ({})} = {}) {
    const original = RawScalarField.prototype.getContours;
    const cache = new WeakMap();
    const preparations = new WeakMap();
    async function upstream(field, options) {
        const {path_smoothing, ...nativeOptions} = options;
        return smoothContourGeometry(await original.call(field, nativeOptions), field.grid, path_smoothing);
    }
    let active = true;
    function prepare(field) {
        const key = JSON.stringify(field.contourSmoothing ?? null);
        let entry = preparations.get(field);
        if (entry?.key === key) return entry.promise;
        const promise = (async () => {
            const started = performance.now();
            const data = field.getTextureData(), coordinates = field.grid.getGridCoords();
            const context = {...getContext(field), levelGroup: null};
            const result = await pool.prepare({data, coordinates, context, options: {smoothing: field.contourSmoothing}});
            if (!active) throw Error('Packed contour adapter disposed');
            if (result.data) {
                // Keep samplers and later CPU reads consistent with plotted
                // contours; the worker returned an owned copy, never scratch.
                const ArrayType = field.data.constructor.name === 'Float16Array' ? field.data.constructor : globalThis.Float16Array;
                field.data = result.data instanceof Uint16Array
                    ? new ArrayType(result.data.buffer, result.data.byteOffset, result.data.length) : result.data;
            }
            const {data: output, context: workerContext, ...timing} = result;
            onPrepared?.({...context, ...timing, durationMs: performance.now()-started,
                executionThread: 'worker', method: field.contourSmoothing ? field.contourSmoothing.method ?? 'binomial' : null,
                smoothing: field.contourSmoothing ?? null, ni: coordinates.x.length, nj: coordinates.y.length}, field);
            return {data: output ?? data, coordinates, range: result.range, preparationId: result.jobId};
        })();
        entry = {key, promise};
        preparations.set(field, entry);
        promise.catch(() => {if (preparations.get(field) === entry) preparations.delete(field);});
        return promise;
    }
    async function getContours(options = {}) {
        if (this.data?.constructor?.name !== 'Float16Array' && !(this.data instanceof Float32Array)) return upstream(this, options);
        const key = JSON.stringify([options, this.contourSmoothing ?? null]);
        let entries = cache.get(this);
        if (!entries) {entries = new Map(); cache.set(this, entries);}
        if (!entries.has(key)) {
            const result = (async () => {
                try {
                    const inputStarted = performance.now();
                    if (options.levels == null && !(Number.isFinite(options.interval) && options.interval > 0)) throw new Error('Positive contour interval or explicit levels required');
                    const {data, coordinates, range, preparationId} = await prepare(this);
                    const started = performance.now();
                    const context = {...getContext(this), levelGroup: options.levels == null
                        ? `interval:${options.interval};tri:${options.quad_as_tri === true}`
                        : `levels:${JSON.stringify(Array.from(options.levels))};tri:${options.quad_as_tri === true}`};
                    const levels = options.levels == null ? null : filterContourLevels(options.levels, range);
                    const skipped = !range || levels?.length === 0;
                    const packed = skipped ? {...emptyPackedContours(), computeMs: 0, queueMs: 0,
                        dispatchCopyMs: 0, dispatchToWorkerMs: 0, returnMs: 0}
                        : await pool.calculate({data, coordinates, range, context,
                            options: levels == null ? options : {...options, levels}});
                    const received = performance.now();
                    const contours = unpackContours(packed, (x, y) => this.grid.transform(x, y, {inverse: true}));
                    onTiming?.({...context, jobId: packed.jobId ?? null, preparationId, skipped,
                        range, requestedLevelCount: options.levels?.length ?? packed.requestedLevelCount,
                        retainedLevelCount: levels?.length ?? packed.retainedLevelCount ?? 0,
                        skippedLevelCount: options.levels ? options.levels.length-levels.length : packed.skippedLevelCount,
                        inputPreparationMs: started-inputStarted,
                        queueMs: packed.queueMs, dispatchCopyMs: packed.dispatchCopyMs,
                        dispatchToWorkerMs: packed.dispatchToWorkerMs, returnMs: packed.returnMs,
                        enqueuedEpochMs: packed.enqueuedEpochMs, dispatchedEpochMs: packed.dispatchedEpochMs,
                        receivedEpochMs: packed.receivedEpochMs, returnReadyEpochMs: packed.returnReadyEpochMs,
                        completedEpochMs: packed.completedEpochMs, initializationMs: packed.initializationMs,
                        workerConstructionMs: packed.workerConstructionMs,
                        levelSelectionMs: packed.levelSelectionMs, workerTotalMs: packed.workerTotalMs,
                        durationMs: performance.now()-inputStarted, workerRoundTripMs: received-started, computeMs: packed.computeMs,
                        smoothingMs: packed.smoothingMs ?? 0, smoothingBackend: packed.smoothingBackend ?? null,
                        smoothing: this.contourSmoothing ?? null,
                        unpackAndTransformMs: performance.now()-received, ni: coordinates.x.length, nj: coordinates.y.length,
                        paths: packed.values.length, vertices: packed.coordinates.length/2,
                        payloadBytes: packed.values.byteLength+packed.offsets.byteLength+packed.coordinates.byteLength});
                    return contours;
                } catch (error) {
                    if (!active || this.contourSmoothing) throw error;
                    onFallback('[NMAP] Packed contour path failed; using upstream contours', error);
                    return upstream(this, options);
                }
            })();
            entries.set(key, result);
            result.catch(() => entries.delete(key));
        }
        return entries.get(key);
    }
    getContours.supportsPreparedInput = true;
    getContours.supportsPathSmoothing = true;
    RawScalarField.prototype.getContours = getContours;
    return () => {active = false; if (RawScalarField.prototype.getContours === getContours) RawScalarField.prototype.getContours = original; pool.dispose();};
}
