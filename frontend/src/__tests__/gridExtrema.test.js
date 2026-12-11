import {describe,it,expect} from 'vitest';
import {findGridExtrema,extremaRadiusForKm} from '../../external/autumnplot-gl-extensions/src/GridExtrema.js';
function reference(data,ni,nj,radius){
 const out={minima:[],maxima:[]};
 for(let j=radius;j<nj-radius;j++) for(let i=radius;i<ni-radius;i++){
  const k=j*ni+i, ids=[];
  for(let y=j-radius;y<=j+radius;y++) for(let x=i-radius;x<=i+radius;x++) ids.push(y*ni+x);
  if(ids.some(p=>!Number.isFinite(data[p]))) continue;
  ids.sort((a,b)=>data[a]-data[b]||a-b); const low=ids[0];
  ids.sort((a,b)=>data[b]-data[a]||a-b); const high=ids[0];
  if(data[high]-data[low]<=2) continue;
  if(k===low) out.minima.push(k); if(k===high) out.maxima.push(k);
 }
 return out;
}
describe('fast grid extrema',()=>{
 it('matches exhaustive windows including ties and missing values',()=>{
  let seed=42;
  for(const radius of [1,2,5]){
   const ni=51,nj=40,data=Float32Array.from({length:ni*nj},()=>{
    seed=(Math.imul(seed,1664525)+1013904223)>>>0; return seed%97===0?NaN:seed%20;
   });
   const actual=findGridExtrema(data,ni,nj,{radius,minRange:2,maxCount:10000}),expected=reference(data,ni,nj,radius);
   for(const kind of ['minima','maxima']) expect(actual[kind].map(p=>p.index).sort((a,b)=>a-b)).toEqual(expected[kind]);
  }
 });
 it('excludes flat fields, edges and missing-data holes and validates options',()=>{
  const data=new Float32Array(121).fill(1010);
  expect(findGridExtrema(data,11,11,{radius:2}).minima).toEqual([]);
  data[0]=900; data[60]=990; data[61]=Infinity;
  expect(findGridExtrema(data,11,11,{radius:2}).minima).toEqual([]);
  expect(()=>findGridExtrema(data,10,11)).toThrow();
  expect(()=>findGridExtrema(data,11,11,{radius:0})).toThrow();
 });
 it.each([['GFS',.25],['HRRR',.03],['RRFS',.03]])('locates synthetic pressure centers at %s-like spacing',(_model,step)=>{
  const ni=Math.round(12/step)+1,nj=ni;
  const data=Float32Array.from({length:ni*nj},(_,k)=>{
   const x=k%ni*step,y=Math.floor(k/ni)*step;
   return 1010-25*Math.exp(-((x-4)**2+(y-6)**2)/2)+25*Math.exp(-((x-8)**2+(y-6)**2)/2);
  });
  const grid={ni,nj,getGridCoords:()=>({x:Array.from({length:ni},(_,i)=>i*step),y:Array.from({length:nj},(_,j)=>j*step)}),transform:(x,y)=>[-110+x,30+y]};
  const result=findGridExtrema(data,ni,nj,{radius:extremaRadiusForKm(grid),minRange:2});
  expect(result.minima).toHaveLength(1); expect(result.maxima).toHaveLength(1);
  expect(result.minima[0].value).toBeCloseTo(985,0); expect(result.maxima[0].value).toBeCloseTo(1035,0);
 });
});
