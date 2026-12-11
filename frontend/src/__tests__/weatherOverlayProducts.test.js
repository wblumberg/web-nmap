import {it,expect,vi} from 'vitest';
vi.mock('autumnplot-gl',()=>({colormaps:{},PlotLayer:class {constructor(id,field){this.id=id;this.field=field;}}}));
vi.mock('autumnplot-gl-extensions',()=>({GeometryComponent:class {},ScalarColoredStationPlot:class {},
 ExtremaLabels:class {constructor(field,opts){this.field=field;this.opts=opts;}},
 BicubicContours:class {constructor(field,opts){this.field=field;this.opts=opts;}},extremaRadiusForKm:()=>8,findGridExtremaAsync:vi.fn()}));
vi.mock('../config/colormaps.js',()=>({default:{}}));
vi.mock('../domain/dataProducts/sfcoaHrrrStyles.js',()=>({scalarField:vi.fn()}));
import point from '../domain/dataProducts/point.js';
import pressure from '../domain/dataProducts/pressureCenters.js';
it('draws only valid present weather at station centers, without station-model fields',()=>{
 vi.stubGlobal('apgl',{
  UnstructuredGrid:class {constructor(coords){this.coords=coords;}},RawObsField:class {constructor(grid,data){this.grid=grid;this.data=data;}},
  StationPlot:class {constructor(field,opts){this.field=field;this.opts=opts;}},PlotLayer:class {constructor(id,field){this.field=field;}},
 });
 try {
 const obs=wnum=>({coord:{lon:-97,lat:35},data:{wnum,tmpc:20,sknt:10}});
 const result=point.surface_obs_weather_only.make_layers({obs_json:[obs(63),obs(75),obs(null),obs(0),obs(-9999)]});
 const plot=result.layers[0].field;
 expect(plot.field.data).toEqual([{preswx:'ra'},{preswx:'+sn'}]);
 expect(Object.keys(plot.opts.config)).toEqual(['preswx']);
 expect(plot.opts.font_size).toBe(16);expect(plot.opts.config.preswx.pos).toBe('c');
 } finally {vi.unstubAllGlobals();}
});
it('provides a separate compact grey pressure overlay without changing the basic product',()=>{
 const field={renderCPU(){return this;},sampleField:()=>1010};
 const result=pressure.pressure_centers_grey_forecast.make_layers({pressure_msl:field},{});
 expect(result.layers[0].field.opts).toMatchObject({color:'#454545',line_width:1.5});
 expect(result.layers[1].field.opts).toMatchObject({highColor:'#454545',lowColor:'#454545',fontSize:16,valueFontSize:11});
 expect(pressure.pressure_centers_grey_forecast.group).toBe('overlays');
 expect(pressure.pressure_centers_forecast.group).toBe('basic');
});
