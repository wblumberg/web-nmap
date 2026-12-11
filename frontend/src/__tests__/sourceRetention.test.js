import {describe, expect, it, vi} from 'vitest';
import {RetainedSource, reconcileSourceSlots, sourceLoadIdentity, missingFrameRuns} from '../domain/sourceRetention.js';
import {dateToFrameKey} from '../domain/frameKeys.js';

const goes = {uid:'goes', id:'GOES', productKey:'visible', entry:{endpoint_type:'gridded'}};
const mslp = {uid:'mslp', id:'SPC_SFCOA_HRRR', productKey:'mslp', entry:{endpoint_type:'gridded'}};
const frames = (...hours) => hours.map(hour => new Date(Date.UTC(2026, 11, 2, hour)));
function segment(times, withMaps = true) {
    const keys = times.map(dateToFrameKey);
    const controller = {keys, dispose: vi.fn(), prepareKey: vi.fn(async () => true)};
    const render = vi.fn();
    const state = {controller, addFrame: vi.fn(async key => {keys.push(key);}),
        addFrameAlias: vi.fn(async key => {keys.push(key);}),
        removeFrame: vi.fn(async key => {keys.splice(keys.indexOf(key), 1);}),
        ...(withMaps ? {frameApiKeys:new Map(keys.map(key => [key, 'api-'+key])),
            frameValidTimes:new Map(keys.map((key, i) => [key, times[i]]))} : {})};
    return {layers:[{render}], controllers:[controller], colorbars:[{}], states:[state], render};
}
function harness(dominantId = 'GOES') {
    const groups = new Map(), load = vi.fn(async (_, times) => segment(times));
    const release = vi.fn(async part => part.controllers.forEach(controller => controller.dispose()));
    return {groups, load, release, run: (sources, times) => reconcileSourceSlots({groups, sources,
        dominantId, frames:times, keyForTime:dateToFrameKey, load, release})};
}

