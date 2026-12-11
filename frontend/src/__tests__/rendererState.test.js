import {describe, expect, it, vi} from 'vitest';
import {createRendererVertexState} from '../../external/autumnplot-gl-extensions/src/RendererState.js';
import {MultiPlotLayer} from '../../external/autumnplot-gl-extensions/src/MultiPlotLayer.js';

function context() {
    const main = {enabled: new Set([7]), divisors: new Map([[7, 1]])};
    let current = main;
    const gl = {
        MAX_VERTEX_ATTRIBS: 1, VERTEX_ARRAY_BINDING: 2,
        getParameter: key => key === 1 ? 8 : current,
        createVertexArray: vi.fn(() => ({enabled: new Set(), divisors: new Map()})),
        bindVertexArray: vi.fn(value => {current = value;}), deleteVertexArray: vi.fn(),
        disableVertexAttribArray: vi.fn(index => current.enabled.delete(index)),
        vertexAttribDivisor: vi.fn((index, value) => current.divisors.set(index, value)),
    };
    return {gl, main, current: () => current};
}

describe('weather-layer vertex state isolation', () => {
    it('isolates the basemap and resets stale attributes and instancing when switching plots', () => {
        const {gl, main, current} = context(), state = createRendererVertexState(gl);
        let weather;
        state.render(() => {
            weather = current();
            expect(weather).not.toBe(main);
            expect([...weather.enabled]).toEqual([]);
            weather.enabled.add(3); weather.divisors.set(3, 1);
        });
        expect(current()).toBe(main);
        expect([...main.enabled]).toEqual([7]);
        expect(main.divisors.get(7)).toBe(1);
        state.render(() => {
            expect(current()).toBe(weather);
            expect([...weather.enabled]).toEqual([]);
            expect(weather.divisors.get(3)).toBe(0);
        });
        expect(current()).toBe(main);
        state.dispose(); state.dispose();
        expect(gl.deleteVertexArray).toHaveBeenCalledOnce();
        const render = vi.fn(); state.render(render); expect(render).not.toHaveBeenCalled();
    });

    it('restores the caller VAO on errors and supports the WebGL1 extensions', () => {
        const {gl, main, current} = context();
        const extension = {VERTEX_ARRAY_BINDING_OES: gl.VERTEX_ARRAY_BINDING,
            createVertexArrayOES: gl.createVertexArray,
            bindVertexArrayOES: gl.bindVertexArray,
            deleteVertexArrayOES: gl.deleteVertexArray};
        const divisor = gl.vertexAttribDivisor;
        delete gl.createVertexArray; delete gl.bindVertexArray; delete gl.deleteVertexArray;
        delete gl.VERTEX_ARRAY_BINDING; delete gl.vertexAttribDivisor;
        gl.getExtension = name => name === 'OES_vertex_array_object' ? extension : {vertexAttribDivisorANGLE: divisor};
        const state = createRendererVertexState(gl);
        expect(() => state.render(() => {throw Error('plot failed');})).toThrow('plot failed');
        expect(current()).toBe(main);
        state.dispose();
        expect(extension.deleteVertexArrayOES).toHaveBeenCalledOnce();
    });

    it('allocates and frees a layer VAO across repeated remove/reload cycles', async () => {
        const {gl, main, current} = context(), map = {triggerRepaint() {}};
        const draw = vi.fn(() => {expect(current()).not.toBe(main); current().enabled.add(4);});
        for (let cycle = 0; cycle < 20; cycle++) {
            const layer = new MultiPlotLayer('weather');
            layer.onAdd(map, gl);
            await layer.addField({onAdd: async () => {}, render: draw, dispose() {}}, 'frame');
            layer.render(gl, []);
            expect(current()).toBe(main);
            layer.onRemove(); layer.onRemove();
        }
        expect(draw).toHaveBeenCalledTimes(20);
        expect(gl.createVertexArray).toHaveBeenCalledTimes(20);
        expect(gl.deleteVertexArray).toHaveBeenCalledTimes(20);
        expect([...main.enabled]).toEqual([7]);
    });
});
