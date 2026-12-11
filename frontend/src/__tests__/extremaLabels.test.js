import {it,expect,vi} from 'vitest';
vi.mock('../../external/autumnplot-gl-extensions/src/Geometry.js',()=>({GeometryComponent:class {constructor(features,opts){this.features=features;this.opts=opts;}}}));
import {ExtremaLabels} from '../../external/autumnplot-gl-extensions/src/ExtremaLabels.js';
import {findGridExtremaAsync} from '../../external/autumnplot-gl-extensions/src/GridExtremaAsync.js';
it('places pressure values below H/L symbols using only center projections',()=>{
 const transform=vi.fn((x,y)=>[x,y]);
 const grid={ni:5,nj:5,getGridCoords:()=>({x:[0,1,2,3,4],y:[0,1,2,3,4]}),transform};
 const data=new Float32Array(25).fill(1010);data[12]=990;
 const labels=new ExtremaLabels({renderCPU:()=>({data,grid})},{radius:1,minRange:2});
 expect(labels.features.map(f=>f.text)).toEqual(['L','990']);
 expect(labels.features[1].style.text_offset_y).toBeLessThan(0);
 expect(labels.features[1].geometry.coordinates).toEqual([2,2]);
 expect(transform).toHaveBeenCalledTimes(1);
 expect(labels.opts.font_url_template).toMatch(/^\/static\/font/);
});
it('async fallback leaves retained data intact',async()=>{
 const data=new Float32Array(25).fill(1010);data[12]=990;
 const result=await findGridExtremaAsync(data,5,5,{radius:1});
 expect(result.minima[0].value).toBe(990);expect(data.length).toBe(25);
});
