import {afterEach, describe, expect, it, vi} from 'vitest';
vi.mock('comlink', () => ({expose: vi.fn()}));
import {expose} from 'comlink';
import {makePolylines} from '../../external/autumnplot-gl-extensions/src/LineGeometry.js';
import {createLineGeometryPool, installLineGeometryPool} from '../../external/autumnplot-gl-extensions/src/LineGeometryPool.js';
import {packLine} from '../../external/autumnplot-gl-extensions/src/PackedLines.js';

afterEach(() => {vi.restoreAllMocks(); vi.unstubAllGlobals();});

it('the actual worker handler transfers its output buffers and reports errors with the request ID', async () => {
    const received = [], postMessage = vi.fn((data, transfers) => {
        received.push(structuredClone(data, {transfer: transfers ?? []}));
    });
    vi.stubGlobal('self', {postMessage});
    await import('../../external/autumnplot-gl-extensions/src/LineGeometry.worker.js');
    const lines = [{vertices: [[-100, 30], [-99, 31]]}];
    self.onmessage({data: {id: 7, lines, postedAt: Date.now()}});
    expect(received[0]).toMatchObject({id: 7});
    expect(received[0].buffers.vertices).toEqual(makePolylines(lines).vertices);
    expect(postMessage.mock.calls[0][0].buffers.vertices.byteLength).toBe(0);
    self.onmessage({data: {id: 8, lines: [{}], postedAt: Date.now()}});
    expect(received[1]).toMatchObject({id: 8, error: expect.any(String)});
});

it('expands compact worker inputs losslessly without detaching their cached coordinates', () => {
    const lines = [{vertices:[[-100.1234567,30.1234567],[-99.1234567,31.1234567],[-98.1234567,32.1234567]]}];
    const packed = [{vertices:packLine(lines[0].vertices)}];
    const original = makePolylines(lines), compact = makePolylines(packed);
    expect(compact.vertices).toEqual(original.vertices);expect(compact.extrusion).toEqual(original.extrusion);
    expect(packed[0].vertices.byteLength).toBe(48);
});

it('matches upstream polyline buffers exactly, including offsets, data, zoom, masking and empty inputs', async () => {
    await import('autumnplot-gl/lib/PlotLayer.worker.js');
    const original = expose.mock.calls.at(-1)[0].makePolyLines;
    const cases = [[], [{vertices: []}], [{vertices: [[-100, 30], [-99, 31], [-98, 30]]}],
        [{vertices: [[-100, 30], [-99, 31]], offsets: [[0, 1], [2, 3]], data: [1, 4], zoom: 2},
         {vertices: [[-95, 30], [-94, 31], [-90, 32]], offsets: [[0, 1], [2, 3], [4, 5]], data: [2, NaN, 6], zoom: 4}],
        [{vertices: [[179, 60], [-179, 61], [-170, 65]]}]];
    for (const lines of cases) {
        const expected = original(lines), actual = makePolylines(lines);
        expect(Object.keys(actual)).toEqual(Object.keys(expected));
        for (const key of Object.keys(expected)) expect(new Uint32Array(actual[key].buffer)).toEqual(new Uint32Array(expected[key].buffer));
    }
});

class WorkerHarness {
    constructor() {this.jobs = []; this.terminate = vi.fn();}
    postMessage(job) {this.jobs.push(structuredClone(job));}
    finish() {
        const job = this.jobs.shift(), buffers = makePolylines(job.lines);
        const data = {id: job.id, buffers, computeMs: 1, receivedAt: job.postedAt,
            postedAt: job.postedAt, returnReadyAt: Date.now(), outputBytes: Object.values(buffers).reduce((n, v) => n + v.byteLength, 0)};
        this.onmessage({data: structuredClone(data, {transfer: Object.values(buffers).map(v => v.buffer)})});
        expect(buffers.vertices.byteLength).toBe(0);
    }
}
const lines = [{vertices: [[-100, 30], [-99, 31]]}];

describe('dedicated line geometry pool', () => {
    it('bounds active jobs, queues additional work, transfers owned outputs and preserves input data', async () => {
        const workers = [], timings = [];
        const pool = createLineGeometryPool({size: 2, workerFactory: () => {const w = new WorkerHarness(); workers.push(w); return w;}, onTiming: t => timings.push(t)});
        const before = structuredClone(lines);
        const a = pool.calculate(lines), b = pool.calculate(lines), c = pool.calculate(lines);
        expect(workers).toHaveLength(2);
        expect(workers.map(w => w.jobs.length)).toEqual([1, 1]);
        workers[0].finish();
        expect(workers[0].jobs).toHaveLength(1);
        workers[1].finish(); workers[0].finish();
        const results = await Promise.all([a, b, c]);
        expect(results[0].vertices).toEqual(makePolylines(lines).vertices);
        expect(lines).toEqual(before);
        expect(timings).toHaveLength(3);
        expect(timings[0]).toMatchObject({computeMs: 1, workerCount: 2, paths: 1});
        pool.dispose();
    });
    it('waits for capacity and rejects every waiter on worker failure', async () => {
        const workers = [];
        const pool = createLineGeometryPool({size: 1, maxPending: 2, workerFactory: () => {const w = new WorkerHarness(); workers.push(w); return w;}});
        const a = pool.calculate(lines), b = pool.calculate(lines), c = pool.calculate(lines);
        const expected = [a,b,c].map(promise => expect(promise).rejects.toThrow('failed'));
        workers[0].onerror({message: 'failed'});
        await Promise.all(expected);
        await expect(pool.calculate(lines)).rejects.toThrow('disposed');
        expect(workers[0].terminate).toHaveBeenCalledOnce();
    });
    it('drains a burst larger than the worker queue without dropping geometry', async () => {
        const workers=[];
        const pool=createLineGeometryPool({size:1,maxPending:2,workerFactory:() => {
            const worker=new WorkerHarness();workers.push(worker);return worker;
        }});
        const jobs=Array.from({length:80},() => pool.calculate(lines));
        for (let i=0;i<jobs.length;i++) {expect(workers[0].jobs).toHaveLength(1);workers[0].finish();}
        expect(await Promise.all(jobs)).toHaveLength(80);
        pool.dispose();
    });
    it('uploads returned geometry with unchanged rendering options and records setup time', async () => {
        class Collection {constructor(gl, buffers, opts) {Object.assign(this, {gl, buffers, opts});}}
        Collection.make = vi.fn();
        const buffers = makePolylines(lines), timing = vi.fn(), dispose = vi.fn();
        const restore = installLineGeometryPool(Collection, {pool: {calculate: async () => buffers, dispose}, onTiming: timing});
        expect(Collection.acceptsPackedLines).toBe(true);
        const gl = {}, opts = {line_width: 2, line_style: '--'};
        const collection = await Collection.make(gl, lines, opts);
        expect(collection).toMatchObject({gl, buffers, opts});
        expect(timing).toHaveBeenCalledWith(expect.objectContaining({paths: 1, outputBytes: buffers.vertices.byteLength + buffers.extrusion.byteLength}));
        restore(); expect(dispose).toHaveBeenCalledOnce();
        expect(Collection.acceptsPackedLines).toBeUndefined();
    });
});
