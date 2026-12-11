import {createDiagnosticsEngine} from '../services/diagnostics/engine.js';
let initialization;
self.onmessage = async ({data: {id, request, maxMemoryBytes}}) => {
    try {
        initialization ??= (async () => {
            const response = await fetch(new URL('../wasm/diagnostics2d.wasm', import.meta.url));
            if (!response.ok) throw new Error(`Diagnostic WASM HTTP ${response.status}`);
            return createDiagnosticsEngine(await response.arrayBuffer(), {maxMemoryBytes});
        })();
        const engine = await initialization;
        const result = engine.calculate(request, true);
        self.postMessage({id, result}, Object.values(result.fields).map(field => field.data.buffer));
    } catch (error) {
        self.postMessage({id, error: error.message});
    }
};
