import {expect,it,vi} from 'vitest';
import {createFrameRestoreScheduler} from '../services/frameRestoreScheduler.js';
const tick=() => new Promise(resolve => setTimeout(resolve,0));
it('bounds active restores and drops obsolete seeks before invoking their loader', async () => {
    const gates=[], started=[];
    const scheduler=createFrameRestoreScheduler({restore:async (key,relevant) => {
        started.push(key);await new Promise(resolve => gates.push(resolve));return relevant();
    }});
    scheduler.setWindow(['0','1','2','3']);
    const jobs=['0','1','2','3'].map(key => scheduler.request(key));
    await tick();expect(started).toEqual(['0','1']);
    for (let n=4;n<100;n++) {scheduler.setWindow([String(n)]);jobs.push(scheduler.request(String(n)));}
    expect(scheduler.snapshot()).toEqual({activeRestores:2,queuedRestores:1});
    gates.splice(0).forEach(resolve => resolve());await tick();
    expect(started).toEqual(['0','1','99']);
    gates.splice(0).forEach(resolve => resolve());
    const results=await Promise.all(jobs);
    expect(results.filter(Boolean)).toHaveLength(1);expect(results.at(-1)).toBe(true);
});
it('coalesces duplicate keys and settles queued jobs on disposal', async () => {
    const restore=vi.fn(async () => true),scheduler=createFrameRestoreScheduler({restore});
    scheduler.setWindow(['a']);const first=scheduler.request('a');
    expect(scheduler.request('a')).toBe(first);
    scheduler.dispose();expect(await first).toBe(false);expect(restore).not.toHaveBeenCalled();
    expect(await scheduler.request('b')).toBe(false);
});
