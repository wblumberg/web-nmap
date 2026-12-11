import {frameKeyValidTime} from './frameKeys.js';

export function setSourceLayerVisibility(layer, visible) {
    if (!layer.sourceVisibilityGuard) {
        const render = layer.render;
        layer.render = function (...args) {if (this.sourceVisible !== false) return render.apply(this, args);};
        layer.sourceVisibilityGuard = true;
    }
    layer.sourceVisible = visible;
}

const stable = value => {
    if (value instanceof Date) return value.toISOString();
    if (Array.isArray(value)) return value.map(stable);
    if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
    return value;
};
export const sourceSlot = source => String(source.uid ?? source.id);
export const sourceLoadIdentity = (source, dominantId) => JSON.stringify(stable({
    id: source.id, product: source.productKey, cycle: source.cycleTime,
    frameMode: source.frameMode, query: source.queryParams, entry: source.entry,
    dominant: source.id === dominantId,
}));

/** Split only the missing portion of the selected window, so point ranges at
 * opposite ends cannot accidentally download the retained middle again. */
export function missingFrameRuns(frames, heldKeys, keyForTime) {
    const held = new Set(heldKeys), runs = [];
    let current = null;
    for (const frame of frames) {
        if (held.has(keyForTime(frame))) {current = null; continue;}
        if (!current) {current = []; runs.push(current);}
        current.push(frame);
    }
    return runs;
}

/** Keep live metadata writes visible to the segment's GPU reload closure.
 * Segment loaders capture their original Maps; replacing those Maps or only
 * updating the aggregate leaves newly appended frames impossible to restore.
 */
class RetainedFrameMap extends Map {
    constructor(group, property) {
        super();
        this.group = group;
        this.property = property;
    }
    set(key, value) {
        const owner = this.group.owner(key) ?? this.group.primary();
        owner?.[this.property]?.set(key, value);
        return super.set(key, value);
    }
    delete(key) {
        for (const segment of this.group.segments) {
            for (const state of segment.states) state[this.property]?.delete(key);
        }
        return super.delete(key);
    }
}

/** A source may acquire disjoint backfills without rebuilding its older GPU
 * frames. Expose one live-update state while retaining the original controllers. */
export class RetainedSource {
    constructor(source, dominantId) {
        this.slot = sourceSlot(source);
        this.identity = sourceLoadIdentity(source, dominantId);
        this.visible = source.visible !== false;
        this.segments = [];
        this.liveState = null;
    }
    get controllers() {return this.segments.flatMap(segment => segment.controllers);}
    get layers() {return this.segments.flatMap(segment => segment.layers);}
    get keys() {return [...new Set(this.controllers.flatMap(controller => controller.keys))];}
    get colorbars() {return this.segments.find(segment => segment.colorbars.length)?.colorbars ?? [];}
    owner(key) {return this.segments.flatMap(segment => segment.states).find(state => state.controller.keys.includes(key));}
    primary() {return this.segments.flatMap(segment => segment.states).find(state => state.controller.keys.length);}
    append(segment) {
        const previousLatest = this.keys.sort().at(-1);
        this.segments.push(segment);
        const first = this.primary();
        if (first && !this.liveState) {
            const group = this;
            this.liveState = {...first, frameApiKeys: first.frameApiKeys ? new RetainedFrameMap(this, 'frameApiKeys') : undefined,
                sourceSlotId: this.slot,
                frameValidTimes: first.frameValidTimes ? new RetainedFrameMap(this, 'frameValidTimes') : undefined,
                controller: {get keys() {return group.keys;}, prepareKey: key => group.owner(key)?.controller.prepareKey?.(key) ?? true},
                addFrame: (key, data) => this.primary().addFrame(key, data),
                removeFrame: key => this.removeFrame(key),
                addFrameAlias: (key, alias) => this.owner(alias)?.addFrameAlias?.(key, alias),
            };
            if (!first.addFrameAlias) delete this.liveState.addFrameAlias;
        }
        if (this.liveState) {
            for (const state of segment.states) {
                for (const [key, value] of state.frameApiKeys ?? []) this.liveState.frameApiKeys?.set(key, value);
                for (const [key, value] of state.frameValidTimes ?? []) this.liveState.frameValidTimes?.set(key, value);
                if (!previousLatest || state.controller.keys.some(key => key > previousLatest)) {
                    for (const name of ['lastGeometryData', 'lastNonEmptyData']) {
                        if (state[name]) this.liveState[name] = state[name];
                    }
                }
            }
        }
        this.setVisible(this.visible);
    }
    setVisible(visible) {
        this.visible = visible;
        for (const colorbar of this.colorbars) {
            colorbar.classList?.toggle('is-source-hidden', !visible);
        }
        for (const controller of this.controllers) controller.sourceVisible = visible;
        for (const layer of this.layers) {
            // A draw guard also covers asynchronous GPU-cache restoration:
            // an old setKey promise must never reveal a hidden source.
            setSourceLayerVisibility(layer, visible);
        }
        if (this.liveState) this.liveState.sourceVisible = visible;
    }
    async removeFrame(key) {
        for (const segment of this.segments) {
            for (const state of segment.states) {
                if (state.controller.keys.includes(key)) await state.removeFrame?.(key);
                state.frameApiKeys?.delete(key);
                state.frameValidTimes?.delete(key);
            }
        }
        this.liveState?.frameApiKeys?.delete(key);
        this.liveState?.frameValidTimes?.delete(key);
    }
}

/** Reconcile slots, not entire maps. Data identities deliberately exclude
 * source visibility and presentation order. The loader sees missing runs only. */
export async function reconcileSourceSlots({groups, sources, dominantId, frames, keyForTime, load, release, changed = () => {}}) {
    const wanted = new Map(sources.map(source => [sourceSlot(source), source]));
    for (const [slot, group] of groups) {
        if (!wanted.has(slot) || group.identity !== sourceLoadIdentity(wanted.get(slot), dominantId)) {
            for (const segment of group.segments) await release(segment);
            groups.delete(slot);
        }
    }
    changed();
    for (const source of sources) {
        const slot = sourceSlot(source);
        let group = groups.get(slot);
        if (!group) {group = new RetainedSource(source, dominantId); groups.set(slot, group);}
        group.setVisible(source.visible !== false);
        for (const run of missingFrameRuns(frames, group.keys, keyForTime)) {
            const segment = await load(source, run);
            if (segment) group.append(segment);
            changed();
        }
        // Keep a bounded warm margin when a loop shrinks. Required frames
        // remain resident; nearest frames outside either end are evicted last.
        const required = new Set(frames.map(keyForTime));
        const first = frames[0]?.getTime() ?? 0, last = frames.at(-1)?.getTime() ?? 0;
        const extras = group.keys.filter(key => !required.has(key)).sort((a, b) => {
            const distance = key => {const time = frameKeyValidTime(key)?.getTime() ?? 0; return Math.max(first - time, time - last, 0);};
            return distance(a) - distance(b);
        });
        for (const key of extras.slice(4)) await group.removeFrame(key);
        for (const segment of [...group.segments]) {
            if (!segment.controllers.some(controller => controller.keys.length)) {
                await release(segment);
                group.segments.splice(group.segments.indexOf(segment), 1);
            }
        }
    }
    changed();
}
