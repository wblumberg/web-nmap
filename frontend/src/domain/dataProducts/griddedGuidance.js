/** Sample NOAA analyses and aviation guidance; edit plotting recipes here. */
import * as apgl from 'autumnplot-gl';
import COLORMAPS from '../../config/colormaps.js';

const EDR = new apgl.ColorMap([.05,.1,.15,.2,.25,.3,.4,.5,.7,1],
    ['#e8e6f5','#c8bddf','#a993c9','#8669b0','#68479b','#8f4d98','#b85c86','#df7d75','#f6ae72'],
    {underflow_color:'#00000000',overflow_color:'#ffe0b2'});

function filled(id,label,sources,key,cmap,scale,units,ticks,group='precipitation',forecast=false) {
    return {label,group,available_for:sources,data_keys:[key],
        title: forecast ? `{cycle_YYYY}-{cycle_MM}-{cycle_DD} {cycle_HH}z {source} F{fhr3} ${label}`
            : `{valid_YYYY}-{valid_MM}-{valid_DD} {valid_HH}{valid_mm} UTC ${label}`,
        make_layers(data) {
            const field=scale===1 ? data[key] : data[key].multiply(scale);
            return {layers:[new apgl.PlotLayer(id,new apgl.Raster(field,{cmap}))],
                colorbar:[apgl.makeColorBar(cmap,{label:`${label} (${units})`,ticks,orientation:'horizontal',
                    tick_direction:'bottom',fontface:'Trebuchet MS',size_long:500,size_short:60})],
                sampler:(lon,lat)=>({[`${label} (${units})`]:field.sampleField(lon,lat)})};
        }};
}
const products={};
for(const hours of [6,24,48,72]) {
    const id=`nohrsc_snowfall_${hours}h`;
    products[id]=filled(id,`${hours}-h Analyzed Snowfall`,[`NOHRSC_SNOWFALL_${hours}H`],
        'snowfall',COLORMAPS.pw_snow,1/.0254,'in',[.1,1,2,4,6,8,12,18,24,36,48],'winter');
    products[id].description='NOHRSC National Gridded Snowfall Analysis, converted from meters to inches. This is snowfall accumulation, not snow depth or snow water equivalent.';
}
for(const hours of [1,6,24]) {
    const id=`stage_iv_precip_${hours}h`;
    products[id]=filled(id,`Stage IV ${hours}-h Precipitation`,[`STAGE_IV_CONUS_${String(hours).padStart(2,'0')}H`],
        'precipitation',COLORMAPS.href_qpf,1/25.4,'in',[.01,.1,.25,.5,1,2,3,4,6,8]);
    products[id].description='Native NCEP Stage IV precipitation analysis on its polar stereographic grid. Water-equivalent kg/m² is converted to inches; no spatial resampling is applied.';
}
for(const [key,label] of [['edr_max','Column Maximum EDR'],['edr_18000ft','EDR at 18,000 ft MSL'],['edr_30000ft','EDR at 30,000 ft MSL']]) {
    const id=`gtg_${key}`;
    products[id]=filled(id,`GTG ${label}`,['GTG_CONUS'],key,EDR,1,'m²⁄³ s⁻¹',[.05,.1,.2,.3,.4,.5,.7,1],'aviation',true);
    products[id].description='Native graphical turbulence guidance EDR. Colors show numeric EDR, without assigning aircraft-specific turbulence severity. Altitude products use the corresponding native level without vertical interpolation.';
}
export default products;
