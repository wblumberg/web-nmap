import {describe, expect, it, vi} from 'vitest';
import {Float16Array} from '../services/decoding/float16.js';
import {initializeSmoothing, smoothingBackend} from '../services/smoothingWasm.js';
import {smooth2D} from '../domain/dataProducts/utils.js';

describe('smoothing without usable WebAssembly', () => {
    it('retains synchronous Float16 smoothing before initialization and after load failure', async () => {
        const source = new Float16Array([0,0,0,0,16,0,0,0,0]);
        expect(smoothingBackend()).toBe('javascript');
        expect(smooth2D(source, 3, 3, 1)[4]).toBe(4);
        const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            expect(await initializeSmoothing(new Uint8Array([0]))).toBe(false);
            const result = smooth2D(source, 3, 3, 1);
            expect(result).toBeInstanceOf(Float16Array);
            expect(result[4]).toBe(4);
            expect(warning).toHaveBeenCalledOnce();
        } finally {warning.mockRestore();}
    });
    it('provides a wide Gaussian Float16 fallback too', () => {
        const source = new Float16Array(49).fill(0); source[24] = 100;
        const result = smooth2D(source, 7, 7, {method: 'gaussian', kernelSize: 7});
        expect(result).toBeInstanceOf(Float16Array);
        expect(result[24]).toBeGreaterThan(0);
        expect(result[24]).toBeLessThan(100);
        expect(result[23]).toBeGreaterThan(0);
        expect(source[24]).toBe(100);
    });

});
