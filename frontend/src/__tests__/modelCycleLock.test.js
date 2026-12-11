import {expect, it} from 'vitest';
import {modelCycleForSource, mixedModelCycles} from '../domain/modelCycleLock.js';

const older = new Date('2026-12-01T18:00:00Z'), newer = new Date('2026-12-02T00:00:00Z');
const catalog = [{source_id: 'DYNAMICAL_RRFS'}, {source_id: 'DYNAMICAL_HRRR'}];
it('locks per model across RRFS aliases without affecting another model', () => {
    const sources = [{id:'DYNAMICAL_RRFS84', cycleTime: older}, {id:'DYNAMICAL_HRRR', cycleTime: newer}];
    expect(modelCycleForSource(sources, 'DYNAMICAL_RRFS', catalog)).toBe(older);
    expect(modelCycleForSource(sources, 'DYNAMICAL_HRRR', catalog)).toBe(newer);
    expect(modelCycleForSource(sources, 'SPC_REFS', catalog)).toBeNull();
    expect(mixedModelCycles(sources, catalog)).toBe(false);
});
it('detects existing mixed cycles before allowing a lock', () => {
    expect(mixedModelCycles([{id:'DYNAMICAL_RRFS',cycleTime:older},
        {id:'DYNAMICAL_RRFS84',cycleTime:newer}], catalog)).toBe(true);
});
it('unlocks the sole GEFS source when editing it and still locks an added product', () => {
    const sources = [{uid: 7, id: 'DYNAMICAL_GEFS050', cycleTime: older}];
    expect(modelCycleForSource(sources, 'DYNAMICAL_GEFS050', catalog, '7')).toBeNull();
    expect(modelCycleForSource(sources, 'DYNAMICAL_GEFS050', catalog)).toBe(older);
});
it('uses another product of the same model as the lock while editing', () => {
    const sources = [{uid: 1, id: 'DYNAMICAL_RRFS84', cycleTime: older},
        {uid: 2, id: 'DYNAMICAL_RRFS', cycleTime: older},
        {uid: 3, id: 'DYNAMICAL_HRRR', cycleTime: newer}];
    expect(modelCycleForSource(sources, 'DYNAMICAL_RRFS', catalog, '1')).toBe(older);
    expect(modelCycleForSource(sources, 'DYNAMICAL_HRRR', catalog, '3')).toBeNull();
});
