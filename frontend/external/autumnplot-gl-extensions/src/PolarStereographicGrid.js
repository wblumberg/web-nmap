import {StructuredGrid} from 'autumnplot-gl/lib/grids/StructuredGrid.js';
import {gridCoordinateMixin} from 'autumnplot-gl/lib/grids/GridCoordinates.js';
import {autoZoomGridMixin} from 'autumnplot-gl/lib/grids/AutoZoom.js';

/** Polar stereographic variant B, matching native NCEP Stage IV coordinates. */
export class PolarStereographicGrid extends autoZoomGridMixin(gridCoordinateMixin(StructuredGrid)) {
    constructor(ni,nj,params,thin_x=1,thin_y=1) {
        super('polar_stereographic',true,ni,nj,thin_x,thin_y);
        const {a,b,lat_0,lat_ts,lon_0,x_first,y_first,x_last,y_last}=params;
        if (![ni,nj].every(n=>Number.isInteger(n)&&n>=2) || ![a,b,lat_0,lat_ts,lon_0,x_first,y_first,x_last,y_last].every(Number.isFinite)
            || a<=0 || b<=0 || b>a || Math.abs(lat_0)!==90 || Math.abs(lat_ts)>90 || lat_ts*lat_0<=0 || x_last<=x_first || y_last<=y_first)
            throw Error('Invalid polar stereographic grid metadata');
        this.params={...params};this.ll_x=x_first;this.ll_y=y_first;this.ur_x=x_last;this.ur_y=y_last;
        this.e=Math.sqrt(1-b*b/(a*a));this.sign=Math.sign(lat_0);
        const phi=Math.abs(lat_ts)*Math.PI/180;
        const m=Math.cos(phi)/Math.sqrt(1-this.e*this.e*Math.sin(phi)**2);
        this.scale=Math.abs(lat_ts)===90 ? 2*a/Math.sqrt((1+this.e)**(1+this.e)*(1-this.e)**(1-this.e)) : a*m/this._t(phi);
        this.setupCoordinateCaches(x_first,x_last,y_first,y_last);
    }
    _t(phi) {return Math.tan(Math.PI/4-phi/2)/((1-this.e*Math.sin(phi))/(1+this.e*Math.sin(phi)))**(this.e/2);}
    transform(x,y,options={}) {
        const rad=Math.PI/180,lon0=this.params.lon_0*rad;
        if (!options.inverse) {
            const rho=this.scale*this._t(this.sign*y*rad),lambda=x*rad-lon0;
            return [rho*Math.sin(lambda),-this.sign*rho*Math.cos(lambda)];
        }
        const rho=Math.hypot(x,y);
        if (rho===0) return [this.params.lon_0,this.sign*90];
        const t=rho/this.scale;
        let phi=Math.PI/2-2*Math.atan(t);
        for(let i=0;i<12;i++) phi=Math.PI/2-2*Math.atan(t*((1-this.e*Math.sin(phi))/(1+this.e*Math.sin(phi)))**(this.e/2));
        const lon=(lon0+Math.atan2(x,-this.sign*y))/rad;
        return [((lon+180)%360+360)%360-180,this.sign*phi/rad];
    }
    copy(options={}) {
        return new PolarStereographicGrid(options.ni??this.ni,options.nj??this.nj,{...this.params,
            x_first:options.ll_x??this.ll_x,y_first:options.ll_y??this.ll_y,
            x_last:options.ur_x??this.ur_x,y_last:options.ur_y??this.ur_y},this.thin_x,this.thin_y);
    }
    getThinnedGrid(factor,zoom) {
        const [sx,sy]=this.xyThinFromMaxZoom(factor,zoom).map(v=>Math.max(1,Math.round(v)));
        const ni=Math.ceil(this.ni/sx),nj=Math.ceil(this.nj/sy);
        return new PolarStereographicGrid(ni,nj,{...this.params,
            x_last:this.ll_x+(ni-1)*sx*(this.ur_x-this.ll_x)/(this.ni-1),
            y_last:this.ll_y+(nj-1)*sy*(this.ur_y-this.ll_y)/(this.nj-1)},this.thin_x*sx,this.thin_y*sy);
    }
}
