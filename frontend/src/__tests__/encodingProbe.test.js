import {describe, expect, it} from 'vitest';
import {Float16Array} from '../services/decoding/float16.js';
import {runProbe} from '../../scripts/rrfs-encoding-probe.js';

const encode = value => new TextEncoder().encode(JSON.stringify(value));
function fixture(records) {
    const files = new Map();
    for (const record of records) {
        files.set(`${record.path}/.zarray`, encode({zarr_format: 2, shape: [2, 2], chunks: [2, 2],
            dtype: record.reference ? '<f4' : '<f2', compressor: null, filters: null, fill_value: 'NaN', order: 'C'}));
        files.set(`${record.path}/.zattrs`, encode(record.attrs ?? {}));
        files.set(`${record.path}/0.0`, new Uint8Array(record.values.buffer));
    }
    return files;
}

describe('model encoding decoder probe', () => {
    it('groups appended candidates with the correct model reference', async () => {
        const records = [
            {model: 'one', field: 'temp', reference_key: 'one/temp/hour', reference: true, candidate: 'current', path: 'one-base', cells: 4, values: new Float32Array([1,2,3,NaN])},
            {model: 'two', field: 'temp', reference_key: 'two/temp/hour', reference: true, candidate: 'current', path: 'two-base', cells: 4, values: new Float32Array([5,6,7,NaN])},
            {model: 'one', field: 'temp', reference_key: 'one/temp/hour', candidate: 'float16', path: 'one-half', cells: 4, values: new Float16Array([1,2,3,NaN])},
            {model: 'two', field: 'temp', reference_key: 'two/temp/hour', candidate: 'float16', path: 'two-half', cells: 4, values: new Float16Array([5,6,7,NaN])},
        ];
        const files = fixture(records);
        const result = await runProbe({records}, async path => files.get(path));
        expect(result.records).toHaveLength(4);
        for (const record of result.records) {
            expect(record.max_difference_from_current_display).toBe(0);
            expect(record.missing_mask_mismatches).toBe(0);
        }
    });
    it('compares normalized SfcOA pressure in physical Pa', async () => {
        const records = [
            {field: 'pressure', reference_key: 'p', reference: true, candidate: 'current', path: 'base', cells: 4, normalize_pressure: true,
                attrs: {units: 'Pa'}, values: new Float32Array([100000,101325,NaN,95000])},
            {field: 'pressure', reference_key: 'p', candidate: 'scaled_float16', path: 'half', cells: 4, normalize_pressure: true,
                attrs: {units: 'Pa', scale_factor: 100, add_offset: 0}, values: new Float16Array([1000,1013,NaN,950])},
        ];
        const files = fixture(records);
        const result = await runProbe({records}, async path => files.get(path));
        expect(result.records[1].displayed_max_error).toBe(25);
        expect(result.records[1].max_difference_from_current_display).toBe(0);
    });
});
