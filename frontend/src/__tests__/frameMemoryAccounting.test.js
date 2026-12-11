import {describe, expect, it} from 'vitest';
import {Float16Array as Polyfill} from '@petamoriken/float16';
import {estimateFrameBytes} from '../services/rollingFramePipeline.js';
import {estimateValueBytes} from '../services/mapDiagnostics.js';

for (const [name, estimate] of [['pipeline', estimateFrameBytes], ['diagnostics', estimateValueBytes]]) {
    describe(`${name} frame storage accounting`, () => {
        it.each([Float32Array, Uint16Array, Polyfill, ...(globalThis.Float16Array ? [globalThis.Float16Array] : [])])(
            'counts %s storage without enumerating numeric entries', ArrayType => {
                const data = new ArrayType(90_000);
                const view = new Proxy(data, {
                    get(target, key) {return Reflect.get(target, key, target);},
                    ownKeys() {throw new Error('array elements must never be enumerated');},
                });
                expect(estimate(view)).toBe(data.buffer.byteLength);
            },
        );
        it('counts shared backing storage once, including partial views and cycles', () => {
            const buffer = new ArrayBuffer(256);
            const views = new Set([new Polyfill(buffer, 0, 8), new Uint8Array(buffer, 4, 16), buffer]);
            views.add(views);
            expect(estimate(views)).toBe(256);
        });
        it('counts independent storage independently', () => {
            expect(estimate(new Set([new Polyfill(8), new Float32Array(8)]))).toBe(48);
        });
    });
}
