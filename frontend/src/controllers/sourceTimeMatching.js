import * as CatalogClient from '../services/api/catalogClient.js';
import {dateToFrameKey, frameKeyValidTime} from '../domain/frameKeys.js';

const dateToKey = dateToFrameKey;

export async function matchFramesViaApi(dominantId, src, frameTimes, queryParams, frameValidTimes = new Map(), dateKey = dateToKey) {
    if (!dominantId || !frameTimes.length) {
        return matchAnalysisFrames(src, frameTimes, queryParams, frameValidTimes, dateKey);
    }

    const frameKeys = frameTimes.map(dateKey);
    try {
        const tmResult = await CatalogClient.buildTimemap(dominantId, [src.id], frameKeys, 1.0);
        const timemap = tmResult.map ?? {};
        const result = new Map();
        for (const frameTime of frameTimes) {
            const frameKey = dateKey(frameTime);
            const matchedKey = timemap[frameKey]?.[src.id] ?? null;
            if (!matchedKey) continue;
            result.set(frameTime.getTime(), matchedKey);
            const matchedTime = tmResult.matched_times?.[frameKey]?.[src.id];
            const sourceTime = matchedTime ? new Date(matchedTime) : frameKeyValidTime(matchedKey);
            if (sourceTime) frameValidTimes.set(frameKey, sourceTime);
        }
        console.info(`[NMAP] sourceTimeMatching matchFramesViaApi("${src.id}"): ${result.size}/${frameTimes.length} frames matched via build_map`);
        return result;
    } catch (error) {
        console.warn(`[NMAP] build_map failed for "${src.id}", falling back to client matching:`, error.message);
        return matchAnalysisFrames(src, frameTimes, queryParams, frameValidTimes, dateKey);
    }
}

export async function matchAnalysisFrames(src, frameTimes, queryParams, frameValidTimes = new Map(), dateKey = dateToKey) {
    const result = new Map();
    if (!frameTimes.length) return result;

    const toleranceMs = 60 * 60 * 1000;
    const timeObjects = await CatalogClient.listTimesInRange(src.id, {
        after: new Date(Math.min(...frameTimes.map(time => time.getTime())) - toleranceMs).toISOString(),
        before: new Date(Math.max(...frameTimes.map(time => time.getTime())) + toleranceMs).toISOString(),
        queryParams,
    });

    if (!timeObjects.length) return result;

    const timeByMs = new Map();
    const candidateDates = [];
    for (const item of timeObjects) {
        const date = new Date(item.valid_time);
        if (!Number.isFinite(date.getTime())) continue;
        timeByMs.set(date.getTime(), item);
        candidateDates.push(date);
    }

    for (const frameTime of frameTimes) {
        const match = window.TimeMatcher.findNearest(frameTime, candidateDates, {
            mode: 'nearest',
            toleranceMs,
        });
        if (!match.matched || !match.matchedTime) continue;
        const timeObject = timeByMs.get(match.matchedTime.getTime());
        if (!timeObject) continue;
        result.set(frameTime.getTime(), timeObject.key);
        frameValidTimes.set(dateKey(frameTime), new Date(timeObject.valid_time));
    }
    return result;
}

export async function matchForecastFrames(src, frameTimes, queryParams, frameValidTimes = new Map(), dateKey = dateToKey, dateToCycle = null) {
    const result = new Map();
    const cycleStr = dateToCycle(src.cycleTime);

    try {
        const fhrData = await CatalogClient.listFhrs(src.id, cycleStr, {queryParams});
        const validTimeToKey = new Map();
        for (let index = 0; index < fhrData.fhrs.length; index++) {
            const validMs = src.cycleTime.getTime() + fhrData.fhrs[index] * 3600000;
            validTimeToKey.set(validMs, fhrData.keys[index]);
        }

        if (src.entry?.forecast_inventory) {
            for (const frameTime of frameTimes) {
                const key = validTimeToKey.get(frameTime.getTime());
                if (key) {
                    result.set(frameTime.getTime(), key);
                    frameValidTimes.set(dateKey(frameTime), new Date(frameTime));
                }
            }
            return result;
        }

        const candidateDates = [...validTimeToKey.keys()].map(milliseconds => new Date(milliseconds));
        const toleranceMs = 1.5 * 60 * 60 * 1000;
        for (const frameTime of frameTimes) {
            const match = window.TimeMatcher.findNearest(frameTime, candidateDates, {
                mode: 'nearest',
                toleranceMs,
            });
            if (!match.matched || !match.matchedTime) continue;
            const key = validTimeToKey.get(match.matchedTime.getTime());
            if (!key) continue;
            result.set(frameTime.getTime(), key);
            frameValidTimes.set(dateKey(frameTime), match.matchedTime);
        }
    } catch (error) {
        console.warn(`[NMAP] Failed to fetch fhrs for "${src.id}" cycle ${cycleStr}:`, error.message);
    }
    return result;
}
