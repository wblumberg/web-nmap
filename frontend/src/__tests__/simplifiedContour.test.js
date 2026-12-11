import {it, expect, vi} from 'vitest';
vi.mock('autumnplot-gl', () => ({Contour: class {
    constructor(field, opts) {this.field=field;this.opts=opts;}
    getContours() {return this.field.getContours();}
    async onAdd() {await this.getContours();}
}}));
import {simplifyContourPath, simplifyContourGeometry, SimplifiedContour} from '../../external/autumnplot-gl-extensions/src/SimplifiedContour.js';
const project=([lon,lat])=>[(lon+180)/360,(1-Math.log(Math.tan(Math.PI/4+lat*Math.PI/360))/Math.PI)/2];
function distance(p,a,b) {
 const dx=b[0]-a[0],dy=b[1]-a[1],d=dx*dx+dy*dy;
 const t=d?Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dy)/d)):0;
 return Math.hypot(p[0]-a[0]-t*dx,p[1]-a[1]-t*dy);
}
it('bounds every original vertex by a quarter pixel at maximum zoom and preserves endpoints',()=>{
 const tolerance=.25/(512*2**7);
 const path=Array.from({length:1001},(_,i)=>[-102+i*.004,38+.1*Math.sin(i/80)+.0001*Math.sin(i)]);
 const copy=structuredClone(path),result=simplifyContourPath(path,tolerance),points=result.map(project);
 expect(result.length).toBeLessThan(path.length/4);
 expect(result[0]).toBe(path[0]);expect(result.at(-1)).toBe(path.at(-1));
 for(const p of path.map(project))expect(Math.min(...points.slice(1).map((b,i)=>distance(p,points[i],b)))).toBeLessThanOrEqual(tolerance*1.000001);
 expect(path).toEqual(copy);
});
it('preserves closure, small pressure centers, missing paths and independent levels',()=>{
 const ring=[[-100,35],[-99,35],[-99,36],[-100,36],[-100,35]];
 expect(simplifyContourPath(ring,1)).toBe(ring);
 const circle=Array.from({length:101},(_,i)=>[-100+Math.cos(2*Math.PI*i/100),35+Math.sin(2*Math.PI*i/100)]);
 circle[100]=circle[0];
 const result=simplifyContourPath(circle,.00001);
 expect(result.length).toBeGreaterThanOrEqual(4);expect(result.at(-1)).toEqual(result[0]);
 const missing=[[-100,35],[NaN,35],[-99,35]];
 expect(simplifyContourPath(missing,.1)).toBe(missing);
 const geometry={1000:[ring],1004:[circle,missing]};
 const simplified=simplifyContourGeometry(geometry,.00001);
 expect(Object.keys(simplified)).toEqual(['1000','1004']);expect(simplified[1004]).toHaveLength(2);
 expect(simplifyContourGeometry(geometry,.00001)).toBe(simplified);
 for(const invalid of [-1,Infinity,NaN])expect(()=>simplifyContourPath(ring,invalid)).toThrow();
});
it('keeps label paths exact while adapting display simplification to maximum zoom',async()=>{
 const path=Array.from({length:101},(_,i)=>[-100+i*.001,35]),geometry={1000:[path]};
 const contour=new SimplifiedContour({getContours:()=>geometry},{interval:4});
 await contour.onAdd({getMaxZoom:()=>7},{});
 expect(contour.getLabelContours()).toBe(geometry);
 expect((await contour.getContours())[1000][0]).toEqual([path[0],path.at(-1)]);
 expect(contour.field.getContours()).toBe(geometry);
});
