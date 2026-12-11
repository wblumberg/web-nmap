import {updateReadyContour} from './ReadyContour.js';
import {disposeBarbs} from './BarbResources.js';
import {releaseSharedCollection} from './SharedGeometryResources.js';

/** Collections own their buffers/textures. Domain-grid buffers remain shared. */
export function disposeCollection(gl, collection) {
    if (!collection || !gl) return;
    releaseSharedCollection(gl, collection);
    const buffers = new Set(['vertices', 'extrusion', 'offset', 'min_zoom', 'line_data', 'anchors', 'offsets', 'texcoords', 'data']
        .map(name => collection[name]?.buffer).filter(Boolean));
    buffers.forEach(buffer => gl.deleteBuffer(buffer));
    new Set([collection.texture, collection.dash_texture,
        collection.cmap_gpu?.gl_elems?.cmap_texture, collection.cmap_gpu?.gl_elems?.cmap_nonlin_texture])
        .forEach(texture => texture?.delete());
    for (const program of collection.shader_manager?.program_map?.values() ?? []) {
        for (const shader of gl.getAttachedShaders(program.prog) ?? []) gl.deleteShader(shader);
        gl.deleteProgram(program.prog);
    }
}

export function installRendererLifecycle({Contour, ContourLabels, ContourFill, Raster, Barbs}) {
    const restores = [];
    function replace(Class, method, value) {
        if (!Class) return;
        const original = Class.prototype[method];
        Class.prototype[method] = value;
        restores.push(() => {
            if (Class.prototype[method] === value) {
                if (original) Class.prototype[method] = original;
                else delete Class.prototype[method];
            }
        });
    }
    replace(Contour, 'updateField', updateReadyContour);
    replace(ContourLabels, 'onAdd', async function(map, gl) {
        this.gl_elems = {map, gl};
        await this.updateField();
    });
    replace(Contour, 'dispose', function(gl) {
        for (const collection of this.contours ?? []) disposeCollection(gl, collection);
        this.contours = null; this.gl_elems = null;
    });
    replace(ContourLabels, 'dispose', function(gl) {
        disposeCollection(gl, this.text_collection);
        this.text_collection = null; this.gl_elems = null;
    });
    replace(Barbs, 'dispose', function(gl) {disposeBarbs(this, gl);});
    // Raster and ContourFill are siblings upstream; installing disposal on
    // ContourFill alone leaves every radar/satellite frame's textures allocated.
    function disposeFill(gl) {
        if (!this.gl_elems) return;
        new Set([...(this.fill_texture?.values() ?? []), this.mask_texture,
            ...(this.cmap_gpu ?? []).flatMap(cmap => [cmap.gl_elems?.cmap_texture, cmap.gl_elems?.cmap_nonlin_texture])])
            .forEach(texture => texture?.delete());
        disposeCollection(gl, {shader_manager: this.gl_elems.shader_manager});
        this.fill_texture = null; this.mask_texture = null;
        (this.cmap_gpu ?? []).forEach(cmap => {cmap.gl_elems = null;});
        this.gl_elems = null;
    }
    replace(ContourFill, 'dispose', disposeFill);
    replace(Raster, 'dispose', disposeFill);
    return () => restores.reverse().forEach(restore => restore());
}
