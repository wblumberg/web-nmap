import {findGridExtrema} from './GridExtrema.js';
import {copyFloat32Values} from './Float16Storage.js';
let worker, serial = 0;
const pending = new Map();
/** Shared worker; copies input so retained frame buffers are never detached. */
export function findGridExtremaAsync(data, ni, nj, options = {}) {
    if (typeof Worker === 'undefined') return Promise.resolve(findGridExtrema(data, ni, nj, options));
    if (!worker) {
        worker = new Worker(new URL('./GridExtrema.worker.js', import.meta.url), {type: 'module'});
        worker.onmessage = ({data: message}) => {
            const task = pending.get(message.id);
            pending.delete(message.id);
            if (message.error) task?.reject(new Error(message.error)); else task?.resolve(message.result);
        };
        worker.onerror = event => {
            for (const task of pending.values()) task.reject(new Error(event.message));
            pending.clear(); worker.terminate(); worker = null;
        };
    }
    const values = copyFloat32Values(data), id = ++serial;
    return new Promise((resolve, reject) => {
        pending.set(id, {resolve, reject});
        try {worker.postMessage({id, values, ni, nj, options}, [values.buffer]);}
        catch (error) {pending.delete(id); reject(error);}
    });
}
