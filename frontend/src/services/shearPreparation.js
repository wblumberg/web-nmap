import {serializeDiagnosticInput} from './diagnostics/inputs.js';
import {Float16Array} from './decoding/float16.js';

/** Copy inputs; the worker owns its buffers and never detaches cached data. */
export function prepareShear(uField, vField, count, minimumKnots) {
    const u = serializeDiagnosticInput(uField, count), v = serializeDiagnosticInput(vField, count);
    return new Promise((resolve, reject) => {
        const worker = new Worker(new URL('../workers/shearPreparation.worker.js', import.meta.url),
            {type: 'module', name: 'web-nmap-shear-preparation'});
        worker.onmessage = ({data}) => {
            worker.terminate();
            if (data.error) reject(new Error(data.error));
            else resolve(Object.fromEntries(Object.entries(data).map(([key, buffer]) => [key, new Float16Array(buffer)])));
        };
        worker.onerror = event => {worker.terminate(); reject(new Error(event.message || 'Shear preparation failed'));};
        try {worker.postMessage({u, v, minimumKnots}, [u.buffer, v.buffer]);}
        catch (error) {worker.terminate(); reject(error);}
    });
}
