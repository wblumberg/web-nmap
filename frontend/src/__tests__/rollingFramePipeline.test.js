import { describe, expect, it, vi } from 'vitest';
import {forecastPreparationOptions} from '../services/framePreparation.js';

import {
    estimateFrameBytes,
    runRollingFramePipeline,
} from '../services/rollingFramePipeline.js';

const deferred = () => {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
};

describe('runRollingFramePipeline', () => {
    it('rejects invalid preparation limits instead of opening an unbounded window',async()=>{
        for(const prepareConcurrency of [NaN,Infinity,5,0,2.5])await expect(runRollingFramePipeline([0],async i=>i,async()=>{}, {prepareConcurrency})).rejects.toThrow('concurrency');
    });
    it.each([3,4])('admits exactly %i concurrent preparations with the configured buffer window',async window=>{
        const options=forecastPreparationOptions('DYNAMICAL_RRFS',{getItem:()=>String(window)});
        const gates=Array.from({length:window+2},deferred),started=[];let active=0,peak=0;
        const pipeline=runRollingFramePipeline(gates.map((_,i)=>i),async i=>i,async i=>{
            started.push(i);peak=Math.max(peak,++active);await gates[i].promise;active--;
        },{networkConcurrency:2,prepareConcurrency:options.preparationConcurrency,maxBufferedItems:options.maxBufferedItems});
        await vi.waitFor(()=>expect(started).toEqual([0]));gates[0].resolve();
        await vi.waitFor(()=>expect(started).toHaveLength(window+1));expect(peak).toBe(window);
        gates.forEach(g=>g.resolve());await pipeline;expect(peak).toBe(window);
    });
    it('defaults to two, preserves the off switch, and rejects invalid browser overrides safely',()=>{
        const options=value=>forecastPreparationOptions('DYNAMICAL_RRFS',{getItem:()=>value});
        expect(options(null)).toEqual({preparationConcurrency:2,maxBufferedItems:3});
        expect(options('off').preparationConcurrency).toBe(1);
        for(const value of ['5','Infinity','-1','NaN','2.5'])expect(options(value).preparationConcurrency).toBe(2);
        expect(forecastPreparationOptions('DYNAMICAL_HRRR',{getItem:()=> '4'})).toEqual({preparationConcurrency:1});
    });
    it('bootstraps alone, then overlaps exactly two preparations while fetching ahead', async () => {
        const gates=Array.from({length:5},deferred),started=[];let active=0,peak=0;
        const pipeline=runRollingFramePipeline([0,1,2,3,4],async i=>i,async i=>{
            started.push(i);active++;peak=Math.max(peak,active);await gates[i].promise;active--;
        },{networkConcurrency:2,prepareConcurrency:2});
        await new Promise(r=>setTimeout(r,10));expect(started).toEqual([0]);
        gates[0].resolve();await new Promise(r=>setTimeout(r,15));
        expect(started).toEqual([0,1,2]);expect(peak).toBe(2);
        gates[2].resolve();await new Promise(r=>setTimeout(r,5));expect(started).toEqual([0,1,2]);
        gates[1].resolve();await new Promise(r=>setTimeout(r,15));
        expect(started).toContain(3);gates[3].resolve();gates[4].resolve();await pipeline;
        expect(peak).toBe(2);
    });
    it('drains concurrent preparations before rejecting an ordered failure', async()=>{
        const gate=deferred();let drained=false;
        const pipeline=runRollingFramePipeline([0,1,2],async i=>i,async i=>{
            if(i===1){await new Promise(r=>setTimeout(r,10));throw Error('failed frame');}
            if(i===2){await gate.promise;drained=true;}
        },{prepareConcurrency:2});
        const rejected=expect(pipeline).rejects.toThrow('failed frame');
        await new Promise(r=>setTimeout(r,20));expect(drained).toBe(false);
        gate.resolve();await rejected;expect(drained).toBe(true);
    });
    it('counts active preparation against the frame-buffer bound',async()=>{
        const gates=[deferred(),deferred(),deferred()],started=[],prepared=[];
        const pipeline=runRollingFramePipeline([0,1,2],async i=>{started.push(i);return new Uint8Array(16);},
            async(_,i)=>{prepared.push(i);await gates[i].promise;},
            {networkConcurrency:2,prepareConcurrency:2,maxBufferedItems:1,maxBufferedBytes:16});
        await new Promise(r=>setTimeout(r,10));expect(started).toEqual([0]);expect(prepared).toEqual([0]);
        gates[0].resolve();await new Promise(r=>setTimeout(r,10));expect(started).toEqual([0,1]);
        gates[1].resolve();await new Promise(r=>setTimeout(r,10));gates[2].resolve();await pipeline;
    });
    it('replenishes a rolling request slot without waiting for the whole group', async () => {
        const requests = [deferred(), deferred(), deferred()];
        const started = [];
        const prepared = [];

        const pipeline = runRollingFramePipeline(
            [0, 1, 2],
            item => {
                started.push(item);
                return requests[item].promise;
            },
            result => prepared.push(result),
            { networkConcurrency: 2 },
        );

        await Promise.resolve();
        expect(started).toEqual([0, 1]);

        requests[0].resolve('frame-0');
        await new Promise(resolve => setTimeout(resolve, 5));

        expect(prepared).toEqual(['frame-0']);
        expect(started).toEqual([0, 1, 2]);

        requests[1].resolve('frame-1');
        requests[2].resolve('frame-2');
        await pipeline;
        expect(prepared).toEqual(['frame-0', 'frame-1', 'frame-2']);
    });

    it('counts typed-array storage without double-counting shared values', () => {
        const data = new Float32Array(8);
        expect(estimateFrameBytes({ data, duplicate: data })).toBe(data.byteLength);
    });
});

