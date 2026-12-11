import {selectTimelineFrames} from '../domain/timelineSelection.js';

/** Use actual available scans, including gaps, to advance the loaded skip phase. */
export async function shouldAppendLiveFrame({event, frames, frameSkip = 1,
    intervalMinutes = null, queryParams, listTimes}) {
    if (frameSkip <= 1 && !(intervalMinutes > 0)) return true;
    const anchorTime = frames.at(-1);
    if (!anchorTime) return true;
    const incoming = new Date(event.valid_time);
    if (!Number.isFinite(incoming.getTime()) || incoming <= anchorTime) return false;
    const inventory = await listTimes(event.source_id, {
        after: anchorTime.toISOString(), before: incoming.toISOString(), queryParams,
    });
    const candidates = inventory.map(frame => ({valid: new Date(frame.valid_time)}));
    // Publication can reach SSE before the inventory response includes it.
    candidates.push({valid: anchorTime}, {valid: incoming});
    candidates.sort((a, b) => b.valid - a.valid);
    return selectTimelineFrames(candidates, {anchorTime, frameSkip, intervalMinutes})
        .some(frame => frame.valid.getTime() === incoming.getTime());
}
