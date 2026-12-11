// Collections own their changing vertices; identical shader programs and font
// atlases share a reference-counted lease within one WebGL context.
const contexts = new WeakMap(), leases = new WeakMap(), imageIds = new WeakMap();
let nextImageId = 0;

function deletePrograms(gl, manager) {
    for (const program of manager.program_map.values()) {
        for (const shader of gl.getAttachedShaders(program.prog) ?? []) gl.deleteShader(shader);
        gl.deleteProgram(program.prog);
    }
    manager.program_map.clear();
}

export function shareCollectionResources(gl, collection) {
    if (leases.has(collection)) return;
    let context = contexts.get(gl);
    if (!context) {context = {programs:new Map(),textures:new Map()};contexts.set(gl,context);}
    const manager = collection.shader_manager;
    const programKey = JSON.stringify([manager.vertex_shader_src,manager.fragment_shader_src,manager.shader_defines]);
    let program = context.programs.get(programKey);
    if (!program) {program = {manager,references:0};context.programs.set(programKey,program);}
    else if (manager !== program.manager && manager.program_map.size) deletePrograms(gl,manager);
    program.references++;
    collection.shader_manager = program.manager;
    const textures = [];
    for (const property of ['texture','dash_texture']) {
        const texture = collection[property], spec = texture?.spec, image = spec?.image;
        if (!image || typeof image !== 'object') continue;
        if (!imageIds.has(image)) imageIds.set(image,++nextImageId);
        const key = JSON.stringify([imageIds.get(image),spec.format,spec.type,spec.width,spec.height,
            spec.row_alignment,spec.mag_filter,spec.min_filter]);
        let entry = context.textures.get(key);
        if (!entry) {entry = {texture,references:0};context.textures.set(key,entry);}
        else if (entry.texture !== texture) texture.delete();
        entry.references++;
        collection[property] = entry.texture;
        textures.push({key,entry,property});
    }
    leases.set(collection,{context,programKey,program,textures});
}

/** Detach leased handles before normal collection disposal frees owned data. */
export function releaseSharedCollection(gl, collection) {
    const lease = leases.get(collection);
    if (!lease) return;
    leases.delete(collection);
    const {context,programKey,program,textures} = lease;
    if (--program.references === 0) {
        deletePrograms(gl,program.manager);
        context.programs.delete(programKey);
    }
    collection.shader_manager = null;
    for (const {key,entry,property} of textures) {
        if (--entry.references === 0) {entry.texture.delete();context.textures.delete(key);}
        collection[property] = null;
    }
}
