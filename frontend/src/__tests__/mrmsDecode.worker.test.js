import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {Float16Array} from '@petamoriken/float16';
vi.mock('zarrita', () => ({
    FetchStore: class {}, root: () => ({resolve: value => value}),
    open: vi.fn(), get: vi.fn(),
}));
import {get, open} from 'zarrita';

let worker;
beforeEach(async () => {
    vi.resetModules();
    worker = {postMessage: vi.fn()};
    vi.stubGlobal('self', worker);
    await import('../workers/zarrDecode.worker.js');
});
afterEach(() => vi.unstubAllGlobals());

async function decode(source, attrs = {}, fillValue = NaN) {
    open.mockResolvedValue({shape: [2,2], attrs, fillValue});
    get.mockResolvedValue({data: source});
    await worker.onmessage({data: {id: 1, request: {
        baseUrl: 'https://example.test/frame_mrms2', preserveNativeDtype: true,
        variables: [{name: 'rotation', zarrName: 'RotationTrack60min'}],
    }}});
    return worker.postMessage.mock.calls[0][0];
}

describe('MRMS native display decoding', () => {
    it('preserves float16 bytes and missing values without a float32 unpack allocation', async () => {
        const source = new Float16Array([3,10,25,NaN]);
        const message = await decode(source);
        expect(message.error).toBeUndefined();
        const field = message.result.fields[0];
        expect(field.arrayType).toBe('Float16Array');
        expect(field.timing.decodedBytes).toBe(8);
        expect(field.timing.preservedNativeDtype).toBe(true);
        expect(field.buffer).not.toBe(source.buffer);
        expect(Array.from(new Float16Array(field.buffer))).toEqual([3,10,25,NaN]);
    });
    it('keeps precision fallback frames as float32 rather than rounding them again', async () => {
        const source = new Float32Array([1000.1,1,0,NaN]);
        const message = await decode(source);
        const field = message.result.fields[0];
        expect(field.arrayType).toBe('Float32Array');
        expect(field.timing.decodedBytes).toBe(16);
        expect(field.timing.preservedNativeDtype).toBe(true);
        expect(Array.from(new Float32Array(field.buffer))).toEqual(Array.from(source));
    });
});

describe('GOES packed display decoding', () => {
    it.each([
        [new Uint8Array([0, 100, 254, 255]), 255],
        [new Uint16Array([0, 100, 254, 65535]), 65535],
    ])('transfers half-precision physical values from packed imagery', async (source, fillValue) => {
        const message = await decode(source, {scale_factor: 0.5, add_offset: 138}, fillValue);
        expect(message.error).toBeUndefined();
        const field = message.result.fields[0];
        expect(field.arrayType).toBe('Float16Array');
        expect(field.timing.decodedBytes).toBe(8);
        expect(field.timing.preservedNativeDtype).toBe(false);
        expect(Array.from(new Float16Array(field.buffer, field.byteOffset, field.length)))
            .toEqual([138, 188, 265, NaN]);
        expect(Array.from(source)).toEqual([0, 100, 254, fillValue]);
    });
});
