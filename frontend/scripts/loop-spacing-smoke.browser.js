import {LayerManager} from '../src/views/panels/productManager.js';
import {setState} from '../src/app/store.js';
import {PRODUCT_SUITES} from '../src/domain/dataProducts/productIndex.js';

const report = {done: false, errors: [], refreshedSelections: []};
window.loopSpacingReport = report;
const assert = (condition, message) => {if (!condition) throw Error(message);};
const waitFor = async check => {
    for (let i = 0; i < 100; i++) {if (check()) return; await new Promise(resolve => setTimeout(resolve, 20));}
    throw Error('UI check timed out');
};
(async () => {
    let clock = Date.now(), newestScan = 0;
    Date.now = () => clock;
    const origin = clock - clock % 300000;
    const time = scan => new Date(origin + scan * 300000);
    const cycle = new Date('2026-12-03T00:00:00Z'), nextCycle = new Date('2026-12-03T06:00:00Z');
    window.fetch = async input => {
        const url = new URL(typeof input === 'string' ? input : input.url, location.origin);
        let data;
        if (url.pathname.endsWith('/times')) {
            data = {times: Array.from({length: newestScan + 31}, (_, i) => newestScan - i)
                .map(scan => ({key: `scan-${scan}`, valid_time: time(scan).toISOString()}))
                .filter(scan => !url.searchParams.has('after') || new Date(scan.valid_time) >= new Date(url.searchParams.get('after')))};
        } else if (url.pathname.endsWith('/fhrs')) {
            data = {fhrs: [0,3,6,9], keys: ['f000','f003','f006','f009']};
        } else if (url.pathname.endsWith('/cycles')) {
            data = {cycles: [nextCycle, cycle].map(value => ({cycle_time: value.toISOString(),
                cycle: value.toISOString().replace(/[-:TZ.]/g, '').slice(0, 10)}))};
        } else data = {};
        return new Response(JSON.stringify(data), {headers: {'content-type': 'application/json'}});
    };
    const radar = 'MRMS_TEST', model = 'DYNAMICAL_GEFS050';
    PRODUCT_SUITES.loop_test_radar = {label: 'Test imagery', group: 'raster', available_for: [radar], data_keys: ['value']};
    PRODUCT_SUITES.loop_test_model = {label: 'Test model', group: 'overlays', available_for: [model], data_keys: ['value']};
    setState({catalogStatus: 'ready', sources: [
        {source_id: radar, label: 'Test imagery', source_type: 'RADAR_MOSAIC', default_selected: 4, timeline_hours: 12},
        {source_id: model, label: 'GEFS test', source_type: 'MODEL_ENS', has_cycles: true, default_selected: 4},
    ]});
    LayerManager.init();
    const config = (sources, frameSkip) => ({sources, dominantSlotId: sources[0].slotId,
        timeline: {numberOfFrames: 4, frameSkip}});
    const original = await LayerManager.loadConfiguration(config([
        {slotId: 'radar', sourceId: radar, productId: 'loop_test_radar'},
    ], 3));
    const initial = original.frames.map(value => value.toISOString());
    let activeFrames = original.frames.slice().sort((a, b) => a - b);
    for (newestScan = 1; newestScan <= 3; newestScan++) {
        clock += 300000;
        let applied;
        LayerManager.open(value => {applied = value;}, {dominantId: radar, frameSkip: 3, frames: activeFrames});
        await waitFor(() => !document.querySelector('#lm-apply-btn').disabled
            && document.querySelectorAll('.lm-tl-dot').length === newestScan + 31);
        document.querySelector('#lm-apply-btn').click(); await waitFor(() => applied);
        const values = applied.frames.map(value => value.toISOString());
        if (newestScan < 3) assert(JSON.stringify(values) === JSON.stringify(initial), 'Intervening scans shifted the loaded loop');
        else {
            assert(values[0] === time(3).toISOString(), 'The next spaced scan was not selected');
            assert(JSON.stringify(values.slice(1)) === JSON.stringify(initial.slice(0, 3)), 'Advancing replaced reusable frames');
        }
        activeFrames = applied.frames.slice().sort((a, b) => a - b);
        report.refreshedSelections.push(values);
    }
    // Auto-update may have advanced the map while the manager inventory is
    // still cached. Reopen immediately and preserve that actual loaded phase.
    newestScan = 6;
    activeFrames = [6,3,0,-3].map(time).sort((a, b) => a - b);
    let synced;
    LayerManager.open(value => {synced = value;}, {dominantId: radar, frameSkip: 3, frames: activeFrames});
    await waitFor(() => !document.querySelector('#lm-apply-btn').disabled
        && document.querySelectorAll('.lm-tl-dot').length === newestScan + 31);
    document.querySelector('#lm-apply-btn').click(); await waitFor(() => synced);
    assert(JSON.stringify(synced.frames.map(value => value.toISOString()))
        === JSON.stringify(activeFrames.slice().reverse().map(value => value.toISOString())), 'A stale inventory displaced the live loop');
    report.liveTimelineSynced = true;
    const slot = id => ({slotId: id, sourceId: model, productId: 'loop_test_model',
        cyclePolicy: 'fixed', savedCycleTime: cycle.toISOString()});
    await LayerManager.loadConfiguration(config([slot('model-1')], 1));
    LayerManager.open(() => {});
    document.querySelector('.lm-source-item').click(); document.querySelector('#lm-btn-edit').click();
    await waitFor(() => document.querySelector('#ds-cycle-sel').options.length === 2);
    const select = document.querySelector('#ds-cycle-sel');
    assert(!select.disabled, 'A sole model source still locks itself');
    select.value = nextCycle.toISOString(); select.dispatchEvent(new Event('change'));
    document.querySelector('#ds-load-btn').click();
    assert(LayerManager.getConfiguration().sources[0].savedCycleTime === nextCycle.toISOString(), 'Editing did not change the model run');
    report.singleRunEditable = true;
    await LayerManager.loadConfiguration(config([slot('model-1'), slot('model-2')], 1));
    LayerManager.open(() => {});
    document.querySelector('.lm-source-item').click(); document.querySelector('#lm-btn-edit').click();
    await waitFor(() => document.querySelector('#ds-cycle-sel').options.length === 2);
    assert(document.querySelector('#ds-cycle-sel').disabled, 'Another product of the same model no longer locks the run');
    report.sharedRunLockPreserved = true;
})().catch(error => report.errors.push(String(error.stack ?? error))).finally(() => {report.done = true;});
