import {Barbs} from 'autumnplot-gl';
import {measureFrameMemory} from './FrameMemory.js';

const markedCanvases = new WeakMap(), leases = new WeakMap();
let enabled = false;
const canvases = new Map();

/** Native barbs and native values; only immutable setup resources are shared. */
export function createSharedBarbs(fields, options) {
    const component = new Barbs(fields, options);
    if (!enabled || !component.barb_texture) return component;
    const key = JSON.stringify([component.opts.line_width, component.opts.barb_size_multiplier]);
    if (!canvases.has(key)) {
        canvases.set(key, component.barb_texture);
        markedCanvases.set(component.barb_texture, key);
    }
    component.barb_texture = canvases.get(key);
    return component;
}

function deletePrograms(gl, manager) {
    for (const program of manager?.program_map?.values() ?? []) {
        for (const shader of gl.getAttachedShaders(program.prog) ?? []) gl.deleteShader(shader);
        gl.deleteProgram(program.prog);
    }
}

function deleteStatic(gl, resources) {
    for (const buffer of [resources.geom_vertices, resources.vertices, resources.texcoords]) {
        if (buffer?.buffer) gl.deleteBuffer(buffer.buffer);
    }
    for (const texture of new Set([resources.texture, resources.proj_rot_texture,
        resources.cmap_gpu?.gl_elems?.cmap_texture, resources.cmap_gpu?.gl_elems?.cmap_nonlin_texture])) texture?.delete();
    deletePrograms(gl, resources.shader_manager);
}

/** Release one lease; static resources survive until the final frame releases. */
export function releaseSharedBarbs(component, gl) {
    const billboards = component.gl_elems?.barb_billboards;
    const lease = billboards && leases.get(billboards);
    if (!lease) return false;
    leases.delete(billboards);
    const textures = new Set([...(billboards.wind_textures?.u?.values() ?? []), ...(billboards.wind_textures?.v?.values() ?? [])]);
    textures.forEach(texture => texture.delete());
    billboards.wind_textures = null;
    billboards.gl_elems = null;
    component.gl_elems = null;
    if (--lease.entry.references === 0) {
        deleteStatic(gl, lease.entry.resources);
        lease.entries.delete(lease.key);
    }
    lease.onTiming({action: 'release', references: lease.entry.references});
    return true;
}

export function installSharedBarbResources(BillboardCollection, {onTiming = () => {}} = {}) {
    const original = BillboardCollection.prototype.setup;
    const contexts = new WeakMap(), identities = new WeakMap();
    let sequence = 0;
    const identity = object => {
        if (!object) return null;
        if (!identities.has(object)) identities.set(object, ++sequence);
        return identities.get(object);
    };
    enabled = true;
    async function setup(gl) {
        const style = markedCanvases.get(this.billboard_image.image);
        if (style === undefined) return original.call(this, gl);
        let entries = contexts.get(gl);
        if (!entries) {entries = new Map(); contexts.set(gl, entries);}
        const key = JSON.stringify([identity(this.field.grid), style, this.thin_fac, this.max_zoom,
            this.field.relative_to, this.field.getSamplerIds(), this.field.getExpressions(), identity(this.cmap)]);
        const started = performance.now();
        let entry = entries.get(key);
        const reused = Boolean(entry);
        if (!entry) {
            entry = {references: 0, resources: null};
            entries.set(key, entry);
            entry.promise = (async () => {await original.call(this, gl); return this.gl_elems;})();
        }
        entry.references++;
        try {
            this.gl_elems = entry.resources = await entry.promise;
            leases.set(this, {entry, entries, key, onTiming});
            onTiming({action: 'acquire', reused, references: entry.references, setupMs: performance.now() - started,
                sharedGpuBytes: measureFrameMemory([entry.resources]).gpuBytes});
        } catch (error) {
            if (--entry.references === 0) entries.delete(key);
            throw error;
        }
    }
    BillboardCollection.prototype.setup = setup;
    return () => {
        enabled = false; canvases.clear();
        if (BillboardCollection.prototype.setup === setup) BillboardCollection.prototype.setup = original;
    };
}
