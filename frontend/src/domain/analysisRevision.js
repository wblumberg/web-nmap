/** Choose the displayed hour displaced by an incoming SPC analysis revision. */
export function analysisRevisionFrame(sourceId, times, keys, apiKeys, incomingKey, validTime) {
    if (sourceId !== 'SPC_SFCOA_HRRR') return {index: -1, skip: false};
    const index = times.findIndex(time => time.getTime() === validTime.getTime());
    const previous = index < 0 ? null : apiKeys?.get(keys[index]);
    const skip = previous === incomingKey
        || (previous?.includes('_final_') && incomingKey.includes('_firstguess_'));
    return {index, skip: Boolean(skip)};
}
