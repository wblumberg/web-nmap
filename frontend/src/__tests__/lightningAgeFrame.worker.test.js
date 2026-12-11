import { afterEach, describe, expect, it, vi } from 'vitest';
import protobuf from 'protobufjs';
import protoJSON from '../services/decoding/wxdata.proto.json';

describe('lightning worker data flow', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.resetModules();
    });

    it('decodes database fields and packs frame-relative age and polarity', async () => {
        const type = protobuf.Root.fromJSON(protoJSON).lookupType('wxdata.PointResponse');
        const bytes = type.encode(type.create({
            sourceId: 'LIGHTNING',
            points: [
                {lat: 35, lon: -97, validTime: '2026-11-11T20:05:00Z',
                    variables: {peak_current: -7}, metadata: {polarity: '-'}},
                {lat: 36, lon: -98, validTime: '2026-11-11T20:08:00Z',
                    variables: {peak_current: 3}},
            ],
        })).finish();
        const postMessage = vi.fn();
        vi.stubGlobal('self', {location: {origin: 'http://localhost'}, postMessage});
        const fetch = vi.fn().mockResolvedValue({
            ok: true, arrayBuffer: async () => bytes,
        });
        vi.stubGlobal('fetch', fetch);
        await import('../workers/lightningAgeFrame.worker.js');
        const centerMs = Date.parse('2026-11-11T20:10:00Z');
        await self.onmessage({data: {id: 1, request: {
            sourceId: 'LIGHTNING', fields: ['age_minutes', 'peak_current', 'polarity'],
            startIso: '2026-11-11T19:10:00Z', endIso: '2026-11-11T20:10:00Z',
            centerMs, frameSpecs: [{frameKey: 'frame', centerMs}],
        }}});
        const result = postMessage.mock.calls[0][0];
        expect(result.error).toBeUndefined();
        const packed = result.result.frames[0].data.lightning_columns;
        expect([...packed.coordinates]).toEqual([-97, 35, -98, 36]);
        expect([...packed.ages]).toEqual([5, 2]);
        expect([...packed.polarityCodes]).toEqual([-1, 1]);
        expect(fetch.mock.calls[0][0].searchParams.get('fields'))
            .toBe('age_minutes,peak_current,polarity');
    });
});
