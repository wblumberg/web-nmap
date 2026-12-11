import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {readFileSync} from 'node:fs';
import {dateToFrameKey, frameKeyValidTime} from '../domain/frameKeys.js';
import {RetainedSource} from '../domain/sourceRetention.js';
import {createTimelinePlayback} from '../services/timelinePlayback.js';

const { FakePlotLayer, FakeMultiPlotLayer } = vi.hoisted(() => {
    class PlotLayer {
        constructor(id, field) {
            this.id = id;
            this.field = field;
        }
    }
    class MultiPlotLayer {
        constructor(id) {
            this.id = id;
            this.fields = new Map();
            this.activeKey = null;
        }
        async addField(layer, key) {
            this.fields.set(key, layer.field);
            if (this.activeKey === null) this.activeKey = key;
        }
        async removeField(key) {
            this.fields.get(key)?.dispose?.();
            this.fields.delete(key);
        }
        setActiveKey(key) { this.activeKey = key; }
        getKeys() { return [...this.fields.keys()]; }
    }
    return { FakePlotLayer: PlotLayer, FakeMultiPlotLayer: MultiPlotLayer };
});

vi.mock('autumnplot-gl', () => ({
    PlotLayer: FakePlotLayer,
    MultiPlotLayer: FakeMultiPlotLayer,
}));

vi.mock('autumnplot-gl-extensions', () => ({
    MultiPlotLayer: FakeMultiPlotLayer,
    ScatterometerTimeSeriesLayer: class {},
    TemporalScatterometerLayer: class {},
}));

import { buildProgressiveMultiLayers, buildStaticLayers, buildMultiLayers } from '../domain/layerBuilder.js';
import {clearDiagnosticEvents, getDiagnosticEvents} from '../services/mapDiagnostics.js';

describe('rolling frame lifecycle', () => {
    let disposed;
    let suite;

    beforeEach(() => {
        disposed = [];
        suite = {
            make_layers(data) {
                return {
                    layers: ['radar', 'pressure', 'lightning'].map(id =>
                        new FakePlotLayer(id, { data, dispose: () => disposed.push([id, data]) })
                    ),
                    colorbar: [],
                    sampler: null,
                };
            },
        };
    });

    it('retains exactly the configured keys in every layer after 100 updates', async () => {
        const targetFrames = 12;
        const progressive = buildProgressiveMultiLayers(suite, 'frame-0', 0, {});
        const expected = ['frame-0'];

        for (let index = 1; index <= 100; index++) {
            const key = `frame-${index}`;
            await progressive.addFrame(key, index);
            expected.push(key);
            if (expected.length > targetFrames) {
                await progressive.removeFrame(expected.shift());
            }
        }

        expect(progressive.controller.keys).toEqual(expected);
        for (const layer of progressive.layers) {
            expect(layer.getKeys()).toEqual(expected);
            expect(layer.getKeys()).toHaveLength(targetFrames);
        }
        expect(disposed).toHaveLength((101 - targetFrames) * 3);
    });

    it('awaits diagnostic preparation for static, batch, progressive, and re-added frames', async () => {
        suite.prepare_data = vi.fn(async value => {await Promise.resolve(); return value + 100;});
        const staticLayers = await buildStaticLayers(suite, 1, {});
        expect(staticLayers.layers[0].field.data).toBe(101);
        const multi = await buildMultiLayers(suite, {a: 1, b: 2}, {}, ['a', 'b']);
        expect(multi.layers[0].fields.get('b').data).toBe(102);
        const progressive = await buildProgressiveMultiLayers(suite, 'a', 1, {});
        await progressive.addFrame('b', 2);
        await progressive.removeFrame('a');
        await progressive.addFrame('a', 3);
        expect(progressive.layers[0].fields.get('a').data).toBe(103);
        expect(progressive.layers[0].fields.get('b').data).toBe(102);
        expect(suite.prepare_data).toHaveBeenCalledTimes(6);
    });

    it('clears the active controller key when a retained source has no data at the displayed time', () => {
        const progressive = buildProgressiveMultiLayers(suite, 'a', 1, {});
        progressive.controller.setKey('a');
        progressive.controller.hide();
        expect(progressive.controller.getKey()).toBeNull();
        expect(progressive.layers.every(layer => layer.activeKey === null)).toBe(true);
        expect(progressive.controller.keys).toEqual(['a']);
    });

    it('exports per-layer frame preparation timings', async () => {
        clearDiagnosticEvents();
        const progressive = buildProgressiveMultiLayers(suite, 'a', 1, {});
        await progressive.addFrame('b', 2);
        const event = getDiagnosticEvents().find(item => item.type === 'frame-added' && item.key === 'b');
        expect(event.makeLayersMs).toBeGreaterThanOrEqual(0);
        expect(event.layerSetupMs).toBeGreaterThanOrEqual(0);
        expect(event.layers.map(layer => layer.id)).toEqual(['radar', 'pressure', 'lightning']);
        expect(event.layers.every(layer => layer.ms >= 0)).toBe(true);
    });

    it('does not fetch look-ahead frames while the initial stream is filling them', async () => {
        const progressive = buildProgressiveMultiLayers(suite, 'a', 1, {});
        const loadFrame = vi.fn(async () => null);
        progressive.controller.configureFrameRing({keys:['a','b'], loadFrame, gpuBytes:1e8});
        progressive.controller.setPreloadEnabled(false);
        progressive.controller.setKey('a');
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(loadFrame).not.toHaveBeenCalled();
        progressive.controller.setPreloadEnabled(true);
        progressive.controller.setKey('a');
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(loadFrame).toHaveBeenCalledWith('b');
    });
});

