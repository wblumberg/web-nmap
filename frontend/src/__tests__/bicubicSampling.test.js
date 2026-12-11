import {it,expect} from 'vitest';
import {cubicWeights,sampleBicubic,projectBicubicLevel} from '../../external/autumnplot-gl-extensions/src/BicubicSampling.js';
it('reconstructs constant and affine fields with nonnegative normalized weights',()=>{
 for(const t of [0,.1,.5,.9,1]) {const w=cubicWeights(t);expect(w.reduce((a,b)=>a+b)).toBeCloseTo(1,12);expect(w.every(v=>v>=0)).toBe(true);}
 const ni=20,nj=20,data=Float32Array.from({length:400},(_,i)=>1000+(i%ni)*2+Math.floor(i/ni)*3);
 expect(sampleBicubic(data,ni,nj,4.2,7.3)).toBeCloseTo(1030.3,8);
 const root=projectBicubicLevel(data,ni,nj,4.2,7.3,1032);
 expect(root.value).toBeCloseTo(1032,3);
});
it('rejects incomplete neighborhoods and label anchors without a nearby crossing',()=>{
 const data=new Float32Array(400).fill(1010);
 expect(sampleBicubic(data,20,20,0,5)).toBeNaN();
 expect(projectBicubicLevel(data,20,20,5,5,1000)).toBeNull();
 data[5*20+5]=NaN;
 expect(sampleBicubic(data,20,20,5,5)).toBeNaN();
});
it('is continuous across cell boundaries and stays in the local input range',()=>{
 const data=Float32Array.from({length:400},(_,i)=>1000+10*Math.sin(i%20)+5*Math.cos(Math.floor(i/20)));
 expect(sampleBicubic(data,20,20,5-1e-6,7.2)).toBeCloseTo(sampleBicubic(data,20,20,5+1e-6,7.2),3);
 for(let x=3;x<10;x+=.2) {const value=sampleBicubic(data,20,20,x,6.3);expect(value).toBeGreaterThanOrEqual(985);expect(value).toBeLessThanOrEqual(1015);}
});
