import {readFile} from 'node:fs/promises';
import {Float16Array} from '../src/services/decoding/float16.js';
import {smoothFloat16} from '../src/domain/dataProducts/smoothFloat16.js';
import {smooth2D} from '../src/domain/dataProducts/utils.js';
import {initializeSmoothing} from '../src/services/smoothingWasm.js';

const [nx = 1799, ny = 1059, passes = 3, runs = 5] = process.argv.slice(2).map(Number);
const data = new Float16Array(nx * ny);
for (let i = 0; i < data.length; i++) data[i] = i % 97 === 0 ? NaN : 2000 + 1800 * Math.sin(i / 200);
if (!await initializeSmoothing(await readFile(new URL('../src/wasm/smooth2d.wasm', import.meta.url)))) {
    throw new Error('WASM initialization failed');
}
const tasks = [
    ['JavaScript Float16', () => smoothFloat16(data, nx, ny, passes, -9999, Float16Array)],
    ['WASM Float16', () => smooth2D(data, nx, ny, passes)],
];
console.log(`${nx}x${ny}, ${passes} passes; grid buffers ${data.byteLength} bytes each`);
for (const [name, run] of tasks) {
    run(); // JIT warm-up is excluded from the median.
    const times = [];
    for (let i = 0; i < runs; i++) {
        const start = performance.now();
        const output = run();
        if (output.byteLength !== data.byteLength) throw new Error('Expected Float16 output');
        times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    console.log(`${name}: median ${times[Math.floor(times.length / 2)].toFixed(1)} ms (includes input/output copies)`);
}