describe('bounded lookahead behind a straggler',()=>{
 it('reuses a completed slot, preserves order and bounds outstanding frames',async()=>{
  const gates=Array.from({length:5},deferred),started=[],prepared=[];
  const pipeline=runRollingFramePipeline([0,1,2,3,4],i=>{started.push(i);return gates[i].promise;},(_,i)=>prepared.push(i),{networkConcurrency:2,maxBufferedItems:3,prepareConcurrency:2});
  await vi.waitFor(()=>expect(started).toEqual([0,1]));gates[1].resolve(new Uint8Array(8));
  await vi.waitFor(()=>expect(started).toEqual([0,1,2]));expect(prepared).toEqual([]);
  gates[2].resolve(new Uint8Array(8));await new Promise(r=>setTimeout(r,5));expect(started).toEqual([0,1,2]);
  gates[0].resolve(new Uint8Array(8));await vi.waitFor(()=>expect(started).toContain(3));gates[3].resolve(new Uint8Array(8));
  await vi.waitFor(()=>expect(started).toContain(4));gates[4].resolve(new Uint8Array(8));const stats=await pipeline;
  expect(prepared).toEqual([0,1,2,3,4]);expect(stats).toMatchObject({peakActiveFetches:2,peakOutstandingItems:3});
 });
 it('stops refilling on preparation failure and drains admitted fetches',async()=>{
  const gates=Array.from({length:6},deferred),started=[];
  const pipeline=runRollingFramePipeline([0,1,2,3,4,5],i=>{started.push(i);return gates[i].promise;},async()=>{throw Error('renderer failed');},{networkConcurrency:2,maxBufferedItems:3});
  const rejected=expect(pipeline).rejects.toThrow('renderer failed');await vi.waitFor(()=>expect(started).toEqual([0,1]));
  gates[1].resolve(1);await vi.waitFor(()=>expect(started).toEqual([0,1,2]));gates[0].resolve(0);await new Promise(r=>setTimeout(r,5));gates[2].resolve(2);
  await rejected;expect(started).toEqual([0,1,2]);
 });
});
