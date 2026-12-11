import {describe, expect, it, vi} from 'vitest';
vi.mock('autumnplot-gl', () => ({PlotLayer: class {
    constructor(id, field) {Object.assign(this, {id, field});}
    onAdd(map, gl) {return this.field.onAdd(map, gl);}
    render(gl, matrix) {return this.field.render?.(gl, matrix);}
}}));
vi.mock('autumnplot-gl-extensions', async () => ({
    ...await vi.importActual('../../external/autumnplot-gl-extensions/src/MultiPlotLayer.js'),
    ScatterometerTimeSeriesLayer: class {}, TemporalScatterometerLayer: class {},
}));
import {PlotLayer} from 'autumnplot-gl';
import {buildProgressiveMultiLayers} from '../domain/layerBuilder.js';
import {clearDiagnosticEvents, getDiagnosticEvents} from '../services/mapDiagnostics.js';

function product() {
    const prepared = [], disposed = [];
    const suite = {make_layers: vi.fn(value => ({
        layers: ['contour', 'labels'].map(id => new PlotLayer(id, {
            data: value.data, onAdd: async () => {prepared.push([id, value.hour]);},
            dispose() {disposed.push([id, value.hour]);},
        })), sampler: () => value.hour,
    }))};
    return {suite, prepared, disposed};
}
const data = hour => ({hour, data: new Float32Array([hour])});
async function mount(suite, key = 'scan-0') {
    const p = buildProgressiveMultiLayers(suite, key, data(0), {});
    p.layers.forEach(layer => layer.onAdd({triggerRepaint() {}}, {}));
    await p.ready();
    return p;
}

describe('shared hourly analysis frames', () => {
    it('prepares seven hourly analyses once for 28 scan times and keeps each sampler correct', async () => {
        clearDiagnosticEvents();
        const {suite, prepared, disposed} = product();
        const p = await mount(suite);
        for (let scan = 1; scan < 28; scan++) {
            if (scan % 4 === 0) await p.addFrame(`scan-${scan}`, data(scan / 4));
            else await p.addFrameAlias(`scan-${scan}`, `scan-${scan - scan % 4}`);
        }
        expect(suite.make_layers).toHaveBeenCalledTimes(7);
        expect(prepared).toHaveLength(14);
        const firstBytes = getDiagnosticEvents().find(e => e.type === 'frame-added').bytes;
        expect(p.controller.keys).toHaveLength(28);
        for (let scan = 0; scan < 28; scan++) {
            p.controller.setKey(`scan-${scan}`);
            expect(p.controller.getSampler()()).toBe(Math.floor(scan / 4));
        }
        expect(getDiagnosticEvents().filter(e => e.type === 'frame-shared')).toHaveLength(21);
        await p.removeFrame('scan-0');
        expect(disposed).toHaveLength(0);
        expect(getDiagnosticEvents().filter(e => e.type === 'frame-purged').at(-1).reclaimedBytes).toBe(0);
        for (const scan of [1, 2, 3]) await p.removeFrame(`scan-${scan}`);
        expect(disposed).toEqual([['contour', 0], ['labels', 0]]);
        expect(getDiagnosticEvents().filter(e => e.type === 'frame-purged').at(-1).reclaimedBytes).toBe(firstBytes);
        p.layers.forEach(layer => layer.onRemove());
        expect(disposed).toHaveLength(14);
    });

    it('keeps a shared hour alive after its original scan rolls out and accepts aliases of remaining scans', async () => {
        const {suite, disposed} = product();
        const p = await mount(suite);
        await p.addFrameAlias('scan-1', 'scan-0');
        await p.removeFrame('scan-0');
        await p.addFrameAlias('scan-2', 'scan-1');
        await p.removeFrame('scan-1');
        p.controller.setKey('scan-2');
        expect(p.controller.getSampler()()).toBe(0);
        expect(disposed).toEqual([]);
        await p.addFrame('new-revision', data(1));
        p.controller.setKey('new-revision');
        expect(p.controller.getSampler()()).toBe(1);
        await p.removeFrame('scan-2');
        expect(disposed).toHaveLength(2);
        expect(suite.make_layers).toHaveBeenCalledTimes(2);
        p.layers.forEach(layer => layer.onRemove());
    });

    it('does not rebuild or duplicate resources when one alias is replaced', async () => {
        const {suite, disposed} = product();
        const p = await mount(suite);
        await p.addFrameAlias('scan-1', 'scan-0');
        await p.addFrame('scan-0', data(1));
        p.controller.setKey('scan-1');
        expect(p.controller.getSampler()()).toBe(0);
        expect(disposed).toEqual([]);
        await p.removeFrame('scan-1');
        expect(disposed).toHaveLength(2);
        p.controller.setKey('scan-0');
        expect(p.controller.getSampler()()).toBe(1);
        p.layers.forEach(layer => layer.onRemove());
        expect(disposed).toHaveLength(4);
    });
});
