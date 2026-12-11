import {afterEach, describe, expect, it, vi} from 'vitest';

const state = vi.hoisted(() => ({now: 0, contourCalls: 0}));
vi.mock('../../external/autumnplot-gl-extensions/contours/packed-contours.cjs', () => ({
    default: async () => {
        state.now += 5;
        return {
            getContourLevelsFloat32: () => {state.now += 2; return [1];},
            makeContoursFloat32: () => {
                state.contourCalls++;
                state.now += 11;
                return {values: new Float32Array([1]), offsets: new Uint32Array([0, 1]), coordinates: new Float32Array([0, 0])};
            },
        };
    },
}));
import {createPackedContourHandler} from '../../external/autumnplot-gl-extensions/src/PackedContourHandler.js';

afterEach(() => vi.unstubAllGlobals());

describe('contour worker timing boundaries', () => {
    it('prepares a range after smoothing, and skips all-missing and out-of-range contours', async () => {
        state.now=0;state.contourCalls=0;
        vi.stubGlobal('performance',{timeOrigin:1000,now:()=>state.now});
        const postMessage=vi.fn();vi.stubGlobal('self',{postMessage});
        const smooth=vi.fn(async()=>({data:new Float32Array([2,3,2,3]),backend:'wasm'}));
        const handler=createPackedContourHandler({smooth});
        const request={id:1,operation:'prepare',data:new Float32Array([0,10,0,10]),
            coordinates:{x:[0,1],y:[0,1]},options:{smoothing:{passesX:1,passesY:1}}};
        await handler({data:request});
        const prepared=postMessage.mock.calls.at(-1)[0].prepared;
        expect(prepared.range).toEqual({minimum:2,maximum:3});expect(smooth).toHaveBeenCalledTimes(1);
        expect(state.contourCalls).toBe(0);
        await handler({data:{...request,operation:'contour',data:prepared.data,range:prepared.range,options:{levels:[-1,2,3,8]}}});
        expect(postMessage.mock.calls.at(-1)[0]).toMatchObject({requestedLevelCount:4,retainedLevelCount:2,skippedLevelCount:2});
        expect(state.contourCalls).toBe(1);expect(smooth).toHaveBeenCalledTimes(1);
        for(const data of [prepared.data,new Float32Array(4).fill(NaN)]) {
            await handler({data:{...request,operation:'contour',data,options:{levels:[8]}}});
            expect(postMessage.mock.calls.at(-1)[0]).toMatchObject({computeMs:0,retainedLevelCount:0});
        }
        expect(state.contourCalls).toBe(1);
    });
    it('reports initialization, smoothing, level scan and compute separately with correlation', async () => {
        state.now = 0;
        vi.stubGlobal('performance', {timeOrigin: 1000, now: () => state.now});
        const postMessage = vi.fn();
        vi.stubGlobal('self', {postMessage});
        const handler = createPackedContourHandler({smooth: async data => {
            state.now += 7;
            return {data, backend: 'wasm'};
        }});
        const context = {frameKey: 'f6', field: 'height', levelGroup: 'interval:4'};
        const request = {id: 42, context, data: new Float32Array([0,2,0,2]), coordinates: {x: [0,1], y: [0,1]},
            options: {interval: 4, smoothing: {passesX: 1, passesY: 1}}};
        await handler({data: request});
        const [reply, transfer] = postMessage.mock.calls[0];
        expect(reply).toMatchObject({id: 42, context, receivedEpochMs: 1000, returnReadyEpochMs: 1025,
            initializationMs: 5, smoothingMs: 7, smoothingBackend: 'wasm', levelSelectionMs: 2,
            computeMs: 11, workerTotalMs: 25});
        expect(transfer).toHaveLength(3);
        await handler({data: {...request, options: {levels: [1]}}});
        expect(postMessage.mock.calls[1][0]).toMatchObject({initializationMs: 0, smoothingMs: 0,
            smoothingBackend: null, levelSelectionMs: 0, computeMs: 11, workerTotalMs: 11});
    });
});