describe('source retention across map edits', () => {
    it('retains three distinct products from the same RRFS cycle across successive applies and removal', async () => {
        const h = harness('DYNAMICAL_RRFS'), times = frames(1,2,3);
        const cycleTime = frames(0)[0];
        const products = ['composite_reflectivity', 'pressure_msl', 'wind_10m'].map((name, index) => ({
            uid: index + 1, id: 'DYNAMICAL_RRFS', productKey: `dynamical_suite_${name}`,
            cycleTime, entry: {endpoint_type: 'gridded', has_cycles: true},
        }));
        await h.run(products.slice(0,1), times);
        const first = h.groups.get('1').controllers[0];
        await h.run(products.slice(0,2), times);
        const second = h.groups.get('2').controllers[0];
        await h.run(products, times);
        expect(h.load.mock.calls.map(([source]) => source.productKey)).toEqual(products.map(source => source.productKey));
        expect([...h.groups.keys()]).toEqual(['1','2','3']);
        expect(new Set([...h.groups.values()].map(group => group.identity)).size).toBe(3);
        expect(h.groups.get('1').controllers[0]).toBe(first);
        expect(h.groups.get('2').controllers[0]).toBe(second);
        for (const group of h.groups.values()) expect(group.keys).toEqual(times.map(dateToFrameKey));
        expect(h.release).not.toHaveBeenCalled();
        await h.run([products[0], products[2]], times);
        expect(h.groups.get('1').controllers[0]).toBe(first);
        expect(h.groups.has('2')).toBe(false);
        expect(h.groups.has('3')).toBe(true);
        expect(second.dispose).toHaveBeenCalledOnce();
        expect(first.dispose).not.toHaveBeenCalled();
        expect(h.load).toHaveBeenCalledTimes(3);
    });

    it('adding/removing an overlay retains the original GOES controllers and frames', async () => {
        const h = harness(), times = frames(1,2,3);
        await h.run([goes], times);
        const original = h.groups.get('goes').controllers[0];
        await h.run([goes, mslp], times);
        expect(h.load).toHaveBeenCalledTimes(2);
        expect(h.load.mock.calls[1][0]).toBe(mslp);
        await h.run([goes], times);
        expect(h.groups.get('goes').controllers[0]).toBe(original);
        expect(original.dispose).not.toHaveBeenCalled();
        expect(h.release).toHaveBeenCalledTimes(1);
    });
    it('fills both ends, shrinks, then expands again without re-fetching held frames', async () => {
        const h = harness();
        await h.run([goes], frames(2,3));
        await h.run([goes], frames(0,1,2,3,4,5));
        expect(h.load.mock.calls.map(([, times]) => times.map(time => time.getUTCHours()))).toEqual([[2,3],[0,1],[4,5]]);
        const group = h.groups.get('goes');
        expect(group.liveState.controller.keys).toHaveLength(6);
        await h.run([goes], frames(2,3));
        await h.run([goes], frames(0,1,2,3,4,5));
        expect(h.load).toHaveBeenCalledTimes(3);
        expect(group.liveState.frameApiKeys.size).toBe(6);
    });
    it('visibility and reorder changes never reload and a hidden layer cannot draw', async () => {
        const h = harness();
        await h.run([goes, mslp], frames(1,2));
        await h.run([{...mslp, visible:false}, goes], frames(1,2));
        const group = h.groups.get('mslp'), part = group.segments[0];
        const toggle = vi.fn();
        part.colorbars[0].classList = {toggle};
        part.colorbars[0].style = {display: ''};
        group.setVisible(false);
        expect(group.colorbars).toEqual(part.colorbars);
        expect(toggle).toHaveBeenLastCalledWith('is-source-hidden', true);
        expect(part.colorbars[0].style.display).toBe('');
        part.layers[0].render();
        expect(part.render).not.toHaveBeenCalled();
        expect(group.liveState.sourceVisible).toBe(false);
        group.setVisible(true);
        expect(toggle).toHaveBeenLastCalledWith('is-source-hidden', false);
        part.layers[0].render();
        expect(part.render).toHaveBeenCalledTimes(1);
        expect(h.load).toHaveBeenCalledTimes(2);
        expect(part.controllers[0].dispose).not.toHaveBeenCalled();
    });
    it('a changed cycle or product invalidates only that slot', async () => {
        const h = harness();
        await h.run([goes, mslp], frames(1,2));
        const original = h.groups.get('goes');
        await h.run([goes, {...mslp, productKey:'temperature'}], frames(1,2));
        expect(h.groups.get('goes')).toBe(original);
        expect(h.release).toHaveBeenCalledTimes(1);
        expect(h.load).toHaveBeenCalledTimes(3);
        expect(sourceLoadIdentity({...mslp, cycleTime:frames(1)[0]},'GOES'))
            .not.toBe(sourceLoadIdentity({...mslp, cycleTime:frames(2)[0]},'GOES'));
    });
    it('routes live aliases and removals to their owning backfill and supports point sources without API-key maps', async () => {
        const group = new RetainedSource(goes, 'GOES');
        const older = segment(frames(1), false), newer = segment(frames(2), false);
        group.append(older); group.append(newer);
        expect(group.liveState.frameApiKeys).toBeUndefined();
        const alias = dateToFrameKey(frames(3)[0]);
        await group.liveState.addFrameAlias(alias, dateToFrameKey(frames(2)[0]));
        expect(newer.states[0].addFrameAlias).toHaveBeenCalledWith(alias, dateToFrameKey(frames(2)[0]));
        await group.liveState.removeFrame(alias);
        expect(group.keys).toHaveLength(2);
    });
    it('publishes live API keys and valid times into the owning loader maps, including backfills', async () => {
        const group = new RetainedSource(goes, 'GOES');
        const older = segment(frames(1)), newer = segment(frames(2));
        const originalApiKeys = older.states[0].frameApiKeys;
        const originalValidTimes = older.states[0].frameValidTimes;
        group.append(older); group.append(newer);
        const key = '20261202_030000_mrms2', validTime = frames(3)[0];
        await group.liveState.addFrame(key, {});
        group.liveState.frameApiKeys.set(key, key);
        group.liveState.frameValidTimes.set(key, validTime);
        expect(older.states[0].frameApiKeys).toBe(originalApiKeys);
        expect(older.states[0].frameValidTimes).toBe(originalValidTimes);
        expect(originalApiKeys.get(key)).toBe(key);
        expect(originalValidTimes.get(key)).toBe(validTime);

        const alias = '20261202_0400';
        await group.liveState.addFrameAlias(alias, dateToFrameKey(frames(2)[0]));
        group.liveState.frameApiKeys.set(alias, 'newer-api-key');
        group.liveState.frameValidTimes.set(alias, frames(4)[0]);
        expect(newer.states[0].frameApiKeys.get(alias)).toBe('newer-api-key');
        expect(newer.states[0].frameValidTimes.get(alias)).toEqual(frames(4)[0]);
        await group.liveState.removeFrame(key);
        expect(originalApiKeys.has(key)).toBe(false);
        expect(originalValidTimes.has(key)).toBe(false);
        expect(group.liveState.frameApiKeys.has(key)).toBe(false);
    });
    it('bounds warm frames outside a reduced window without evicting required times', async () => {
        const h = harness();
        await h.run([goes], frames(...Array.from({length:40}, (_, i) => i)));
        await h.run([goes], frames(20,21));
        expect(h.groups.get('goes').keys).toHaveLength(6);
        expect(h.groups.get('goes').keys).toEqual(expect.arrayContaining(frames(20,21).map(dateToFrameKey)));
    });
    it('only requests missing disjoint runs', () => {
        expect(missingFrameRuns(frames(0,1,2,3,4), frames(1,3).map(dateToFrameKey), dateToFrameKey)
            .map(run => run.map(time => time.getUTCHours()))).toEqual([[0],[2],[4]]);
    });
});
