import {describe, it, expect, vi} from 'vitest';
import {createLiveUpdateQueue} from '../services/liveUpdateQueue.js';

const payload = minute => ({source_id: 'MRMS', key: String(minute),
    valid_time: new Date(Date.UTC(2026, 11, 3, 0, minute)).toISOString()});
function harness() {
    const state = {visible: false, enabled: true}, tasks = [], apply = vi.fn();
    const onError = vi.fn();
    const queue = createLiveUpdateQueue({isVisible: () => state.visible,
        isEnabled: () => state.enabled, limit: () => 3,
        enqueue: task => tasks.push(task), apply, onError});
    return {queue, state, tasks, apply, onError};
}
describe('live updates while backgrounded', () => {
    it('retains a bounded, deduplicated window and catches up in time order on return', async () => {
        const h = harness();
        for (let minute = 0; minute < 120; minute++) h.queue.push(payload(minute));
        h.queue.push(payload(118)); h.queue.push(payload(0));
        expect(h.queue.size).toBe(3); expect(h.tasks).toHaveLength(0);
        expect(h.apply).not.toHaveBeenCalled();
        h.state.visible = true; h.queue.flush(); h.queue.flush();
        expect(h.tasks).toHaveLength(1);
        await h.tasks.shift()();
        expect(h.apply.mock.calls.map(([event]) => event.key)).toEqual(['117','118','119']);
        expect(h.queue.size).toBe(0);
    });
    it('stops between frames when hidden and continues after a failed update', async () => {
        const h = harness();
        h.queue.push(payload(1)); h.queue.push(payload(2)); h.queue.push(payload(3));
        h.apply.mockImplementationOnce(() => {h.state.visible = false;});
        h.state.visible = true; h.queue.flush(); await h.tasks.shift()();
        expect(h.apply).toHaveBeenCalledTimes(1); expect(h.queue.size).toBe(2);
        h.apply.mockRejectedValueOnce(new Error('decode failed'));
        h.state.visible = true; h.queue.flush(); await h.tasks.shift()();
        expect(h.apply).toHaveBeenCalledTimes(3); expect(h.onError).toHaveBeenCalledOnce();
    });
    it('drops pending work when auto-update is disabled', async () => {
        const h = harness();
        h.queue.push(payload(1)); h.state.visible = true; h.queue.flush();
        h.state.enabled = false; h.queue.clear();
        await h.tasks.shift()(); h.queue.push(payload(2));
        expect(h.apply).not.toHaveBeenCalled(); expect(h.queue.size).toBe(0);
    });
});
