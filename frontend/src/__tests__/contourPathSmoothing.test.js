import {it,expect} from 'vitest';
import {smoothContourPath,smoothPackedContourPaths} from '../../external/autumnplot-gl-extensions/src/ContourPathSmoothing.js';
it('rounds a corner without changing open endpoints or mutating inputs',()=>{
 const path=[[0,0],[1,0],[1,1]], copy=structuredClone(path);
 const result=smoothContourPath(path,2);
 expect(result[0]).toEqual(path[0]); expect(result.at(-1)).toEqual(path.at(-1));
 expect(result).not.toContainEqual([1,0]); expect(result.length).toBe(12);
 expect(path).toEqual(copy);
 expect(result.every(([x,y])=>x>=0&&x<=1&&y>=0&&y<=1)).toBe(true);
});
it('preserves closed rings and independent paths with their contour levels',()=>{
 const packed={values:new Float32Array([1000,1004]),offsets:new Uint32Array([0,5,7]),
  coordinates:new Float32Array([0,0,1,0,1,1,0,1,0,0, 5,5,6,6])};
 const result=smoothPackedContourPaths(packed,2);
 expect(result.values).toBe(packed.values);
 expect(result.offsets).toEqual(new Uint32Array([0,17,19]));
 expect([...result.coordinates.slice(0,2)]).toEqual([...result.coordinates.slice(32,34)]);
 expect([...result.coordinates.slice(-4)]).toEqual([5,5,6,6]);
 expect(packed.coordinates.length).toBe(14);
});
it('keeps disabled, degenerate and missing paths unchanged and bounds the work',()=>{
 for(const path of [[],[[1,1]],[[0,0],[1,1]],[[0,0],[NaN,0],[1,1]]]) expect(smoothContourPath(path)).toBe(path);
 const path=[[0,0],[1,0],[1,1]];
 expect(smoothContourPath(path,0)).toBe(path);
 for(const passes of [-1,1.5,4,Infinity]) expect(()=>smoothContourPath(path,passes)).toThrow();
});
