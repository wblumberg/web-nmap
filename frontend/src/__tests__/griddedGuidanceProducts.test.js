import {it,expect,vi} from 'vitest';
vi.mock('autumnplot-gl',()=>({ColorMap:class {constructor(levels,colors){this.levels=levels;this.colors=colors;}},
 PlotLayer:class {constructor(id,field){this.field=field;}},Raster:class {constructor(field,opts){this.field=field;this.opts=opts;}},makeColorBar:(cmap,opts)=>opts}));
vi.mock('../config/colormaps.js',()=>({default:{pw_snow:{},href_qpf:{}}}));
import products from '../domain/dataProducts/griddedGuidance.js';
import {productAvailableForSource} from '../domain/productAvailability.js';
it('converts analyzed snowfall meters and Stage IV water equivalent to inches',()=>{
 const field={multiply:vi.fn(()=>({sampleField:()=>1}))};
 products.nohrsc_snowfall_24h.make_layers({snowfall:field});
 expect(field.multiply).toHaveBeenLastCalledWith(1/.0254);
 products.stage_iv_precip_6h.make_layers({precipitation:field});
 expect(field.multiply).toHaveBeenLastCalledWith(1/25.4);
});
it('keeps EDR numeric and restricts products to fields present in the inventory',()=>{
 const field={sampleField:()=>.2};
 const result=products.gtg_edr_max.make_layers({edr_max:field});
 expect(result.layers[0].field.field).toBe(field);
 expect(productAvailableForSource(products.gtg_edr_30000ft,{source_id:'GTG_CONUS',product_suite:'guidance-v1',variable_map:{edr_max:'raw'}})).toBe(false);
 expect(productAvailableForSource(products.gtg_edr_max,{source_id:'GTG_CONUS',product_suite:'guidance-v1',variable_map:{edr_max:'raw'}})).toBe(true);
});
