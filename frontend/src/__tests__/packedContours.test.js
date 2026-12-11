import {afterEach, describe, expect, it, vi} from 'vitest';
import {createPackedContourPool, installPackedContours, unpackContours} from '../../external/autumnplot-gl-extensions/src/PackedContours.js';
import {Float16Array} from '../services/decoding/float16.js';
const packed = () => ({values: new Float32Array([2,2,4]), offsets: new Uint32Array([0,2,3,4]), coordinates: new Float32Array([0,1,2,3,4,5,6,7])});
afterEach(() => vi.unstubAllGlobals());
describe('packed contour renderer adapter', () => {
    it('prewarms every worker exactly once and shares concurrent warmup callers', async () => {
        const workers=[];
        const pool=createPackedContourPool({size:2,workerFactory:()=>{
            const worker={postMessage:vi.fn(),terminate:vi.fn()};workers.push(worker);return worker;
        }});
        const first=pool.warmup(),second=pool.warmup();
        expect(first).toBe(second);
        expect(workers.map(w=>w.postMessage.mock.calls[0][0].operation)).toEqual(['warmup','warmup']);
        for (const worker of workers) worker.onmessage({data:{id:worker.postMessage.mock.calls[0][0].id,prepared:{warmed:true}}});
        expect((await first).every(result=>result.warmed)).toBe(true);
        await pool.warmup();expect(workers.every(w=>w.postMessage.mock.calls.length===1)).toBe(true);
        pool.dispose();
        await expect(pool.warmup()).rejects.toThrow('disposed');
    });

    it('shares worker smoothing and range across color groups, skips impossible jobs and updates CPU samples', async () => {
        let release;
        const source=new Float16Array([0,10,0,10]);
        class Field {
            constructor(){this.data=source;this.contourSmoothing={method:'gaussian'};
                this.grid={getGridCoords:()=>({x:[0,1],y:[0,1]}),transform:(x,y)=>[x,y]};}
            getTextureData(){return new Uint16Array(this.data.buffer);}
            getContours(){throw Error('Unexpected fallback');}
        }
        const pool={prepare:vi.fn(()=>new Promise(resolve=>{release=resolve;})),
            calculate:vi.fn(async()=>({values:new Float32Array(0),offsets:new Uint32Array([0]),coordinates:new Float32Array(0)})),dispose:vi.fn()};
        const onPrepared=vi.fn(),onTiming=vi.fn();
        const restore=installPackedContours(Field,{pool,onPrepared,onTiming});
        const field=new Field();
        const requests=[field.getContours({levels:[1,2,8]}),field.getContours({levels:[8,10]}),field.getContours({levels:[-2]})];
        expect(pool.prepare).toHaveBeenCalledTimes(1);
        const output=new Float16Array([0,3,0,3]);
        release({data:new Uint16Array(output.buffer),range:{minimum:0,maximum:3},jobId:6,smoothingMs:10,smoothingBackend:'wasm'});
        await Promise.all(requests);
        expect(pool.calculate).toHaveBeenCalledTimes(1);
        expect(pool.calculate.mock.calls[0][0].options.levels).toEqual([1,2]);
        expect(pool.calculate.mock.calls[0][0].options.smoothing).toBeUndefined();
        expect(onPrepared).toHaveBeenCalledTimes(1);
        expect([...field.data]).toEqual([0,3,0,3]);expect([...source]).toEqual([0,10,0,10]);
        expect(onTiming.mock.calls.filter(([timing])=>timing.skipped)).toHaveLength(2);
        expect(onTiming.mock.calls.every(([timing])=>timing.preparationId===6)).toBe(true);
        restore();
    });
    it('separates pool queue, synchronous copy, dispatch and return with a shared epoch clock', async () => {
        let now = 10;
        vi.stubGlobal('performance', {timeOrigin: 1000, now: () => now});
        const worker = {postMessage: vi.fn(() => {now += 3;}), terminate: vi.fn()};
        const pool = createPackedContourPool({size: 1, workerFactory: () => worker});
        const context = {frameKey: 'f1', field: 'ml_cape', levelGroup: 'levels:[100,250]'};
        const first = pool.calculate({context});
        now = 20;
        const second = pool.calculate({context: {...context, frameKey: 'f2'}});
        now = 30;
        worker.onmessage({data: {id: 1, packed: packed(), receivedEpochMs: 1015,
            returnReadyEpochMs: 1029, computeMs: 10, workerTotalMs: 14}});
        expect(await first).toMatchObject({jobId: 1, queueMs: 0, dispatchCopyMs: 3,
            dispatchToWorkerMs: 5, returnMs: 1, context});
        now = 50;
        worker.onmessage({data: {id: 2, packed: packed(), receivedEpochMs: 1035, returnReadyEpochMs: 1048}});
        expect(await second).toMatchObject({jobId: 2, queueMs: 10, dispatchCopyMs: 3,
            dispatchToWorkerMs: 5, returnMs: 2, enqueuedEpochMs: 1020, dispatchedEpochMs: 1030,
            context: {...context, frameKey: 'f2'}});
        pool.dispose();
    });
    it('preserves levels, path boundaries and vertex order, transforming each point once', () => {
        const transform = vi.fn((x,y) => [x+10,y-10]);
        expect(unpackContours(packed(), transform)).toEqual({2: [[[10,-9],[12,-7]],[[14,-5]]],4: [[[16,-3]]]});
        expect(transform).toHaveBeenCalledTimes(4);
        expect(unpackContours({values:[],offsets:[0],coordinates:[]})).toEqual({});
        expect(() => unpackContours({values:[1],offsets:[0,5],coordinates:[]})).toThrow('Invalid');
    });
    it('bounds workers, queues requests, and rejects active/queued work when disposed', async () => {
        const workers=[];
        const pool=createPackedContourPool({size:2, workerFactory:()=>{const w={postMessage:vi.fn(),terminate:vi.fn()};workers.push(w);return w;}});
        const a=pool.calculate({}),b=pool.calculate({}),c=pool.calculate({});
        expect(workers).toHaveLength(2);
        workers[0].onmessage({data:{id:1,packed:packed()}});
        await a;
        expect(workers[0].postMessage).toHaveBeenCalledTimes(2);
        const bCheck=expect(b).rejects.toThrow('disposed'),cCheck=expect(c).rejects.toThrow('disposed');
        pool.dispose(); await Promise.all([bCheck,cCheck]);
        expect(workers.every(w=>w.terminate.mock.calls.length===1)).toBe(true);
    });
    it('shares line/label work, keeps inputs attached, retries errors through upstream, and restores the method', async () => {
        class Field {
            constructor() {this.data=new Float32Array([1,2,3,4]);this.grid={getGridCoords:()=>({x:[0,1],y:[0,1]}),transform:(x,y)=>[x,y]};}
            getTextureData(){return this.data;}
            async getContours(){return {fallback:[]};}
        }
        const original=Field.prototype.getContours;
        const pool={calculate:vi.fn(async()=>packed()),prepare:vi.fn(async ({options})=>({
            range:{minimum:1,maximum:4},jobId:17,
            ...(options.smoothing ? {smoothingMs:12,smoothingBackend:'wasm'} : {}),
        })),dispose:vi.fn()}, warn=vi.fn();
        const onTiming=vi.fn();
        const onPrepared=vi.fn();
        const restore=installPackedContours(Field,{pool,onFallback:warn,onTiming,onPrepared,
            getContext:()=>({frameKey:'frame-6',field:'height',smoothingId:'smooth-1'})});
        const field=new Field();
        const [lines,labels]=await Promise.all([field.getContours({interval:2}),field.getContours({interval:2})]);
        expect(lines).toBe(labels);expect(pool.calculate).toHaveBeenCalledTimes(1);expect(field.data.byteLength).toBe(16);
        expect(pool.prepare).toHaveBeenCalledTimes(1);
        pool.calculate.mockRejectedValueOnce(new Error('kernel failure'));
        expect(await field.getContours({levels:[3]})).toEqual({fallback:[]});expect(warn).toHaveBeenCalledTimes(1);
        field.contourSmoothing={passesX:6,passesY:6};
        await field.getContours({levels:[3]});
        expect(onTiming.mock.calls.at(-1)[0]).toMatchObject({frameKey:'frame-6',field:'height',
            levelGroup:'levels:[3];tri:false',smoothingId:'smooth-1',smoothingMs:0,smoothingBackend:null});
        expect(onPrepared.mock.calls.at(-1)[0]).toMatchObject({smoothingMs:12,smoothingBackend:'wasm'});
        expect(pool.prepare.mock.calls.at(-1)[0].options.smoothing).toEqual({passesX:6,passesY:6});
        field.contourSmoothing={passesX:7,passesY:7};
        pool.prepare.mockRejectedValueOnce(new Error('smoothing failure'));
        await expect(field.getContours({levels:[4]})).rejects.toThrow('smoothing failure');
        expect(warn).toHaveBeenCalledTimes(1); // Never silently render unsmoothed output.
        restore();expect(Field.prototype.getContours).toBe(original);expect(pool.dispose).toHaveBeenCalledTimes(1);
    });
});
