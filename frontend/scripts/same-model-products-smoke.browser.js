// Run in the live app with a fresh browser profile. Uses the real selector,
// RRFS catalog/data, map renderer, and timeline. Results are exposed for WebDriver.
(async () => {
    const report = window.sameModelProductsReport = {done: false, checks: [], stages: [], phase: 'startup'};
    const assert = (value, message) => {if (!value) throw Error(message); report.checks.push(message);};
    const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
    async function waitFor(predicate, message, timeout = 120000) {
        const end = performance.now() + timeout;
        while (performance.now() < end) {
            if (predicate()) return;
            await delay(100);
        }
        throw Error(`Timed out: ${message}`);
    }
    const click = selector => {
        const element = document.querySelector(selector);
        if (!element) throw Error(`Missing ${selector}`);
        element.click();
    };
    const diagnostics = () => window.NmapFrameState.getDiagnostics();
    const keyForTime = value => new Date(value).toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 13);
    const products = ['dynamical_suite_composite_reflectivity', 'dynamical_suite_pressure_msl', 'dynamical_suite_wind_10m'];
    const originalError = console.error;
    report.errors = [];
    console.error = (...args) => {report.errors.push(args.map(String).join(' ')); originalError(...args);};
    try {
        await waitFor(() => window.LayerManager && window.NMAP_SOURCES?.length && document.querySelector('#lm-btn-new'), 'app startup');
        const source = window.NMAP_SOURCES.find(item => item.source_id === 'DYNAMICAL_RRFS');
        assert(source, 'RRFS is available in the live catalog');
        source.default_selected = 3;
        let originalLayerIds = [], selectedTime = null, selectedCycle = null;
        for (let index = 0; index < products.length; index++) {
            const product = products[index];
            report.phase = `selecting ${product}`;
            click('#btn-load');
            click('#lm-btn-new');
            const groupKey = source.source_group || source.source_id;
            const row = [...document.querySelectorAll('.ds-group-item')].find(item => item.dataset.group === groupKey);
            assert(row, `RRFS source row exists for product ${index + 1}`);
            row.click();
            const subrow = [...document.querySelectorAll('.ds-source-sub-item')].find(item => item.dataset.srcId === source.source_id);
            subrow?.click();
            click('#ds-expand-all');
            assert(document.querySelector(`[data-key="${product}"]`), `${product} is selectable`);
            click(`[data-key="${product}"]`);
            await waitFor(() => !document.querySelector('#ds-load-btn').disabled, 'product cycle availability');
            const cycle = document.querySelector('#ds-cycle-sel').value;
            if (selectedCycle) assert(cycle === selectedCycle, `Product ${index + 1} uses the first product's run`);
            selectedCycle = cycle;
            click('#ds-load-btn');
            await waitFor(() => !document.querySelector('#lm-apply-btn').disabled
                && document.querySelectorAll('.lm-tl-dot').length >= 3, 'manager timeline');
            const count = document.querySelector('#lm-frames-num');
            count.value = 3;
            count.dispatchEvent(new Event('input'));
            count.dispatchEvent(new Event('change'));
            await waitFor(() => !document.querySelector('#lm-apply-btn').disabled, 'three-frame timeline');
            const configuration = window.LayerManager.getConfiguration();
            assert(configuration.sources.length === index + 1, `${index + 1} distinct product slots are registered`);
            assert(new Set(configuration.sources.map(item => item.slotId)).size === index + 1, 'Product slots have distinct IDs');
            assert(configuration.sources.every(item => item.sourceId === source.source_id && item.savedCycleTime === selectedCycle), 'All slots share the same RRFS model run');
            report.phase = `loading ${product}`;
            click('#lm-apply-btn');
            await waitFor(() => {
                const result = diagnostics();
                return !document.querySelector('#frame-time-box').classList.contains('is-loading')
                    && configuration.sources.every(slot => result.layers.some(layer => layer.layerId.startsWith(`${slot.slotId}/`)))
                    && result.layers.every(layer => layer.readyFrameCount >= 3);
            }, `all ${index + 1} products mounted with three ready frames`);
            const result = diagnostics();
            assert(originalLayerIds.every(id => result.layers.some(layer => layer.layerId === id)), 'Existing map layers survive adding another product');
            assert(new Set(result.layers.map(layer => layer.layerId)).size === result.layers.length, 'Every mounted map layer has a distinct ID');
            assert(window.NmapFrameState.getTimes().length === 3, 'Timeline has three shared frames');
            if (selectedTime) assert(window.NmapFrameState.getCurrentTime().toISOString() === selectedTime, 'Adding a product preserves the selected valid time');
            originalLayerIds = result.layers.map(layer => layer.layerId);
            report.stages.push({product, configuration, diagnostics: result});
            // Select an interior frame before the next apply to exercise time retention.
            window.NmapFrameState.setCurrentIndex(1);
            selectedTime = window.NmapFrameState.getCurrentTime().toISOString();
        }
        report.phase = 'stepping timeline';
        const times = window.NmapFrameState.getTimes();
        for (const index of [0, 1, 2, 0, 2, 1]) {
            window.NmapFrameState.setCurrentIndex(index);
            const key = keyForTime(times[index]);
            await waitFor(() => diagnostics().layers.every(layer => layer.activeKey === key), 'all product layers on the selected frame');
            const result = diagnostics();
            assert(result.layers.every(layer => layer.readyFrameCount >= 3)
                && window.LayerManager.getConfiguration().sources.every(slot => result.layers.some(layer =>
                    layer.layerId.startsWith(`${slot.slotId}/`) && layer.gpuResources > 0)), 'All products retain ready GPU resources while stepping');
        }
        const slots = window.LayerManager.getConfiguration().sources;
        for (const slot of slots) {
            click(`.map-title-line[data-source-slot="${slot.slotId}"]`);
            assert(document.querySelector(`.map-title-line[data-source-slot="${slot.slotId}"]`).getAttribute('aria-pressed') === 'false', `${slot.productId} can hide independently`);
            click(`.map-title-line[data-source-slot="${slot.slotId}"]`);
            await waitFor(() => diagnostics().layers.every(layer => layer.activeKey === keyForTime(window.NmapFrameState.getCurrentTime())), 'all products restored after visibility toggle');
        }
        assert(!report.errors.some(message => /Source configuration failed|Failed to update source|ReferenceError/.test(message)), 'No apply or rendering configuration errors');
        report.final = diagnostics();
        report.phase = 'complete';
    } catch (error) {
        report.error = error.stack;
    } finally {
        console.error = originalError;
        report.done = true;
    }
})();
