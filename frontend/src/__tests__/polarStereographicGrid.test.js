import {it,expect,vi} from 'vitest';
vi.mock('autumnplot-gl/lib/PlotComponent.js',()=>({layer_worker:{}}));
import {PolarStereographicGrid} from '../../external/autumnplot-gl-extensions/src/PolarStereographicGrid.js';
import fixtures from './fixtures/polarProjection.json';
it.each(fixtures)('matches independent pyproj forward and inverse coordinates: $name',({params,points})=>{
 const grid=new PolarStereographicGrid(1121,881,params);
 for(const p of points){
  const xy=grid.transform(p.lon,p.lat);
  expect(xy[0]).toBeCloseTo(p.xy[0],5);expect(xy[1]).toBeCloseTo(p.xy[1],5);
  const ll=grid.transform(...p.xy,{inverse:true});
  expect(ll[0]).toBeCloseTo(p.lon,8);expect(ll[1]).toBeCloseTo(p.lat,8);
 }
 const copy=grid.copy({ni:51,nj:41});
 expect(copy).toBeInstanceOf(PolarStereographicGrid);
 expect([...copy.getGridCoords().x].at(-1)).toBeCloseTo(params.x_last,0);
 const thin=grid.getThinnedGrid(64,5);
 expect(thin).toBeInstanceOf(PolarStereographicGrid);
 expect(thin.transform(...points[0].xy,{inverse:true})[1]).toBeCloseTo(points[0].lat,8);
});
it('rejects missing projection data instead of plotting an approximate lat/lon grid',()=>{
 expect(()=>new PolarStereographicGrid(100,100,{})).toThrow();
});
