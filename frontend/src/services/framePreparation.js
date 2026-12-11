export function validatePreparationConcurrency(value) {
    if (!Number.isInteger(value) || value < 1 || value > 4) throw new Error('Preparation concurrency must be an integer from 1 to 4');
    return value;
}

/** Two frames by default; explicit browser overrides permit controlled trials. */
export function forecastPreparationOptions(sourceId, storage) {
    if (!['DYNAMICAL_RRFS', 'SPC_REFS'].includes(sourceId)) return {preparationConcurrency: 1};
    const setting = storage?.getItem(sourceId === 'SPC_REFS'
        ? 'webnmap.spcRefsPrepareAhead' : 'webnmap.rrfsPrepareAhead');
    const preparationConcurrency = setting === 'off' ? 1 : /^[1-4]$/.test(setting ?? '') ? Number(setting) : 2;
    return {
        preparationConcurrency,
        // Reserve one delivery slot beyond the preparation window. Otherwise
        // the old three-item limit silently restricts larger-window trials.
        maxBufferedItems: Math.max(3, preparationConcurrency + 1),
    };
}
