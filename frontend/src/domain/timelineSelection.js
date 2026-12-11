/** Select actual scans, newest first, with optional spacing and a dragged window. */
export function selectTimelineFrames(frames, {
    start = null, end = null, intervalMinutes = null, frameSkip = 1,
    numberOfFrames = Infinity, windowStart = null, nativeIntervalMs = 3600000, anchorTime = null,
} = {}) {
    const intervalMs = Math.max(0, Number(intervalMinutes) || 0) * 60000;
    const windowEnd = windowStart === null ? null
        : windowStart.getTime() + numberOfFrames * Math.max(nativeIntervalMs, intervalMs) * frameSkip;
    const eligible = [], seen = new Set();
    for (const frame of frames) {
        const ms = frame.valid.getTime();
        if ((start && ms < start.getTime()) || (end && ms > end.getTime())) continue;
        if (windowStart && (ms < windowStart.getTime() || ms > windowEnd)) continue;
        if (seen.has(ms)) continue;
        seen.add(ms);
        eligible.push(frame);
    }
    const anchorIndex = eligible.findIndex(frame => frame.valid.getTime() === anchorTime?.getTime());
    const anchor = anchorIndex < 0 ? eligible[0] : eligible[anchorIndex];
    if (!anchor) return [];
    // Walk outward from a retained scan in both directions. Starting at the
    // newest scan on every refresh changes the phase of a spaced loop.
    const center = anchorIndex < 0 ? 0 : anchorIndex;
    const walk = candidates => {
        let previous = anchor.valid.getTime();
        const result = [];
        for (const frame of candidates) {
            if (Math.abs(frame.valid.getTime() - previous) < intervalMs) continue;
            result.push(frame);
            previous = frame.valid.getTime();
        }
        return result.filter((_, index) => (index + 1) % frameSkip === 0);
    };
    const newer = walk(eligible.slice(0, center).reverse()).reverse();
    const older = walk(eligible.slice(center + 1));
    return [...newer, anchor, ...older].slice(0, numberOfFrames);
}
