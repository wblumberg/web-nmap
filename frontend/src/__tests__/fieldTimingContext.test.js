import {readFile} from 'node:fs/promises';
import {beforeEach, describe, expect, it} from 'vitest';
import {fieldTimingContext, tagFieldTiming, withFieldTimingContext} from '../services/fieldTimingContext.js';
import {smooth2D} from '../domain/dataProducts/utils.js';
import {initializeSmoothing} from '../services/smoothingWasm.js';
import {Float16Array} from '../services/decoding/float16.js';
import {clearDiagnosticEvents, getDiagnosticEvents} from '../services/mapDiagnostics.js';

beforeEach(clearDiagnosticEvents);

describe('frame and field timing provenance', () => {
    it('keeps smoothed fields associated with their frame across overlapping contour preparation', async () => {
        const grid = {ni: 3, nj: 3};
        const build = frameKey => {
            const field = tagFieldTiming({grid, data: new Float16Array([0,0,0,0,16,0,0,0,0])},
                {source: 'SFCOA', frameKey, field: 'ml_cape'});
            return withFieldTimingContext({ml_cape: field}, {frameKey, slot: 'analysis'}, () => ({layers: [
                {id: 'cape', field: {field: {grid, data: smooth2D(field.data, 3, 3, 1)}}},
            ]}));
        };
        const first = build('first'), second = build('second');
        await Promise.resolve();
        for (const [result, frameKey] of [[first, 'first'], [second, 'second']]) {
            expect(fieldTimingContext(result.layers[0].field.field)).toMatchObject({source: 'SFCOA',
                frameKey, field: 'ml_cape', slot: 'analysis', smoothingId: expect.any(String)});
        }
        expect(getDiagnosticEvents().filter(event => event.type === 'smoothing-complete')
            .map(event => [event.frameKey, event.field, event.levelGroup, event.smoothingBackend]))
            .toEqual([['first', 'ml_cape', null, 'javascript'], ['second', 'ml_cape', null, 'javascript']]);
        expect(fieldTimingContext()).toEqual({});
    });

    it('reports the backend that returned the smoothing output after WASM initialization', async () => {
        expect(await initializeSmoothing(await readFile(new URL('../wasm/smooth2d.wasm', import.meta.url)))).toBe(true);
        const values = tagFieldTiming(new Float16Array([0,0,0,0,16,0,0,0,0]),
            {source: 'SFCOA', frameKey: 'third', field: 'ml_cape'});
        expect(smooth2D(values, 3, 3, 1)[4]).toBe(4);
        expect(getDiagnosticEvents().at(-1)).toMatchObject({type: 'smoothing-complete',
            frameKey: 'third', field: 'ml_cape', smoothingBackend: 'wasm', method: 'binomial', executionThread: 'main', durationMs: expect.any(Number)});
    });

    it('restores scoped context after errors and labels unknown derived fields honestly', () => {
        expect(() => withFieldTimingContext({}, {frameKey: 'failed'}, () => {throw Error('failed');})).toThrow();
        expect(fieldTimingContext()).toEqual({});
        const field = {grid: {}, data: new Float32Array(1)};
        withFieldTimingContext({}, {frameKey: 'derived'}, () => [{id: 'temperature-gradient', field}]);
        expect(fieldTimingContext(field)).toMatchObject({frameKey: 'derived', field: 'temperature-gradient', fieldKind: 'derived-layer'});
    });
});
