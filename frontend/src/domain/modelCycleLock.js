import {canonicalSourceId} from './forecastInventory.js';

/** Lock new products to the first configured cycle of the same model. */
export function modelCycleForSource(sources, sourceId, catalog = [], editingUid = null) {
    const id = canonicalSourceId(sourceId, catalog);
    const source = sources.find(item => (editingUid == null || String(item.uid) !== String(editingUid))
        && canonicalSourceId(item.id, catalog) === id
        && item.cycleTime instanceof Date && Number.isFinite(item.cycleTime.getTime()));
    return source?.cycleTime ?? null;
}

export function mixedModelCycles(sources, catalog = []) {
    const cycles = new Map();
    for (const source of sources) {
        if (!(source.cycleTime instanceof Date)) continue;
        const id = canonicalSourceId(source.id, catalog), cycle = source.cycleTime.getTime();
        if (cycles.has(id) && cycles.get(id) !== cycle) return true;
        cycles.set(id, cycle);
    }
    return false;
}
