/**
 * Time-varying MapLibre layer with awaitable frame preparation and removal.
 * Frames are PlotLayer instances or other PlotComponent-compatible objects.
 */
import {measureFrameMemory} from './FrameMemory.js';
import {createRendererVertexState} from './RendererState.js';

export class MultiPlotLayer {
    constructor(id) {
        this.id = id;
        this.type = 'custom';
        this.fields = new Map();
        this.activeKey = null;
        this.map = null;
        this.gl = null;
        this.staged = new Set();
        this.removed = false;
        this.vertexState = null;
    }

    /** Prepare resources without exposing a frame to playback. */
    async stageField(field) {
        if (!this.map || !this.gl) throw new Error('Cannot stage a frame on an unmounted layer');
        const entry = {field, map: this.map, gl: this.gl, ready: false, cancelled: false, disposed: false};
        this.staged.add(entry);
        try {
            await field.onAdd(entry.map, entry.gl);
            entry.ready = true;
            if (entry.cancelled || this.map !== entry.map || this.gl !== entry.gl) throw new Error('Frame preparation cancelled: layer removed');
            return entry;
        } catch (error) {
            entry.ready = true;
            this.discardStaged(entry);
            throw error;
        }
    }

    discardStaged(entry) {
        entry.cancelled = true;
        this.staged.delete(entry);
        if (entry.ready && !entry.disposed) {
            entry.disposed = true;
            this.disposeField(entry.field, entry.gl);
        }
    }

    async commitStaged(key, entry) {
        if (!this.staged.has(entry) || entry.cancelled || this.map !== entry.map || this.gl !== entry.gl) {
            this.discardStaged(entry);
            throw new Error('Cannot publish a cancelled prepared frame');
        }
        if (this.fields.has(key)) await this.removeField(key);
        // removeField may yield while a load is being cleared.
        if (!this.map || entry.cancelled) {this.discardStaged(entry); throw new Error('Frame publication cancelled');}
        this.staged.delete(entry);
        entry.promise = Promise.resolve();
        this.fields.set(key, entry);
        if (this.activeKey === null) this.activeKey = key;
        this.map.triggerRepaint();
    }

    onAdd(map, gl) {
        this.vertexState?.dispose();
        this.vertexState = createRendererVertexState(gl);
        this.removed = false;
        this.map = map;
        this.gl = gl;
        for (const [key, entry] of this.fields) {
            void this.prepare(key, entry).catch(error => {
                console.error(`[MultiPlotLayer] Failed to prepare ${this.id}/${key}:`, error);
            });
        }
    }

    async prepare(key, entry) {
        if (entry.promise) return entry.promise;
        if (!this.map || !this.gl) return;
        const map = this.map;
        const gl = this.gl;
        entry.promise = (async () => {
            try {
                await entry.field.onAdd(map, gl);
                if (this.fields.get(key) !== entry || this.map !== map) {
                    this.disposeField(entry.field, gl);
                    return;
                }
                entry.ready = true;
                map.triggerRepaint();
            } catch (error) {
                this.disposeField(entry.field, gl);
                throw error;
            }
        })();
        return entry.promise;
    }

    async addField(field, key) {
        if (this.fields.has(key)) await this.removeField(key);
        const entry = { field, ready: false, promise: null };
        this.fields.set(key, entry);
        if (this.activeKey === null) this.activeKey = key;
        await this.prepare(key, entry);
    }

    async whenReady(key) {
        const entry = this.fields.get(key);
        if (!entry || !this.map || !this.gl) throw new Error('Frame is not mounted');
        await this.prepare(key, entry);
        if (!entry.ready || this.fields.get(key) !== entry) throw new Error('Frame preparation cancelled');
    }

    /** Share a prepared frame with another display time without rebuilding it. */
    async addAlias(key, sourceKey) {
        if (key === sourceKey) return;
        const entry = this.fields.get(sourceKey);
        await this.whenReady(sourceKey);
        if (this.fields.has(key)) await this.removeField(key);
        if (!this.map || this.fields.get(sourceKey) !== entry) throw new Error('Shared frame publication cancelled');
        this.fields.set(key, entry);
        this.map.triggerRepaint();
    }

    async removeField(key) {
        const entry = this.fields.get(key);
        if (!entry) return;
        const gl = this.gl;
        this.fields.delete(key);
        if (this.activeKey === key) this.activeKey = this.fields.keys().next().value ?? null;
        if ([...this.fields.values()].includes(entry)) {
            this.map?.triggerRepaint();
            return;
        }
        if (entry.promise) {
            await entry.promise;
            if (entry.ready) this.disposeField(entry.field, gl);
        }
        this.map?.triggerRepaint();
    }

    disposeField(field, gl) {
        const component = field.field ?? field;
        if (typeof component.dispose === 'function') component.dispose(gl);
        else if (typeof component.remove === 'function') component.remove();
    }

    setActiveKey(key) {
        this.activeKey = key;
        this.map?.triggerRepaint();
    }

    getKeys() {
        return [...this.fields.keys()];
    }

    /** Reachable CPU arrays and estimated GPU allocations, including staging.
     * Pass one context to several layers to count shared resources only once.
     */
    getFrameDiagnostics(context = {}) {
        const fields = [];
        let readyFrameCount = 0;
        for (const entry of this.fields.values()) {
            fields.push(entry.field);
            if (entry.ready) readyFrameCount++;
        }
        for (const entry of this.staged) fields.push(entry.field);
        return {
            layerId: this.id,
            activeKey: this.activeKey,
            frameCount: this.fields.size,
            readyFrameCount,
            stagedFrameCount: this.staged.size,
            ...measureFrameMemory(fields, context),
            // This layer does not currently release CPU upload arrays early.
            cpuReleasedBytes: 0,
        };
    }

    render(gl, matrix) {
        const entry = this.fields.get(this.activeKey);
        if (entry?.ready) this.vertexState?.render(() => entry.field.render(gl, matrix));
    }

    onRemove() {
        this.vertexState?.dispose();
        this.vertexState = null;
        const map = this.map;
        const gl = this.gl;
        this.map = null;
        this.gl = null;
        this.removed = true;
        for (const entry of [...this.staged]) this.discardStaged(entry);
        for (const entry of new Set(this.fields.values())) {
            if (entry.ready) this.disposeField(entry.field, gl);
        }
        this.fields.clear();
        map?.triggerRepaint();
    }
}