// Exercise the actual live commit/purge path with real layer controllers.
const controllerSource = readFileSync(new URL('../controllers/appController.js', import.meta.url), 'utf8');
const applySource = controllerSource.slice(controllerSource.indexOf('async function _applyNewDominantFrame('),
    controllerSource.indexOf('// ═', controllerSource.indexOf('async function _applyNewDominantFrame(')));
afterEach(() => vi.useRealTimers());
it.each(['GOES-E_CONUS_C08', 'MRMS_CONUS_RotationTrack60min'].flatMap(source => [1, 2].map(skip => [source, skip])))
('keeps %s playback moving after live purge with sampling %i', async (source, skip) => {
    vi.useFakeTimers();
    const time = n => new Date(Date.UTC(2026, 11, 4, 17) + n * skip * 120000);
    const apiKey = n => dateToFrameKey(time(n)) + (source.startsWith('MRMS') ? '00_mrms2' : '');
    const keys = Array.from({length:10}, (_, i) => dateToFrameKey(time(i)));
    const suite = {make_layers: data => ({layers:[new FakePlotLayer('raster', {data})], colorbar:[]})};
    const main = buildProgressiveMultiLayers(suite, keys[0], 1, {});
    const frameApiKeys = new Map(keys.map((key, i) => [key, apiKey(i)]));
    const state = {srcId:source, ...main, dataKeys:['CMI'], frameApiKeys, frameValidTimes:new Map()};
    main.controller.configureFrameRing({keys, gpuBytes:1e8, maxFrames:4,
        loadFrame:async key => frameApiKeys.has(key) ? 1 : null});
    main.controller.setPreloadEnabled(false);
    for (const key of keys.slice(1)) await main.addFrame(key, 1);
    const states = [state];
    if (source.startsWith('MRMS')) {
        const warningSuite = {make_layers: data => ({
            layers:['TO','SV'].map(id => new FakePlotLayer(id, {data})), colorbar:[], sampler:() => data,
        })};
        const warnings = buildProgressiveMultiLayers(warningSuite, keys[0], {}, null);
        for (const key of keys.slice(1)) await warnings.addFrame(key, {});
        states.push({srcId:'NWS', ...warnings, dataKeys:['TO','SV'], isGeometry:true, productSuite:{}});
    }
    // Production routes live updates through RetainedSource, whose loaders
    // still close over each segment's original metadata maps.
    const groups = states.map(state => {
        const group = new RetainedSource({id:state.srcId}, source);
        group.append({states:[state], controllers:[state.controller], layers:state.layers, colorbars:[]});
        return group;
    });
    const liveStates = groups.map(group => group.liveState);
    const shown = [];
    const create = new Function('states', 'keys', 'shown', 'source', 'skip', 'createTimelinePlayback', 'controllers', 'frameKeyValidTime', `
        let _frameKeys=keys, _frameTimes=keys.map(frameKeyValidTime), _currentFrameIdx=8;
        const _autoUpdateActive=true, _currentLoadConfig={dominantId:source,numFrames:10,frameSkip:skip};
        const _sourceUpdateState=states, _autoUpdatePending=new Set();
        const analysisRevisionFrame=() => ({index:-1}), shouldAppendLiveFrame=async () => true;
        const CatalogClient={buildTimemap:async () => ({map:{}})}, DataClient={evictSourceFrameCache:() => ({totalBytes:0})};
        const fetchAnalysisFieldsAuto=async () => ({fields:1}), estimateValueBytes=() => 0;
        const recordDiagnostic=() => {}, _getFrameDiagnostics=() => ({}), _updateFrameDisplay=() => {};
        const shareAdjacentGeometryData=(a,b) => b, _recordGeometryFrameDiagnostic=() => {}, _geometryDataHasFeatures=() => true;
        DataClient.fetchGeometryFeatures=async () => ({});
        const _setFrame=i => {_currentFrameIdx=Math.max(0,i);shown.push(_frameKeys[_currentFrameIdx]);for(const ctrl of controllers) {ctrl.setPreloadEnabled?.(true);ctrl.setKey(_frameKeys[_currentFrameIdx]);}};
        const _layerControllers=controllers;
        const player=createTimelinePlayback({getKeys:() => _frameKeys,getIndex:() => _currentFrameIdx,
            dwellMs:() => 10,endPauseMs:() => 20,
            prepare:async i => (await Promise.all(states.map(s => s.controller.prepareKey(_frameKeys[i])))).every(Boolean),
            show:_setFrame});
        const _timelinePlayback=player;
        ${applySource}
        return {player,apply:_applyNewDominantFrame,first:() => {player.stop();_setFrame(0);}};
    `);
    const h = create(liveStates, keys, shown, source, skip, createTimelinePlayback, states.map(state => state.controller), frameKeyValidTime);
    h.player.toggle('loop-fwd');
    await vi.advanceTimersByTimeAsync(15);
    for(let n=10; n<13; n++) {
        const key = apiKey(n);
        await h.apply({source_id:source,key,valid_time:time(n).toISOString()});
        await vi.advanceTimersByTimeAsync(350);
        expect(shown).toContain(key);
        expect(h.player.active).toBe(true);
        for (const state of states) {
            expect(state.controller.keys).toEqual(expect.arrayContaining(keys));
            expect(state.layers.every(layer => layer.activeKey === state.controller.getKey())).toBe(true);
            expect(state.controller.getKey()).toBe(shown.at(-1));
        }
    }
    h.first();shown.length=0;h.player.toggle('loop-fwd');
    await vi.advanceTimersByTimeAsync(350);
    expect(shown).toContain(apiKey(12));
    expect(shown.filter(key => key===keys[0]).length).toBeGreaterThan(1);
    h.player.stop();
});
