import {describe, expect, it} from 'vitest';
import {dateToFrameKey, frameKeyValidTime, sourceFrameValidTime} from '../domain/frameKeys.js';
import {resolveTitle} from '../domain/titleResolver.js';
describe('imagery frame keys', () => {
    it('preserves minute keys and distinguishes observations within one minute', () => {
        expect(dateToFrameKey(new Date('2026-11-12T21:14:00Z'))).toBe('20261112_2114');
        expect(dateToFrameKey(new Date('2026-11-12T21:14:36Z'))).toBe('20261112_211436');
        expect(dateToFrameKey(new Date('2026-11-12T21:14:48Z'))).toBe('20261112_211448');
    });
    it('keeps hourly SFCOA titles distinct from GOES scans, including live updates', () => {
        const frame = new Date('2026-12-01T00:16:36Z');
        const displayKey = dateToFrameKey(frame);
        const state = {controller: {keys: [displayKey]}, frameApiKeys: new Map([
            [displayKey, '20261201_0000_final_0123456789abcdef'],
        ])};
        const template = '{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}:{valid_mm}:{valid_ss}';
        expect(resolveTitle(template, {validTime: sourceFrameValidTime(state, frame)})).toBe('2026-12-01 00:00:00');
        state.frameApiKeys.set(displayKey, '20261130_2300_firstguess_0123456789abcdef');
        expect(sourceFrameValidTime(state, frame).toISOString()).toBe('2026-11-30T23:00:00.000Z');
        state.frameApiKeys.set(displayKey, '20261201_001636');
        expect(sourceFrameValidTime(state, frame)).toEqual(frame);
        // GOES catalog keys can be minute-resolution while valid_time retains seconds.
        state.frameApiKeys.set(displayKey, '20261201_0016');
        state.frameValidTimes = new Map([[displayKey, frame]]);
        expect(sourceFrameValidTime(state, frame)).toEqual(frame);
        state.controller.keys = [];
        expect(sourceFrameValidTime(state, frame)).toBeNull();
        const liveKey = '20261201_0000_final_0123456789abcdef';
        state.controller.keys = [liveKey];
        state.frameApiKeys.set(liveKey, liveKey);
        state.frameValidTimes.set(liveKey, new Date('2026-12-01T00:00Z'));
        expect(sourceFrameValidTime(state, frame, liveKey)).toEqual(new Date('2026-12-01T00:00Z'));
    });
    it('resolves matched forecast hours and rejects an unavailable match', () => {
        expect(frameKeyValidTime('2026113018_f006')).toEqual(new Date('2026-12-01T00:00Z'));
        expect(frameKeyValidTime('2026113018_f006.5')).toEqual(new Date('2026-12-01T00:30Z'));
        expect(frameKeyValidTime('20261201_000036_mrms2')).toEqual(new Date('2026-12-01T00:00:36Z'));
        expect(frameKeyValidTime(undefined)).toBeNull();
    });
});
