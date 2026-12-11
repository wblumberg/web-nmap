import {describe,it,expect,vi} from 'vitest';
vi.mock('autumnplot-gl',()=>({PlotLayer:class {
    constructor(id,field){Object.assign(this,{id,field});}
    onAdd(map,gl){return this.field.onAdd(map,gl);}
    render(gl,matrix){this.field.render?.(gl,matrix);}
}}));
vi.mock('autumnplot-gl-extensions',async()=>({
    ...await vi.importActual('../../external/autumnplot-gl-extensions/src/MultiPlotLayer.js'),
    ScatterometerTimeSeriesLayer:class{},TemporalScatterometerLayer:class{},
}));
vi.mock('../views/panels/dataSelector.js', () => ({DataSelector: {}}));
vi.mock('../domain/dataProducts/productIndex.js', () => ({PRODUCT_SUITES: {}}));
import {PlotLayer} from 'autumnplot-gl';
import {buildProgressiveMultiLayers} from '../domain/layerBuilder.js';
import {resolveRendererPerformance} from '../services/rendererPerformance.js';
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
const tick=()=>new Promise(r=>setTimeout(r,0));
async function setup(fail=false){
    const gates=[null,deferred(),deferred()],started=[],disposed=[];
    const suite={make_layers(data){return {layers:['a','b'].map(id=>new PlotLayer(id,{
        async onAdd(){started.push([data,id]);if(data)await gates[data].promise;if(fail&&data===1&&id==='b')throw Error('setup failure');},
        dispose(){disposed.push([data,id]);},
    })),sampler:()=>data};}};
    const progressive=buildProgressiveMultiLayers(suite,'0',0,{});
    progressive.layers.forEach(layer=>layer.onAdd({triggerRepaint(){}},{}));
    await tick();return {progressive,gates,started,disposed};
}
describe('ordered two-frame preparation',()=>{
    it('passes the catalog frame limit to an imagery loop instead of falling back to four', async () => {
        vi.stubGlobal('window', {});
        const {makeSourceEntry} = await import('../views/panels/productManager.js');
        vi.unstubAllGlobals();
        const entry = makeSourceEntry('GOES', [{source_id: 'GOES', gpu_frame_budget_bytes: 1000,
            gpu_frame_max_frames: 64, gpu_upload_ahead_frames: 6}]);
        const suite = {make_layers() {return {layers: [new PlotLayer('image', {
            onAdd: async () => {}, dispose() {},
            texture: {texture: {}, spec: {width: 1, height: 1, format: 0x1908, type: 0x1401}},
        })]};}};
        const p = buildProgressiveMultiLayers(suite, '0', {}, {});
        p.layers.forEach(layer => layer.onAdd({triggerRepaint() {}}, {})); await tick();
        const keys = Array.from({length: 34}, (_, i) => String(i));
        p.controller.configureFrameRing({keys, gpuBytes: entry.gpu_frame_budget_bytes,
            maxFrames: entry.gpu_frame_max_frames ?? 4, loadFrame: async () => ({})});
        p.controller.setPreloadEnabled(false);
        for (const key of keys.slice(1)) await p.addFrame(key, {});
        expect(p.controller.getFrameCacheDiagnostics().residentFrames).toBe(34);
        expect(p.controller.getFrameCacheDiagnostics().frameLimit).toBe(64);
        p.controller.dispose(); p.layers.forEach(layer => layer.onRemove());
    });
    it.each([ [1, '9'], [-1, '7'] ])('evicts the farthest future frame when looping in direction %s', async (direction, victim) => {
        const suite = {make_layers() {return {layers: [new PlotLayer('model', {
            onAdd: async () => {}, dispose() {},
            texture: {texture: {}, spec: {width: 1, height: 1, format: 0x1908, type: 0x1401}},
        })]};}};
        const p = buildProgressiveMultiLayers(suite, '0', {}, {});
        p.layers.forEach(layer => layer.onAdd({triggerRepaint() {}}, {}));await tick();
        const keys = Array.from({length: 10}, (_, i) => String(i));
        p.controller.configureFrameRing({keys, maxFrames: 4, gpuBytes: 1000, loadFrame: async () => ({})});
        p.controller.setPreloadEnabled(false);
        for (const key of keys.slice(1)) await p.addFrame(key, {});
        expect(p.layers[0].getKeys()).toEqual(['0', '7', '8', '9']);
        p.controller.setPlaybackPolicy({dwellMs: 100, direction});
        p.controller.setPreloadEnabled(true);
        const target = direction > 0 ? '1' : '6';
        expect(await p.controller.prepareKey(target)).toBe(true);
        expect(p.layers[0].getKeys()).toEqual(['0', '7', '8', '9'].filter(key => key !== victim).concat(target));
        expect(p.controller.getFrameCacheDiagnostics().residentFrames).toBe(4);
        p.controller.dispose();p.layers.forEach(layer => layer.onRemove());
    });
    it('keeps extended model loops warm beyond eight frames, then evicts by bytes', async () => {
        const config = resolveRendererPerformance(), remote = vi.fn(async () => ({}));
        const makeLayers = vi.fn(() => ({layers: [new PlotLayer('model', {
            onAdd: async () => {}, dispose() {},
            texture: {texture: {}, spec: {width: 2048, height: 2048, format: 0x1908, type: 0x1401}},
        })]}));
        const p = buildProgressiveMultiLayers({make_layers: makeLayers}, '0', {}, {});
        p.layers.forEach(layer => layer.onAdd({triggerRepaint() {}}, {})); await tick();
        const keys = Array.from({length: 60}, (_, i) => String(i));
        p.controller.configureFrameRing({keys, gpuBytes: config.gpuCacheBytes,
            maxFrames: config.gpuCacheFrames, loadFrame: remote});
        p.controller.setPreloadEnabled(false);
        for (const key of keys.slice(1, 24)) await p.addFrame(key, {});
        for (const key of keys.slice(0, 24)) {
            expect(await p.controller.prepareKey(key)).toBe(true);
            p.controller.setKey(key);
        }
        expect(p.controller.getFrameCacheDiagnostics().residentFrames).toBe(24);
        expect(makeLayers).toHaveBeenCalledTimes(24);
        expect(remote).not.toHaveBeenCalled();
        for (const key of keys.slice(24)) await p.addFrame(key, {});
        expect(p.layers[0].getFrameDiagnostics().gpuBytes).toBeLessThanOrEqual(config.gpuCacheBytes);
        expect(p.controller.getFrameCacheDiagnostics().residentFrames).toBe(48);
        expect(p.controller.keys).toHaveLength(60);
        expect(await p.controller.prepareKey('0')).toBe(true);
        expect(remote).toHaveBeenCalledWith('0');
        p.controller.dispose();p.layers.forEach(layer => layer.onRemove());
    });
    it('keeps a 105-frame model loop resident when its estimated textures fit', async () => {
        const remote = vi.fn(async () => ({}));
        const suite = {make_layers() {return {layers: [new PlotLayer('model', {
            onAdd: async () => {}, dispose() {},
            texture: {texture: {}, spec: {width: 1024, height: 1280, format: 0x1908, type: 0x1401}},
        })]};}};
        const p = buildProgressiveMultiLayers(suite, '0', {}, {});
        p.layers.forEach(layer => layer.onAdd({triggerRepaint() {}}, {})); await tick();
        const keys = Array.from({length: 105}, (_, i) => String(i));
        p.controller.configureFrameRing({keys, gpuBytes: resolveRendererPerformance().gpuCacheBytes, loadFrame: remote});
        p.controller.setPreloadEnabled(false);
        for (const key of keys.slice(1)) await p.addFrame(key, {});
        for (const key of keys) {
            expect(await p.controller.prepareKey(key)).toBe(true);
            p.controller.setKey(key);
        }
        expect(p.controller.getFrameCacheDiagnostics().residentFrames).toBe(105);
        expect(remote).not.toHaveBeenCalled();
        p.controller.dispose(); p.layers.forEach(layer => layer.onRemove());
    });
    it('keeps the requested wrap frame while the displayed frame repaints',async () => {
        const gate=deferred();
        const suite={make_layers() {return {layers:[new PlotLayer('a',{onAdd:async () => {},dispose() {},
            texture:{texture:{},spec:{width:6,height:4,format:0x1908,type:0x1401}}})]};}};
        const p=buildProgressiveMultiLayers(suite,'0',{},{});
        p.layers.forEach(layer => layer.onAdd({triggerRepaint() {}},{}));await tick();
        p.controller.configureFrameRing({keys:['0','1'],gpuBytes:100,loadFrame:() => gate.promise});
        const wrap=p.controller.prepareKey('1');await tick();
        p.controller.setPreloadEnabled(false);p.controller.setKey('0');
        gate.resolve({});expect(await wrap).toBe(true);
        p.controller.setKey('1');expect(p.layers[0].activeKey).toBe('1');
        p.controller.dispose();p.layers.forEach(layer => layer.onRemove());
    });
    it('bounds rapid seek work and restores the newest target before obsolete lookahead', async () => {
        const gate=deferred(),remote=vi.fn(async key => {await gate.promise;return {key};});
        const suite={make_layers(data) {return {layers:[new PlotLayer('a',{
            onAdd:async () => {},dispose() {},field:data,
            texture:{texture:{},spec:{width:1,height:1,format:0x1908,type:0x1401}},
        })]};}};
        const p=buildProgressiveMultiLayers(suite,'0',{key:'0'},{});
        p.layers.forEach(layer => layer.onAdd({triggerRepaint() {}},{}));await tick();
        const keys=Array.from({length:100},(_,i) => String(i));
        p.controller.configureFrameRing({keys,gpuBytes:200,loadFrame:remote});
        p.controller.setPlaybackPolicy({dwellMs:10});p.controller.setKey('0');await tick();
        expect(remote).toHaveBeenCalledTimes(2);
        for (const key of keys.slice(1,80)) p.controller.setKey(key);
        expect(p.controller.getFrameCacheDiagnostics().activeRestores).toBe(2);
        expect(p.controller.getFrameCacheDiagnostics().queuedRestores).toBeLessThanOrEqual(7);
        p.controller.setPreloadEnabled(false);
        const ready=p.controller.prepareKey('79');gate.resolve();
        expect(await ready).toBe(true);p.controller.setKey('79');
        expect(remote).toHaveBeenCalledTimes(3);
        expect(p.layers[0].getKeys()).toEqual(['0','79']);
        expect(p.layers[0].activeKey).toBe('79');
        p.controller.dispose();p.layers.forEach(layer => layer.onRemove());
    });
    it('bounds CPU inputs and GPU frames across an 85-hour model load and reloads discarded hours', async () => {
        const value = key => ({data: new Float32Array(4).fill(Number(key))});
        const remote = vi.fn(async key => value(key));
        const suite = {make_layers(data) {return {layers: [new PlotLayer('model', {
            field: data, onAdd: async () => {}, dispose() {},
            texture: {texture: {}, spec: {width: 6, height: 4, format: 0x1908, type: 0x1401}},
        })], sampler: () => data.data[0]};}};
        const p = buildProgressiveMultiLayers(suite, '0', value('0'), {});
        p.layers.forEach(layer => layer.onAdd({triggerRepaint() {}}, {})); await tick();
        const keys = Array.from({length: 85}, (_, i) => String(i));
        p.controller.configureFrameRing({keys, maxFrames: 2, gpuBytes: 200, retainLocalFrames: true,
            maxLocalBytes: 48, loadFrame: remote, uploadAhead: 0});
        p.controller.setPreloadEnabled(false);
        for (const key of keys.slice(1)) {
            await p.addFrame(key, value(key));
            expect(p.controller.getFrameCacheDiagnostics().cpuBytes).toBeLessThanOrEqual(48);
            expect(p.layers[0].getFrameDiagnostics().gpuBytes).toBeLessThanOrEqual(200);
        }
        expect(p.controller.getFrameCacheDiagnostics()).toMatchObject({frameCount: 3,
            cpuBytes: 48, cpuBytesLimit: 48, residentFrames: 2, localEvictedFrames: 82});
        expect(p.controller.keys).toEqual(keys);
        expect(await p.controller.prepareKey('1')).toBe(true);
        expect(remote).toHaveBeenCalledWith('1');
        p.controller.setKey('1'); expect(p.controller.getSampler()()).toBe(1);
        expect(p.sampler()).toBe(1);
        expect(p.controller.getFrameCacheDiagnostics().cpuBytes).toBeLessThanOrEqual(48);
        await p.removeFrame('1');
        p.controller.dispose(); p.layers.forEach(layer => layer.onRemove());
        expect(p.sampler).toBeNull();
        expect(p.controller.getFrameCacheDiagnostics()).toMatchObject({frameCount: 0, cpuBytes: 0});
        expect(p.layers[0].getFrameDiagnostics()).toMatchObject({frameCount: 0, gpuBytes: 0});
    });
    it('requires a reload path before allowing CPU frame eviction', async () => {
        const {progressive: p} = await setup();
        expect(() => p.controller.configureFrameRing({keys: ['0'], gpuBytes: 200,
            retainLocalFrames: true, maxLocalBytes: 48})).toThrow('reload function');
    });
    it('does not resurrect an expired timeline frame when its network restoration finishes', async () => {
        const gate = deferred();
        const suite = {make_layers() {return {layers: [new PlotLayer('a', {
            onAdd: async () => {}, dispose() {},
        })]};}};
        const p = buildProgressiveMultiLayers(suite, '0', {}, {});
        p.layers.forEach(layer => layer.onAdd({triggerRepaint() {}}, {})); await tick();
        p.controller.configureFrameRing({keys: ['0', '1'], maxFrames: 2, gpuBytes: 1000,
            loadFrame: () => gate.promise, uploadAhead: 0});
        const restoring = p.controller.prepareKey('1'); await tick();
        const removing = p.removeFrame('1');
        gate.resolve({});
        expect(await restoring).toBe(false); await removing;
        expect(p.controller.keys).toEqual(['0']);
        expect(p.layers[0].getKeys()).toEqual(['0']);
        expect(await p.controller.prepareKey('1')).toBe(false);
    });
    it('caps upload lookahead by texture size as well as frame count', async () => {
        const remote = vi.fn(async () => ({}));
        const suite = {make_layers() {return {layers: [new PlotLayer('a', {
            onAdd: async () => {}, dispose() {},
            texture: {texture: {}, spec: {width: 6, height: 4, format: 0x1908, type: 0x1401}},
        })]};}};
        const p = buildProgressiveMultiLayers(suite, '0', {}, {});
        p.layers.forEach(layer => layer.onAdd({triggerRepaint() {}}, {})); await tick();
        p.controller.configureFrameRing({keys: ['0', '1', '2', '3'], maxFrames: 4, gpuBytes: 200,
            loadFrame: remote, uploadAhead: 4});
        p.controller.setKey('0'); await tick(); await tick();
        expect(remote).toHaveBeenCalledTimes(1);
        expect(p.layers[0].getFrameDiagnostics().gpuBytes).toBeLessThanOrEqual(200);
    });
    it('cancels a local restoration cleanly when the controller and map layers are removed', async () => {
        let block = false;
        const gate = deferred();
        const suite = {make_layers(value) {return {layers: [new PlotLayer('a', {
            async onAdd() {if (block && value === 1) await gate.promise;}, dispose() {},
        })]};}};
        const p = buildProgressiveMultiLayers(suite, '0', 0, {});
        p.layers.forEach(layer => layer.onAdd({triggerRepaint() {}}, {})); await tick();
        p.controller.configureFrameRing({keys: ['0', '1', '2'], maxFrames: 2, gpuBytes: 1000, retainLocalFrames: true, uploadAhead: 0});
        await p.addFrame('1', 1); await p.addFrame('2', 2);
        block = true;
        const restoring = p.controller.prepareKey('1'); await tick();
        p.controller.dispose(); p.layers.forEach(layer => layer.onRemove());
        gate.resolve();
        expect(await restoring).toBe(false);
        expect(p.controller.getFrameCacheDiagnostics().frameCount).toBe(0);
        expect(p.layers[0].getKeys()).toEqual([]);
    });
    it('bounds GPU frames while restoring evicted frames from retained local fields without calling the remote loader', async () => {
        const remote = vi.fn(), values = Array.from({length: 6}, (_, i) => ({data: new Uint16Array([i, i])}));
        const suite = {make_layers(data) {return {layers: [new PlotLayer('a', {
            onAdd: async () => {}, field: data,
            texture: {texture: {}, spec: {width: 2, height: 2, format: 0x1908, type: 0x1401}},
            dispose() {},
        })], sampler: () => data.data[0]};}};
        const p = buildProgressiveMultiLayers(suite, '0', values[0], {});
        p.layers.forEach(layer => layer.onAdd({triggerRepaint() {}}, {})); await tick();
        p.controller.configureFrameRing({keys: values.map((_, i) => String(i)), maxFrames: 2,
            gpuBytes: 1000, retainLocalFrames: true, loadFrame: remote, uploadAhead: 0});
        for (let i = 1; i < values.length; i++) await p.addFrame(String(i), values[i]);
        expect(p.layers[0].getKeys()).toEqual(['0', '5']);
        expect(p.controller.getFrameCacheDiagnostics()).toMatchObject({frameCount: 6, cpuBytes: 24, frameLimit: 2});
        expect(await p.controller.prepareKey('2')).toBe(true);
        expect(p.layers[0].getKeys()).toEqual(['0', '2']);
        p.controller.setKey('2'); expect(p.controller.getSampler()()).toBe(2);
        await p.controller.prepareKey('1');
        expect(p.layers[0].getKeys()).toHaveLength(2);
        expect(remote).not.toHaveBeenCalled();
        expect(p.controller.keys).toEqual(['0', '1', '2', '3', '4', '5']);
        await p.removeFrame('1'); expect(p.controller.getFrameCacheDiagnostics().frameCount).toBe(5);
        p.controller.dispose(); expect(p.controller.getFrameCacheDiagnostics().frameCount).toBe(0);
        expect(await p.controller.prepareKey('0')).toBe(false);
    });
    it('enforces a configured GPU byte budget using real layer accounting while retaining the virtual timeline', async () => {
        const disposed = [];
        const suite = {make_layers(data) {
            const texture = {texture: {}, spec: {width: 6, height: 4, format: 0x1908, type: 0x1401}};
            return {layers: ['lines', 'labels'].map(id => new PlotLayer(id, {
                onAdd: async () => {}, textures: new Map([['shared', texture]]),
                dispose: () => disposed.push([data, id]),
            }))};
        }};
        const p = buildProgressiveMultiLayers(suite, '0', 0, {});
        p.layers.forEach(layer => layer.onAdd({triggerRepaint() {}}, {}));
        await tick();
        p.controller.configureFrameRing({keys: ['0', '1', '2'], loadFrame: async () => null, gpuBytes: 200, uploadAhead: 0});
        await p.addFrame('1', 1);
        // Two frames share resources between their layers: 192 bytes, not 384.
        expect(p.layers.every(layer => layer.getKeys().join() === '0,1')).toBe(true);
        await p.addFrame('2', 2);
        // 288 bytes exceeds the limit, so evict the oldest non-active frame.
        expect(p.layers.every(layer => layer.getKeys().join() === '0,2')).toBe(true);
        expect(p.controller.keys).toEqual(['0', '1', '2']);
        expect(p.controller.getKey()).toBe('0');
        expect(disposed).toEqual([[1, 'lines'], [1, 'labels']]);
    });
    it('overlaps real component setup while publishing every layer, key and sampler in order',async()=>{
        const {progressive:p,gates,started}=await setup();
        const first=p.addFrame('1',1),second=p.addFrame('2',2);await tick();
        expect(started.filter(([n])=>n===1)).toHaveLength(2);expect(started.filter(([n])=>n===2)).toHaveLength(2);
        expect(p.controller.keys).toEqual(['0']);
        gates[2].resolve();await tick();expect(p.layers.every(l=>l.getKeys().join()==='0')).toBe(true);
        gates[1].resolve();await Promise.all([first,second]);
        expect(p.controller.keys).toEqual(['0','1','2']);
        expect(p.layers.every(l=>l.getKeys().join()==='0,1,2'&&l.staged.size===0)).toBe(true);
        p.controller.setKey('2');expect(p.controller.getSampler()()).toBe(2);
    });
    it('discards hidden resources and blocks later publication when an earlier setup fails',async()=>{
        const {progressive:p,gates,disposed}=await setup(true);
        const first=expect(p.addFrame('1',1)).rejects.toThrow('setup failure');
        const second=expect(p.addFrame('2',2)).rejects.toThrow('setup failure');
        gates[2].resolve();await tick();gates[1].resolve();await Promise.all([first,second]);
        expect(p.controller.keys).toEqual(['0']);expect(p.layers.every(l=>l.staged.size===0&&l.getKeys().join()==='0')).toBe(true);
        expect(disposed.filter(([n])=>n===1)).toHaveLength(2);expect(disposed.filter(([n])=>n===2)).toHaveLength(2);
        await p.addFrame('retry',0);expect(p.controller.keys).toEqual(['0','retry']);
    });
    it('does not publish if the map removes layers during preparation',async()=>{
        const {progressive:p,gates}=await setup();
        const adding=expect(p.addFrame('1',1)).rejects.toThrow('cancelled');
        p.layers.forEach(layer=>layer.onRemove());gates[1].resolve();await adding;
        expect(p.controller.keys).toEqual(['0']);expect(p.layers.every(l=>l.getKeys().length===0&&l.staged.size===0)).toBe(true);
        await expect(p.addFrame('2',2)).rejects.toThrow('cancelled');
        expect(p.layers.every(l=>l.getKeys().length===0)).toBe(true);
    });
});
