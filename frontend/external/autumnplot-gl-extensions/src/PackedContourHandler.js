import Module from '../contours/packed-contours.cjs';
import {contourRange, filterContourLevels, emptyPackedContours} from './ContourRange.js';
import {smoothPackedContourPaths} from './ContourPathSmoothing.js';

/** Optional preprocessing runs inside the same worker as contour generation. */
export function createPackedContourHandler({smooth, warmup} = {}) {
    let initialization;
    return async ({data: {id, data, coordinates, options = {}, context, operation = 'contour', range: preparedRange}}) => {
        const received = performance.now();
        const receivedEpochMs = performance.timeOrigin + received;
        try {
            initialization ??= Module({locateFile: () => new URL('../contours/packed-contours.wasm', import.meta.url).href});
            const module = await initialization;
            const initializationMs = performance.now() - received;
            if (operation === 'warmup') {
                await warmup?.();
                const axis = new Float32Array([0, 1]);
                module.makeContoursFloat32(new Float32Array([0, 1, 0, 1]), axis, axis, [.5], false);
                module.makeContoursFloat16(new Uint16Array([0, 0x3c00, 0, 0x3c00]), axis, axis, [.5], false);
                self.postMessage({id, prepared: {warmed: true}, initializationMs, receivedEpochMs,
                    returnReadyEpochMs: performance.timeOrigin + performance.now(), workerTotalMs: performance.now() - received});
                return;
            }
            let smoothingMs = 0, smoothingBackend = null;
            if (options.smoothing) {
                if (!smooth) throw new Error('This contour worker does not support smoothing');
                const started = performance.now();
                const result = await smooth(data, coordinates, options.smoothing);
                data = result.data;
                smoothingBackend = result.backend;
                smoothingMs = performance.now() - started;
            }
            const half = data instanceof Uint16Array;
            const levelsStarted = performance.now();
            const range = preparedRange === undefined || options.smoothing ? contourRange(data) : preparedRange;
            const rangeScanMs = performance.now() - levelsStarted;
            if (operation === 'prepare') {
                const prepared = {range, ...(options.smoothing ? {data} : {})};
                self.postMessage({id, prepared, smoothingMs, smoothingBackend, rangeScanMs,
                    initializationMs, receivedEpochMs, returnReadyEpochMs: performance.timeOrigin + performance.now(),
                    workerTotalMs: performance.now() - received}, options.smoothing ? [data.buffer] : []);
                return;
            }
            const possibleInterval = range && options.interval > 0 &&
                Math.ceil(range.minimum / options.interval) <= Math.floor(range.maximum / options.interval);
            const requested = options.levels ?? (possibleInterval
                ? module[half ? 'getContourLevelsFloat16' : 'getContourLevelsFloat32'](
                    data, coordinates.x.length, coordinates.y.length, options.interval) : []);
            const levels = filterContourLevels(requested, range);
            const levelSelectionMs = performance.now() - levelsStarted;
            const started = performance.now();
            let packed = levels.length ? module[half ? 'makeContoursFloat16' : 'makeContoursFloat32'](
                data, coordinates.x, coordinates.y, levels, options.quad_as_tri ?? false) : emptyPackedContours();
            if (options.path_smoothing) packed = smoothPackedContourPaths(packed, options.path_smoothing);
            const computeMs = performance.now() - started;
            self.postMessage({id, packed, computeMs, smoothingMs, smoothingBackend, context,
                initializationMs, levelSelectionMs, rangeScanMs, range, requestedLevelCount: requested.length,
                retainedLevelCount: levels.length, skippedLevelCount: requested.length - levels.length, receivedEpochMs,
                returnReadyEpochMs: performance.timeOrigin + performance.now(), workerTotalMs: performance.now() - received},
                [packed.values.buffer, packed.offsets.buffer, packed.coordinates.buffer]);
        } catch (error) {
            initialization = undefined;
            self.postMessage({id, error: String(error?.message ?? error)});
        }
    };
}
