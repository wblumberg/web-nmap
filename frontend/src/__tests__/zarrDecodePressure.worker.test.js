import {afterEach, describe, expect, it, vi} from 'vitest';
import {Float16Array} from '../services/decoding/float16.js';
const inputs = vi.hoisted(() => ({data: null, attrs: null, fillValue: NaN}));
vi.mock('zarrita', () => ({
    FetchStore: class {},
    root: () => ({resolve: name => name}),
    open: async () => ({shape: [2, 2], attrs: inputs.attrs, fillValue: inputs.fillValue}),
    get: async () => ({data: inputs.data}),
}));

afterEach(() => {vi.unstubAllGlobals(); vi.resetModules();});

describe('SPC pressure worker transfer', () => {
    it('returns pressure normalization metadata and an owned Float16 transfer buffer', async () => {
        const postMessage = vi.fn();
        vi.stubGlobal('self', {postMessage});
        inputs.data = new Float32Array([100000, 101325, NaN, 95000]);
        inputs.attrs = {units: 'Pa'};
        await import('../workers/zarrDecode.worker.js');
        await self.onmessage({data: {id: 1, request: {
            baseUrl: 'http://localhost/api/v1/zarr/SPC_SFCOA_HRRR/frame',
            variables: [{name: 'pres_msl', zarrName: 'pres_msl'}],
        }}});
        const [message, transfers] = postMessage.mock.calls[0];
        expect(message.error).toBeUndefined();
        const decoded = message.result.fields[0];
        expect(decoded.packing).toEqual({scale_factor: 100, add_offset: 0});
        expect(decoded.arrayType).toBe('Float16Array');
        const values = new Float16Array(decoded.buffer, decoded.byteOffset, decoded.length);
        expect([...values]).toEqual([1000, 1013, NaN, 950]);
        expect(transfers).toEqual([decoded.buffer]);
        expect(decoded.buffer).not.toBe(inputs.data.buffer);
        expect(inputs.data[0]).toBe(100000);
    });
    it('unpacks forecast scale, offset and missing values with default worker options', async () => {
        const postMessage = vi.fn();
        vi.stubGlobal('self', {postMessage});
        inputs.data = new Int16Array([123, -32768, -25, 0]);
        inputs.attrs = {scale_factor: 0.1, add_offset: 2, units: 'degree_Celsius'};
        inputs.fillValue = -32768;
        await import('../workers/zarrDecode.worker.js');
        await self.onmessage({data: {id: 2, request: {
            baseUrl: 'http://localhost/api/v1/zarr/DYNAMICAL_RRFS/cycle/fhr/1',
            variables: [{name: 'temperature', zarrName: 'temperature'}],
        }}});
        const [message] = postMessage.mock.calls[0];
        expect(message.error).toBeUndefined();
        const field = message.result.fields[0];
        expect(field.arrayType).toBe('Float16Array');
        const values = new Float16Array(field.buffer, field.byteOffset, field.length);
        expect(values[0]).toBe(new Float16Array([14.3])[0]);
        expect(Number.isNaN(values[1])).toBe(true);
        expect(values[2]).toBe(-0.5);
        expect(field.buffer).not.toBe(inputs.data.buffer);
    });

});
