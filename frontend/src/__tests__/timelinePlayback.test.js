import {afterEach,expect,it,vi} from 'vitest';
import {createTimelinePlayback} from '../services/timelinePlayback.js';
afterEach(() => vi.useRealTimers());
const deferred=() => {let resolve;const promise=new Promise(r => {resolve=r;});return {promise,resolve};};
function setup({count=117,prepare=async () => true,index=0}={}) {
    const keys=Array.from({length:count},(_,i) => String(i)),shown=[],errors=[];
    const player=createTimelinePlayback({getKeys:() => keys,getIndex:() => index,prepare,
        show:i => {index=i;shown.push(i);},dwellMs:() => 10,endPauseMs:() => 50,onError:e => errors.push(e)});
    return {player,shown,errors};
}
it('wraps a 117-frame loop repeatedly in both directions',async () => {
    vi.useFakeTimers();const {player,shown}=setup();
    player.toggle('loop-fwd');await vi.advanceTimersByTimeAsync(2500);
    expect(shown.filter(i => i===0).length).toBeGreaterThanOrEqual(2);
    player.stop();shown.length=0;player.toggle('loop-back');await vi.advanceTimersByTimeAsync(2500);
    expect(shown.filter(i => i===116).length).toBeGreaterThanOrEqual(2);player.stop();
});
it('toggles off while frame 1 is loading at the wrap, without a stale restart',async () => {
    vi.useFakeTimers();const gate=deferred();const {player,shown}=setup({index:116,
        prepare:async () => gate.promise});
    player.toggle('loop-fwd');await vi.advanceTimersByTimeAsync(61);
    expect(player.active).toBe(true);player.toggle('loop-fwd');expect(player.active).toBe(false);
    gate.resolve(true);await vi.advanceTimersByTimeAsync(1000);
    expect(shown).toEqual([]);expect(vi.getTimerCount()).toBe(0);
});
it('rejects the old run after stopping and restarting the same mode',async () => {
    vi.useFakeTimers();const gates=[deferred(),deferred()];let request=0;
    const {player,shown}=setup({prepare:() => gates[Math.min(request++,1)].promise});
    player.toggle('loop-fwd');await vi.advanceTimersByTimeAsync(10);
    player.stop();player.toggle('loop-fwd');await vi.advanceTimersByTimeAsync(10);
    gates[0].resolve(true);await vi.advanceTimersByTimeAsync(0);expect(shown).toEqual([]);
    gates[1].resolve(true);await vi.advanceTimersByTimeAsync(0);expect(shown).toEqual([1]);player.stop();
});
it('retries an unready wrap without repeating the end pause and recovers from errors',async () => {
    vi.useFakeTimers();let calls=0;const {player,shown,errors}=setup({index:116,prepare:async () => {
        calls++;if(calls===1) throw Error('temporary fetch failure');return calls>2;
    }});
    player.toggle('loop-fwd');await vi.advanceTimersByTimeAsync(81);
    expect(shown[0]).toBe(0);expect(errors).toHaveLength(1);player.stop();
});

it('suspends a pending wrap across a shifted timeline and resumes the same mode',async () => {
    vi.useFakeTimers();
    let keys=['a','b','c'],index=2;
    const gate=deferred(),shown=[];
    const prepare=vi.fn().mockImplementationOnce(() => gate.promise).mockResolvedValue(true);
    const player=createTimelinePlayback({getKeys:() => keys,getIndex:() => index,prepare,
        show:i => {index=i;shown.push(keys[i]);},dwellMs:() => 10,endPauseMs:() => 50});
    player.toggle('loop-fwd');await vi.advanceTimersByTimeAsync(61);
    const resume=player.suspend();
    keys=['b','c','d'];index=1;
    await vi.advanceTimersByTimeAsync(100);
    expect(shown).toEqual([]);expect(player.mode).toBe('loop-fwd');
    resume();resume();await vi.advanceTimersByTimeAsync(11);
    expect(shown).toEqual(['d']);
    gate.resolve(true);await vi.advanceTimersByTimeAsync(0);
    expect(shown).toEqual(['d']);
    await vi.advanceTimersByTimeAsync(70);
    expect(shown).toContain('b');player.stop();
});
it('preserves a user pause while a timeline commit is suspended',async () => {
    vi.useFakeTimers();const {player,shown}=setup();
    player.toggle('rock');const resume=player.suspend();player.stop();resume();
    await vi.advanceTimersByTimeAsync(500);
    expect(shown).toEqual([]);expect(vi.getTimerCount()).toBe(0);
});
