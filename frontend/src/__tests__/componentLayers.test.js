import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
vi.mock('autumnplot-gl', () => ({PlotLayer: class {
    constructor(id, field) {Object.assign(this, {id, field});}
    onAdd(map, gl) {return this.field.onAdd(map, gl);}
}}));
vi.mock('autumnplot-gl-extensions', async () => ({
    ...await vi.importActual('../../external/autumnplot-gl-extensions/src/MultiPlotLayer.js'),
    ScatterometerTimeSeriesLayer: class {}, TemporalScatterometerLayer: class {},
}));
import {PlotLayer} from 'autumnplot-gl';
import {buildProgressiveComponentLayers} from '../domain/layerBuilder.js';
import {runComponentFramePipeline} from '../services/componentFramePipeline.js';

const deferred = () => {
    let resolve;
    const promise = new Promise(done => {resolve = done;});
    return {promise, resolve};
};
beforeEach(() => vi.spyOn(console, 'info').mockImplementation(() => {}));
afterEach(() => vi.restoreAllMocks());

function setup(onAdd = async () => {}) {
    const disposed = [], started = [];
    const build = (id, fields) => new PlotLayer(id, {
        async onAdd() {started.push([id, fields]); await onAdd(id, fields);},
        dispose() {disposed.push([id, fields]);},
        texture: {texture: {}, spec: {width: 2, height: 2, format: 0x1908, type: 0x1401}},
    });
    const plan = {
        layerIds: ['fill', 'height', 'labels'], colorbar: ['legend'],
        components: [
            {id: 'height', dataKeys: ['h'], layerIds: ['height', 'labels'],
                make_layers: fields => ['height', 'labels'].map(id => build(id, fields))},
            {id: 'fill', dataKeys: ['r'], layerIds: ['fill'], make_layers: fields => [build('fill', fields)]},
        ],
        make_sampler: fields => () => fields.h,
    };
    const suite = {data_keys: ['h', 'r'], make_components: () => plan,
        make_layers: fields => ({layers: plan.layerIds.map(id => build(id, fields)), sampler: plan.make_sampler(fields)})};
    const progressive = buildProgressiveComponentLayers(suite, {}, 'test');
    progressive.layers.forEach(layer => layer.onAdd({triggerRepaint() {}}, {}));
    return {progressive, plan, disposed, started};
}

describe('component staging on existing MultiPlotLayers', () => {
    it('prepares early components and later frames while withholding incomplete frames from playback', async () => {
        const humidity = deferred(), height = deferred();
        const {progressive: p, plan, started} = setup(async (id, fields) => {
            if (id === 'height' && fields.h === 0) await height.promise;
        });
        expect(p.layers.map(layer => layer.id)).toEqual(['test/fill', 'test/height', 'test/labels']);
        const published = [];
        const run = runComponentFramePipeline({frames: [0, 1], components: plan.components,
            async fetchField(frame, name) {
                if (frame === 0 && name === 'r') await humidity.promise;
                return frame;
            },
            prepareComponent: (frame, component, fields) => p.stageComponent(String(frame), component, fields),
            async publishFrame(frame, fields) {await p.commitComponentFrame(String(frame), fields); published.push(frame);},
        });
        await vi.waitFor(() => expect(started.some(([id, fields]) => id === 'height' && fields.h === 1)).toBe(true));
        expect(p.controller.keys).toEqual([]);
        expect(p.controller.getSampler()).toBeNull();
        expect(p.layers.every(layer => layer.fields.size === 0)).toBe(true);
        expect(published).toEqual([]);
        height.resolve(); humidity.resolve(); await run;
        expect(published).toEqual([0, 1]);
        expect(p.layers.every(layer => layer.getKeys().join() === '0,1')).toBe(true);
        expect(p.layers.every(layer => layer.activeKey === '0')).toBe(true);
        await p.ready();
        expect(p.controller.getSampler()()).toBe(0);
        p.controller.setKey('1'); expect(p.controller.getSampler()()).toBe(1);
        expect(p.layers.every(layer => layer.staged.size === 0)).toBe(true);
    });

    it('rejects incomplete frames without publishing or losing their staged resources', async () => {
        const {progressive: p, plan} = setup();
        await p.stageComponent('0', plan.components[0], {h: 0});
        await expect(p.commitComponentFrame('0', {h: 0})).rejects.toThrow('incomplete');
        expect(p.controller.keys).toEqual([]);
        p.discardComponentFrames();
        expect(p.layers.every(layer => layer.staged.size === 0)).toBe(true);
    });

    it('discards successful siblings and awaits failing component cleanup', async () => {
        const {progressive: p, plan, disposed} = setup(async id => {if (id === 'labels') throw Error('label setup failed');});
        await p.stageComponent('0', plan.components[1], {r: 0});
        await expect(p.stageComponent('0', plan.components[0], {h: 0})).rejects.toThrow('label setup failed');
        expect(p.layers.every(layer => layer.staged.size === 0 && layer.fields.size === 0)).toBe(true);
        expect(disposed.map(([id]) => id).sort()).toEqual(['fill', 'height', 'labels']);
    });

    it('cleans up late resources when cleared during preparation', async () => {
        const gate = deferred();
        const {progressive: p, plan, disposed, started} = setup(async () => gate.promise);
        const staging = p.stageComponent('0', plan.components[0], {h: 0});
        const result = expect(staging).rejects.toThrow('cancelled');
        await vi.waitFor(() => expect(started).toHaveLength(2));
        p.controller.dispose(); gate.resolve(); await result;
        expect(p.layers.every(layer => layer.staged.size === 0 && layer.fields.size === 0)).toBe(true);
        expect(disposed).toHaveLength(2);
    });

    it('retains the GPU ring and restores an evicted component frame from local data', async () => {
        const {progressive: p, plan} = setup();
        p.controller.configureFrameRing({keys: ['0', '1', '2'], maxFrames: 2, gpuBytes: 1000,
            retainLocalFrames: true, uploadAhead: 0});
        for (let i = 0; i < 3; i++) {
            const fields = {h: i, r: i};
            await Promise.all(plan.components.map(component => p.stageComponent(String(i), component, fields)));
            await p.commitComponentFrame(String(i), fields);
        }
        expect(p.layers.every(layer => layer.getKeys().join() === '0,2')).toBe(true);
        expect(p.controller.getFrameCacheDiagnostics().frameCount).toBe(3);
        expect(await p.controller.prepareKey('1')).toBe(true);
        expect(p.layers.every(layer => layer.getKeys().join() === '0,1')).toBe(true);
        p.controller.setKey('1'); expect(p.controller.getSampler()()).toBe(1);
        p.controller.dispose();
        expect(p.controller.getFrameCacheDiagnostics().frameCount).toBe(0);
    });
});
