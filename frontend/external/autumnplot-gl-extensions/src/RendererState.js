/**
 * Autumnplot enables vertex attributes as it draws, without disabling unused
 * attributes from the previous plot. A removed plot can therefore leave an
 * enabled attribute pointing at a deleted buffer on the default VAO. MapLibre
 * uses its own VAOs, so the basemap survives while later custom plots fail.
 * Give each custom layer a private VAO and start every render with no enabled
 * attributes/divisors. Restore the caller's VAO even when a plot throws.
 */
export function createRendererVertexState(gl) {
    const extension = typeof gl.createVertexArray === 'function' ? null : gl.getExtension?.('OES_vertex_array_object');
    const create = gl.createVertexArray?.bind(gl) ?? extension?.createVertexArrayOES.bind(extension);
    if (!create) return {render: draw => draw(), dispose() {}};
    const bind = gl.bindVertexArray?.bind(gl) ?? extension.bindVertexArrayOES.bind(extension);
    const remove = gl.deleteVertexArray?.bind(gl) ?? extension.deleteVertexArrayOES.bind(extension);
    const binding = gl.VERTEX_ARRAY_BINDING ?? extension.VERTEX_ARRAY_BINDING_OES;
    const instancing = typeof gl.vertexAttribDivisor === 'function' ? null : gl.getExtension?.('ANGLE_instanced_arrays');
    const divisor = gl.vertexAttribDivisor?.bind(gl) ?? instancing?.vertexAttribDivisorANGLE.bind(instancing);
    const count = gl.getParameter(gl.MAX_VERTEX_ATTRIBS);
    const vao = create();
    if (!vao) throw Error('Could not create weather-layer vertex array');
    let disposed = false;
    return {
        render(draw) {
            if (disposed) return;
            const previous = gl.getParameter(binding);
            bind(vao);
            try {
                for (let i = 0; i < count; i++) {
                    gl.disableVertexAttribArray(i);
                    divisor?.(i, 0);
                }
                return draw();
            } finally {bind(previous);}
        },
        dispose() {if (!disposed) {disposed = true; remove(vao);}},
    };
}
