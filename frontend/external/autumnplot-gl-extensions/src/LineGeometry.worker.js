import {makePolylines} from './LineGeometry.js';

self.onmessage = ({data: {id, lines, postedAt}}) => {
    const receivedAt = Date.now(), started = performance.now();
    try {
        const buffers = makePolylines(lines);
        const computeMs = performance.now() - started;
        const transfers = [...new Set(Object.values(buffers).map(view => view.buffer))];
        self.postMessage({id, buffers, computeMs, receivedAt, postedAt, returnReadyAt: Date.now(),
            outputBytes: transfers.reduce((n, buffer) => n + buffer.byteLength, 0)}, transfers);
    } catch (error) {
        self.postMessage({id, error: String(error?.message ?? error)});
    }
};
