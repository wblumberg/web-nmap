import {describe, expect, it, vi} from 'vitest';
import {shouldAppendLiveFrame} from '../services/liveTimelineSelection.js';

const time = minute => new Date(Date.UTC(2026, 11, 3, 0, minute, 36));
const event = minute => ({source_id: 'GOES', key: `scan-${minute}`, valid_time: time(minute).toISOString()});
const listTimes = minutes => vi.fn(async () => minutes.map(minute => event(minute)));

describe('live scan spacing', () => {
    it.each([3, 5])('adds only every %ith actual scan and preserves spacing after advancing', async frameSkip => {
        let frames = [time(0)], accepted = [];
        for (let minute = 1; minute <= 12; minute++) {
            const inventory = Array.from({length: minute + 1}, (_, i) => i)
                .filter(i => time(i) >= frames.at(-1));
            const selected = await shouldAppendLiveFrame({event: event(minute), frames, frameSkip,
                listTimes: listTimes(inventory)});
            if (selected) {accepted.push(minute); frames = [...frames, time(minute)];}
        }
        expect(accepted).toEqual(frameSkip === 3 ? [3,6,9,12] : [5,10]);
    });
    it('counts available scans rather than assuming a fixed cadence or counting SSE notifications', async () => {
        const inventory = listTimes([0, 1, 4]);
        expect(await shouldAppendLiveFrame({event: event(7), frames: [time(0)], frameSkip: 3,
            listTimes: inventory})).toBe(true);
        expect(inventory.mock.calls[0]).toEqual(['GOES', {
            after: time(0).toISOString(), before: time(7).toISOString(), queryParams: undefined,
        }]);
        expect(await shouldAppendLiveFrame({event: event(4), frames: [time(0)], frameSkip: 3,
            listTimes: inventory})).toBe(false);
    });
    it('applies minute intervals along with the skip setting', async () => {
        const inventory = Array.from({length: 31}, (_, i) => i);
        const eligible = minute => shouldAppendLiveFrame({event: event(minute), frames: [time(0)],
            frameSkip: 2, intervalMinutes: 5, listTimes: listTimes(inventory.filter(i => i <= minute))});
        expect(await eligible(5)).toBe(false);
        expect(await eligible(10)).toBe(true);
        expect(await eligible(11)).toBe(false);
    });
    it('ignores late scans and avoids extra catalog work for unspaced loops', async () => {
        const inventory = listTimes([]);
        expect(await shouldAppendLiveFrame({event: event(1), frames: [time(3)], frameSkip: 3,
            listTimes: inventory})).toBe(false);
        expect(await shouldAppendLiveFrame({event: event(4), frames: [time(3)], frameSkip: 1,
            listTimes: inventory})).toBe(true);
        expect(inventory).not.toHaveBeenCalled();
    });
});
