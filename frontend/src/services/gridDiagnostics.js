import {describeDiagnosticGrid} from './diagnostics/autumnplotGrid.js';
import {serializeDiagnosticInput} from './diagnostics/inputs.js';
import {fieldTimingContext, tagFieldTiming} from './fieldTimingContext.js';
import {recordDiagnostic} from './mapDiagnostics.js';
export {DIAGNOSTICS} from './diagnostics/engine.js';
export {describeDiagnosticGrid} from './diagnostics/autumnplotGrid.js';

/** One bounded worker and one cached grid per client; caller-owned inputs survive. */
export function createGridDiagnosticsClient({maxPending = 2, maxMemoryBytes = 256 * 1024 * 1024,
    workerFactory = () => new Worker(new URL('../workers/gridDiagnostics.worker.js', import.meta.url), {type:'module', name:'web-nmap-grid-diagnostics'})} = {}) {
    if (!Number.isFinite(maxMemoryBytes) || maxMemoryBytes < 65536 || maxMemoryBytes > 2 ** 31) throw new Error('Invalid diagnostics memory budget');
    if (!Number.isInteger(maxPending) || maxPending < 1) throw new Error('maxPending must be a positive integer');
    let worker, closed = false, sequence = 0;
    const pending = new Map();
    const stop = error => {
        worker?.terminate(); worker = null;
        for (const request of pending.values()) request.reject(error);
        pending.clear();
    };
    return {
        async calculate(options) {
            if (closed) throw new Error('Grid diagnostics client is disposed');
            if (pending.size >= maxPending) throw new Error('Diagnostic worker is busy; await requests to apply backpressure');
            const wind = options.wind;
            const sourceGrid = options.grid ?? wind?.grid ?? options.u?.grid;
            const grid = describeDiagnosticGrid(sourceGrid, options.gridOptions);
            for (const field of [options.u ?? wind?.u, options.v ?? wind?.v, options.scalar]) {
                if (field?.grid && JSON.stringify(describeDiagnosticGrid(field.grid, options.gridOptions)) !== JSON.stringify(grid)) {
                    throw new Error('Diagnostic fields must use the same grid');
                }
            }
            const count = grid.ni * grid.nj;
            if (!Number.isInteger(grid.ni) || !Number.isInteger(grid.nj) || grid.ni < 3 || grid.nj < 3 || !Number.isSafeInteger(count)) throw new Error('Invalid diagnostic grid dimensions');
            const request = {grid, u: serializeDiagnosticInput(options.u ?? wind?.u, count), v: serializeDiagnosticInput(options.v ?? wind?.v, count),
                scalar: serializeDiagnosticInput(options.scalar, count), outputs: options.outputs,
                windReference: options.windReference ?? wind?.relative_to, windUnits: options.windUnits,
                scalarUnits: options.scalarUnits, axesReference: options.axesReference, axisTolerance: options.axisTolerance,
                smoothing: options.smoothing};
            if (!worker) {
                worker = workerFactory();
                worker.onmessage = ({data}) => {
                    const call = pending.get(data.id);
                    if (!call) return;
                    pending.delete(data.id);
                    if (data.error) call.reject(new Error(data.error));
                    else {
                        for (const [field, value] of Object.entries(data.result.fields ?? {})) {
                            tagFieldTiming(value, {...call.context, field, fieldKind: 'diagnostic'});
                        }
                        recordDiagnostic('grid-diagnostics-prepared', {...call.context,
                            field: Object.keys(data.result.fields ?? {}).join(','), levelGroup: null,
                            ...data.result.timing, durationMs: data.result.timing?.totalMs,
                            computeBackend: data.result.backend, smoothingBackend: data.result.smoothingBackend,
                            smoothing: data.result.smoothing, executionThread: 'worker'});
                        call.resolve(data.result);
                    }
                };
                worker.onerror = event => stop(new Error(event.message || 'Diagnostic worker failed'));
            }
            const id = ++sequence;
            return new Promise((resolve, reject) => {
                pending.set(id, {resolve, reject, context: {
                    ...fieldTimingContext(options.u ?? wind?.u ?? options.scalar),
                    inputFields: [options.u ?? wind?.u, options.v ?? wind?.v, options.scalar]
                        .map(value => fieldTimingContext(value).field).filter(Boolean),
                }});
                try {
                    worker.postMessage({id, request, maxMemoryBytes}, [request.u, request.v, request.scalar].filter(Boolean).map(input => input.buffer));
                } catch (error) {pending.delete(id); reject(error);}
            });
        },
        dispose() {closed = true; stop(new Error('Grid diagnostics client disposed'));},
        get pendingCount() {return pending.size;},
    };
}

let defaultClient;
export function calculateGridDiagnostics(options) {
    defaultClient ??= createGridDiagnosticsClient();
    return defaultClient.calculate(options);
}
export function disposeGridDiagnostics() {defaultClient?.dispose(); defaultClient = null;}
