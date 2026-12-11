import {describe, expect, it} from 'vitest';
import {open, get, root} from 'zarrita';
import {Float16Array} from '../services/decoding/float16.js';

describe('real float16 Zarr decoding', () => {
    it('opens v2 float16 data with the global constructor and preserves half precision', async () => {
        const input = new Float16Array([3,10,25,NaN]);
        const encode = value => new TextEncoder().encode(JSON.stringify(value));
        const entries = new Map([
            ['/rotation/.zarray', encode({zarr_format:2, shape:[2,2], chunks:[2,2], dtype:'<f2',
                compressor:null, filters:null, fill_value:'NaN', order:'C'})],
            ['/rotation/.zattrs', encode({})],
            ['/rotation/0.0', new Uint8Array(input.buffer)],
        ]);
        const store = {get: async key => entries.get(key)};
        const array = await open.v2(root(store).resolve('rotation'), {kind:'array'});
        const output = await get(array, [null,null]);
        expect(globalThis.Float16Array).toBe(Float16Array);
        expect(output.data).toBeInstanceOf(Float16Array);
        expect(output.data.byteLength).toBe(8);
        expect(Array.from(output.data)).toEqual([3,10,25,NaN]);
    });
});
