import {expect,it,vi} from 'vitest';
import {shareCollectionResources,releaseSharedCollection} from '../../external/autumnplot-gl-extensions/src/SharedGeometryResources.js';

function collection(image = new Uint8Array(8), vertex = 'vertex') {
    return {shader_manager:{vertex_shader_src:vertex,fragment_shader_src:'fragment',shader_defines:[],
        program_map:new Map([['mercator',{prog:{}}]])},
    texture:{spec:{image,width:2,height:4,format:1,type:2},delete:vi.fn()}};
}
it('shares shader programs and immutable atlases until the final owning frame releases them', () => {
    const gl = {getAttachedShaders:() => [],deleteProgram:vi.fn(),deleteShader:vi.fn()};
    const first = collection(), second = collection(first.texture.spec.image);
    const firstTexture = first.texture, redundantTexture = second.texture, manager = first.shader_manager;
    shareCollectionResources(gl,first);shareCollectionResources(gl,second);
    expect(second.shader_manager).toBe(manager);expect(second.texture).toBe(firstTexture);
    expect(redundantTexture.delete).toHaveBeenCalledOnce();
    releaseSharedCollection(gl,first);releaseSharedCollection(gl,first);
    // The redundant collection's already-compiled program was discarded, but
    // the shared program remains alive for the second frame.
    expect(gl.deleteProgram).toHaveBeenCalledOnce();expect(firstTexture.delete).not.toHaveBeenCalled();
    expect(second.shader_manager.program_map.size).toBe(1);
    releaseSharedCollection(gl,second);
    expect(gl.deleteProgram).toHaveBeenCalledTimes(2);expect(firstTexture.delete).toHaveBeenCalledOnce();
    expect(second.texture).toBeNull();expect(second.shader_manager).toBeNull();
});
it('isolates WebGL contexts and incompatible shader definitions', () => {
    const gl = () => ({getAttachedShaders:() => [],deleteProgram:vi.fn(),deleteShader:vi.fn()});
    const a=collection(),b=collection(a.texture.spec.image,'other vertex'),c=collection(a.texture.spec.image);
    const gl1=gl(),gl2=gl();
    shareCollectionResources(gl1,a);shareCollectionResources(gl1,b);shareCollectionResources(gl2,c);
    expect(a.shader_manager).not.toBe(b.shader_manager);expect(a.shader_manager).not.toBe(c.shader_manager);
    releaseSharedCollection(gl1,a);releaseSharedCollection(gl1,b);releaseSharedCollection(gl2,c);
    expect(gl1.deleteProgram).toHaveBeenCalledTimes(2);expect(gl2.deleteProgram).toHaveBeenCalledOnce();
});
