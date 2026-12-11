const cycleKey = date => date.toISOString().replace(/[-:T]/g, '').slice(0, 10);

/** Cycle frames show complete tracks; forecast frames show only actual leads. */
export function cycloneFrameRequest(frameMode, frameTime, cycleTime, dominantMode) {
    if (frameMode === 'cycle') {
        const cycle = dominantMode === 'cycle' ? frameTime : cycleTime || frameTime;
        return {cycle: cycleKey(cycle)};
    }
    if (!(cycleTime instanceof Date)) return null;
    const fhr = (frameTime.getTime() - cycleTime.getTime()) / 3600000;
    if (!Number.isInteger(fhr)) return null;
    return {cycle: cycleKey(cycleTime), fhr};
}
