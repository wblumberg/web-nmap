import {GeometryComponent} from './Geometry.js';
import {projectBicubicLevel} from './BicubicSampling.js';

/** Sparse CPU anchors solve the same cubic surface drawn by the fragment shader. */
export class BicubicContourLabels extends GeometryComponent {
    constructor(field, options={}) {
        super([], {font_url_template: options.font_url_template ?? '/static/font/{fontstack}/{range}.pbf'});
        this.field=field;this.options=options;this.revision=0;
    }
    async onAdd(map,gl) {
        const revision=++this.revision, field=this.field, grid=field.grid;
        const contours=await field.getContours({interval:this.options.interval ?? 4});
        if(revision!==this.revision) return;
        const {x,y}=grid.getGridCoords(), dx=x[1]-x[0], dy=y[1]-y[0];
        const candidates=[];
        for(const [level,paths] of Object.entries(contours)) for(const path of paths)
            if(path.length>=12) candidates.push({level:Number(level),path});
        candidates.sort((a,b)=>b.path.length-a.path.length);
        const features=[], centers=[];
        for(const {level,path} of candidates) {
            for(const fraction of path.length>200 ? [.25,.5,.75] : [.5]) {
                const [gx,gy]=grid.transform(...path[Math.floor((path.length-1)*fraction)]);
                const root=projectBicubicLevel(field.data,grid.ni,grid.nj,(gx-x[0])/dx,(gy-y[0])/dy,level+(this.options.level_bias ?? .02));
                if(!root) continue;
                const coordinates=grid.transform(x[0]+root.x*dx,y[0]+root.y*dy,{inverse:true});
                const pixel=map.project?.(coordinates);
                // Suppress crowded labels using initial screen positions.
                if(pixel && centers.some(p=>Math.hypot(p.x-pixel.x,p.y-pixel.y)<140)) continue;
                if(pixel) centers.push(pixel);
                features.push({geometry:{type:'Point',coordinates},text:String(level),style:{
                    text_color:this.options.color ?? '#908e80',text_font_size:this.options.label_size ?? 14,
                    text_halo:this.options.halo ?? true,text_halo_color:'#000000'}});
                if(features.length>=60) break;
            }
            if(features.length>=60) break;
        }
        this.features=features;
        await super.onAdd(map,gl);
    }
    dispose(gl) {this.revision++;super.dispose(gl);}
}
