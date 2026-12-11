import {afterEach, describe, expect, it, vi} from 'vitest';
import {listTimesInRange} from '../services/api/catalogClient.js';
import {selectTimelineFrames} from '../domain/timelineSelection.js';

afterEach(() => vi.unstubAllGlobals());

describe('historical imagery timeline', () => {
    it('loads a requested historical window across catalog pages and preserves bounds', async () => {
        vi.stubGlobal('window', {location: {origin: 'http://localhost'}});
        const end = new Date('2026-12-01T00:01:36Z');
        const archive = Array.from({length: 2105}, (_, i) => ({
            key: `scan-${i}`, valid_time: new Date(end.getTime() - i * 60000).toISOString(),
        }));
        const requests = [];
        vi.stubGlobal('fetch', vi.fn(async url => {
            const params = new URL(url).searchParams;
            requests.push(params);
            const times = archive.filter(t => new Date(t.valid_time) <= new Date(params.get('before'))
                && new Date(t.valid_time) >= new Date(params.get('after'))).slice(0, +params.get('limit'));
            return {ok: true, json: async () => ({times})};
        }));
        const after = archive.at(-1).valid_time;
        const times = await listTimesInRange('GOES-E_CONUS_C08', {
            after, before: end.toISOString(), queryParams: {channel: 'C08'},
        });
        expect(times).toEqual(archive);
        expect(requests).toHaveLength(2);
        expect(requests[1].get('after')).toBe(after);
        expect(requests[1].get('channel')).toBe('C08');
        expect(requests[1].get('before')).toBe(new Date(new Date(archive[1999].valid_time).getTime() - 1).toISOString());
    });

    const frames = Array.from({length: 300}, (_, i) => ({
        valid: new Date(new Date('2026-12-01T01:01:36Z').getTime() - i * 300000), path: `scan-${i}`,
    }));
    it('uses real scans at the requested interval across midnight', () => {
        const selected = selectTimelineFrames(frames, {intervalMinutes: 60, numberOfFrames: 4});
        expect(selected.map(f => f.valid.toISOString())).toEqual([
            '2026-12-01T01:01:36.000Z', '2026-12-01T00:01:36.000Z',
            '2026-11-30T23:01:36.000Z', '2026-11-30T22:01:36.000Z',
        ]);
        expect(selected.every(f => frames.includes(f))).toBe(true);
    });
    it('moves the loaded frames into a dragged historical selection', () => {
        const start = new Date('2026-11-30T12:00Z');
        const selected = selectTimelineFrames(frames, {
            windowStart: start, intervalMinutes: 30, frameSkip: 2,
            nativeIntervalMs: 300000, numberOfFrames: 3,
        });
        expect(selected).toHaveLength(3);
        expect(selected.every(f => f.valid >= start && f.valid <= new Date('2026-11-30T15:00Z'))).toBe(true);
        expect(selected[0].valid - selected[1].valid).toBe(3600000);
    });
    it('handles a missing scan and an empty historical range without inventing times', () => {
        const selected = selectTimelineFrames(frames.filter((_, i) => i !== 12), {
            intervalMinutes: 60, numberOfFrames: 2,
        });
        expect(selected[0].valid - selected[1].valid).toBe(65 * 60000);
        expect(selectTimelineFrames(frames, {end: new Date('2026-11-29T00:00Z')})).toEqual([]);
    });
    it.each([3, 5])('keeps loaded scans aligned when %i-frame spacing is refreshed', skip => {
        const initial = frames.slice(10);
        const selected = selectTimelineFrames(initial, {frameSkip: skip, numberOfFrames: 4});
        const anchorTime = selected[0].valid;
        for (let added = 1; added < skip; added++) {
            const refreshed = selectTimelineFrames(frames.slice(10 - added), {
                frameSkip: skip, numberOfFrames: 4, anchorTime,
            });
            expect(refreshed).toEqual(selected);
        }
        const advanced = selectTimelineFrames(frames.slice(10 - skip), {
            frameSkip: skip, numberOfFrames: 4, anchorTime,
        });
        expect(advanced.slice(1)).toEqual(selected.slice(0, -1));
        expect(advanced[0]).toBe(frames[10 - skip]);
    });
    it('anchors minute intervals and skips together instead of restarting at the newest scan', () => {
        const selected = selectTimelineFrames(frames.slice(12), {intervalMinutes: 15, frameSkip: 2, numberOfFrames: 4});
        const refreshed = selectTimelineFrames(frames.slice(8), {
            anchorTime: selected[0].valid, intervalMinutes: 15, frameSkip: 2, numberOfFrames: 4,
        });
        expect(refreshed).toEqual(selected);
    });
    it('preserves a retained phase despite irregular scan timestamps', () => {
        const scans = [25, 24, 23, 20, 19, 17, 15, 14, 11].map(minute => ({
            valid: new Date(Date.UTC(2026, 11, 3, 0, minute)),
        }));
        expect(selectTimelineFrames(scans, {anchorTime: scans[3].valid, frameSkip: 3, numberOfFrames: 3}))
            .toEqual([scans[0], scans[3], scans[6]]);
    });
});
