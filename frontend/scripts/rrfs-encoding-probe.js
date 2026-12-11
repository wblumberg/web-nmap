/** Decode preloaded chunks with the application's actual Zarrita and Float16 paths. */
import {open, get, root} from 'zarrita';
import {Float16Array} from '../src/services/decoding/float16.js';
import {decodeFloat16Grid} from '../src/services/decoding/float16Grid.js';

// Compare half values through a lookup table; per-cell Proxy access would
// dominate verification time on browsers using the Float16 polyfill.
const halfValues = Float32Array.from(new Float16Array(Uint16Array.from({length: 65536}, (_, i) => i).buffer));
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
export async function runProbe(manifest, readBytes, progress = () => {}) {
    const records = [];
    const references = new Map();
    const referenceKeyFor = record => record.reference_key ?? `${record.field}/${record.hour}`;
    const isReference = record => record.reference === true ||
        (!record.reference_key && record.candidate === 'float32-byte-zstd3');
    // Additional experiment candidates may be appended after other fields.
    // Group them with their reference so only one source grid stays resident.
    const grouped = new Map();
    for (const record of manifest.records) {
        if (record.exported === false) continue;
        const key = referenceKeyFor(record);
        if (!grouped.has(key)) grouped.set(key, []);
        grouped.get(key).push(record);
    }
    const ordered = [...grouped.values()].flatMap(records => records.sort((a, b) => Number(isReference(b)) - Number(isReference(a))));
    let previousReferenceKey = null;
    for (const record of ordered) {
        if (record.exported === false) continue;
        const files = await Promise.all(['.zarray', '.zattrs', '0.0'].map(async name =>
            [name, await readBytes(`${record.path}/${name}`)]));
        const entries = new Map(files);
        const store = {get: async key => entries.get(key.replace(/^\//, ''))};
        const array = await open.v2(root(store), {kind: 'array'});
        const referenceKey = record.reference_key ?? `${record.field}/${record.hour}`;
        if (referenceKey !== previousReferenceKey) references.clear();
        previousReferenceKey = referenceKey;
        const decodeTimes = [], convertTimes = [];
        let source, output, displayScale = 1, displayOffset = 0, coldDecodeMs, coldConvertMs;
        // Small ensemble grids need batches to exceed browser timer resolution.
        const batchSize = record.cells < 100_000 ? 20 : 1;
        // Warm once, then measure three batches. IO is outside all timings.
        for (let iteration = 0; iteration < 4; iteration++) {
            let started = performance.now();
            for (let repeat = 0; repeat < batchSize; repeat++) {
                source = (await get(array, [null, null])).data;
            }
            const decodeMs = (performance.now() - started) / batchSize;
            started = performance.now();
            for (let repeat = 0; repeat < batchSize; repeat++) {
                const decoded = decodeFloat16Grid(source, array.attrs, record.normalize_pressure === true, true, array.fillValue);
                output = decoded.data;
                displayScale = decoded.packing?.scale_factor ?? 1;
                displayOffset = decoded.packing?.add_offset ?? 0;
            }
            const convertMs = (performance.now() - started) / batchSize;
            if (iteration) {decodeTimes.push(decodeMs); convertTimes.push(convertMs);}
            else {coldDecodeMs = decodeMs; coldConvertMs = convertMs;}
        }
        if (record.reference === true || (!record.reference_key && record.candidate === 'float32-byte-zstd3')) {
            references.set(referenceKey, {source, displayed: new Uint16Array(output.buffer, output.byteOffset, output.length), displayScale, displayOffset});
        }
        const reference = references.get(referenceKey);
        if (!reference) throw new Error('baseline must precede candidates');
        const outputBits = new Uint16Array(output.buffer, output.byteOffset, output.length);
        let maxError = 0, maxVsCurrent = 0, mismatchedMissing = 0, count = 0, sumSquares = 0;
        const cells = source.length;
        for (let index = 0; index < cells; index++) {
            const expected = reference.source[index], value = halfValues[outputBits[index]] * displayScale + displayOffset;
            if (Number.isNaN(expected) !== Number.isNaN(value)) mismatchedMissing++;
            if (!Number.isFinite(expected)) continue;
            if (!Number.isFinite(value)) throw new Error('finite input became nonfinite');
            const error = Math.abs(value - expected);
            maxError = Math.max(maxError, error);
            maxVsCurrent = Math.max(maxVsCurrent, Math.abs(value - (halfValues[reference.displayed[index]] * reference.displayScale + reference.displayOffset)));
            sumSquares += error * error;
            count++;
        }
        if (mismatchedMissing) throw new Error('missing values changed');
        records.push({...record, timing_batch_size: batchSize, cold_decode_ms: coldDecodeMs, cold_convert_ms: coldConvertMs, decode_ms: median(decodeTimes), convert_ms: median(convertTimes),
            displayed_max_error: maxError, displayed_rmse: Math.sqrt(sumSquares / Math.max(count, 1)),
            max_difference_from_current_display: maxVsCurrent, missing_mask_mismatches: mismatchedMissing,
            output_type: output.constructor.name});
        progress(`${record.candidate}: ${record.field} F${record.hour}`);
    }
    return {runtime: typeof navigator === 'undefined' ? `Node ${globalThis.process?.version}` : navigator.userAgent,
        native_float16: ArrayBuffer.isView(new Float16Array(1)),
        method: 'In-memory Zarrita get(); one warmup and median of three batches, 20 decodes per batch below 100k cells and one otherwise; conversion separate; no network, contours or GPU',
        source_store: manifest.source_store, cycle: manifest.cycle, hours: manifest.hours,
        encoding_environment: {python: manifest.python, numpy: manifest.numpy, numcodecs: manifest.numcodecs}, records};
}
