/** Preserve native imagery seconds while keeping existing whole-minute keys stable. */
export function dateToFrameKey(dt) {
    const p = value => String(value).padStart(2, '0');
    const minuteKey = `${dt.getUTCFullYear()}${p(dt.getUTCMonth() + 1)}${p(dt.getUTCDate())}_${p(dt.getUTCHours())}${p(dt.getUTCMinutes())}`;
    return dt.getUTCSeconds() ? minuteKey + p(dt.getUTCSeconds()) : minuteKey;
}

/** Decode catalog analysis keys (including revisions) and cycle/forecast keys. */
export function frameKeyValidTime(key) {
    const match = /^(\d{4})(\d{2})(\d{2})(?:_(\d{2})(\d{2})(\d{2})?(?:_|$)|(\d{2})_f(\d+(?:\.\d+)?)(?:_|$))/.exec(key || '');
    if (!match) return null;
    const [, year, month, day, hour, minute, second, cycleHour, fhr] = match;
    const ms = Date.UTC(+year, +month - 1, +day, +(hour ?? cycleHour), +(minute || 0), +(second || 0))
        + Number(fhr || 0) * 3600000;
    return Number.isFinite(ms) ? new Date(ms) : null;
}

/** Window-based observations use the frame center; snapshots use their matched key. */
export function sourceFrameValidTime(state, frameTime, frameKey = dateToFrameKey(frameTime)) {
    if (state.controller && !state.controller.keys.includes(frameKey)) return null;
    if (!state.frameApiKeys) return frameTime;
    const matchedTime = state.frameValidTimes?.get(frameKey);
    if (matchedTime) return matchedTime;
    return frameKeyValidTime(state.frameApiKeys.get(frameKey));
}
