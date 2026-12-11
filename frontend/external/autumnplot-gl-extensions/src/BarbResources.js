import {releaseSharedBarbs} from './SharedBarbs.js';

export function disposeBarbs(component, gl) {
    if (releaseSharedBarbs(component, gl)) return;
    const billboards = component.gl_elems?.barb_billboards;
    const resources = billboards?.gl_elems;
    if (!resources || !gl) return;
    for (const buffer of [resources.geom_vertices, resources.vertices, resources.texcoords]) {
        if (buffer?.buffer) gl.deleteBuffer(buffer.buffer);
    }
    const textures = new Set([
        resources.texture, resources.proj_rot_texture,
        resources.cmap_gpu?.gl_elems?.cmap_texture,
        resources.cmap_gpu?.gl_elems?.cmap_nonlin_texture,
        ...(billboards.wind_textures?.u?.values() ?? []),
        ...(billboards.wind_textures?.v?.values() ?? []),
    ]);
    for (const texture of textures) texture?.delete();
    for (const program of resources.shader_manager?.program_map?.values() ?? []) {
        for (const shader of gl.getAttachedShaders(program.prog) ?? []) gl.deleteShader(shader);
        gl.deleteProgram(program.prog);
    }
    component.gl_elems = null;
}

