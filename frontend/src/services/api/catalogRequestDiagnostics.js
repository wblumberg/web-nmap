import {recordDiagnostic} from '../mapDiagnostics.js';
import {captureZarrResponse, completeZarrResponse} from '../zarrDeliveryDiagnostics.js';

/** Catalog timing includes body delivery and JSON parsing. Query strings and
 * request bodies are omitted from exports. These events are not Zarr traffic.
 */
export async function fetchCatalog(input, options = {}, context = {}) {
    const url = new URL(input, globalThis.location?.origin || 'http://localhost');
    const started = performance.now();
    const parts = url.pathname.split('/');
    const metric = {path: url.pathname, origin: url.origin, method: options.method || 'GET',
        source: parts[3] === 'catalog' && !['status', 'sources'].includes(parts[4]) ? parts[4] : null,
        operation: parts.at(-1), startedAtMs: Date.now(), ...context};
    let recorded = false;
    function finish(error) {
        if (recorded) return;
        recorded = true;
        metric.durationMs = performance.now() - started;
        metric.completedAtMs = Date.now();
        if (error) metric.error = String(error.message || error);
        completeZarrResponse(metric, url.href, started);
        recordDiagnostic('catalog-request', metric);
    }
    try {
        const response = await fetch(input, options);
        metric.headersMs = performance.now() - started;
        metric.headersAtMs = Date.now();
        metric.status = response.status;
        if (response.headers?.get) captureZarrResponse(metric, response);
        if (!response.ok) finish();
        return new Proxy(response, {get(target, property) {
            if (property === 'json') return async () => {
                const bodyStarted = performance.now();
                let failure;
                try {
                    if (typeof target.text !== 'function') return await target.json();
                    const text = await target.text();
                    metric.bodyReadMs = performance.now() - bodyStarted;
                    const parseStarted = performance.now();
                    try {return JSON.parse(text);}
                    finally {metric.parseMs = performance.now() - parseStarted;}
                } catch (error) {failure = error; throw error;}
                finally {
                    metric.bodyAndParseMs = performance.now() - bodyStarted;
                    finish(failure);
                }
            };
            const value = Reflect.get(target, property, target);
            return typeof value === 'function' ? value.bind(target) : value;
        }});
    } catch (error) {finish(error); throw error;}
}
