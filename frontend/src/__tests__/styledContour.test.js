import {beforeEach, describe, expect, it, vi} from 'vitest';

const state=vi.hoisted(()=>({labelFactory:vi.fn()}));
vi.mock('autumnplot-gl',()=>({
    PlotComponent:class {},
    Barbs:class {},
    Contour:class {
        constructor(field,options){this.field=field;this.opts={levels:null,interval:1,quad_as_tri:false,
            color:'#000000',line_width:2,line_style:'-',cmap:null,...options};this.gl_elems=null;this.contours=null;}
        async onAdd(map,gl){this.gl_elems={map,gl};await this.updateField(this.field);}
    },
    ContourLabels:class {
        constructor(contours,options){this.contours=contours;this.opts=options;this.text_collection=null;}
        async updateField(){this.text_collection=await state.labelFactory(await this.contours.getContours(),this.opts);}
        render(...args){this.text_collection?.render(...args);}
    },
}));
vi.mock('autumnplot-gl/lib/PolylineCollection.js',()=>({PolylineCollection:{make:vi.fn()},isLineStyle:value=>typeof value==='string'}));
import {PolylineCollection} from 'autumnplot-gl/lib/PolylineCollection.js';
import {StyledContour,StyledContourLabels} from '../../external/autumnplot-gl-extensions/src/StyledContour.js';

const paths=[[[-100,30],[-99,31]]];
const geometry={'-5':paths,0:paths,5:paths,10:paths,20:[]};
const collection=()=>({vertices:{buffer:{}},texture:{delete:vi.fn()},render:vi.fn()});
const field=()=>({getContours:vi.fn(async()=>geometry)});
const options={levels:[-5,0,5,10,20],color:v=>v<0?'#0000ff':'#ff0000',
    line_width:v=>v<10?1:3,line_style:v=>v<0?'--':'-'};
beforeEach(()=>{
    vi.clearAllMocks();
    PolylineCollection.make.mockImplementation(async()=>collection());
    state.labelFactory.mockImplementation(async()=>collection());
});

describe('styled contour and label layers',()=>{
    it('shares smoothed geometry with labels, with cache invalidation when passes change',async()=>{
        const input={grid:{transform:(x,y)=>[x,y]},getContours:vi.fn(async()=>({1000:[[[0,0],[1,0],[1,1]]]}))};
        const contour=new StyledContour(input,{color:'#ffffff',path_smoothing:2});
        const labels=new StyledContourLabels(contour);
        const first=await contour.getContours();
        expect(first[1000][0]).toHaveLength(12);
        await labels.onAdd({triggerRepaint:vi.fn()},{deleteBuffer:vi.fn()});
        expect(state.labelFactory.mock.calls[0][0][1000]).toBe(first[1000]);
        expect(input.getContours).toHaveBeenCalledTimes(1);
        contour.opts.path_smoothing=1;
        expect((await contour.getContours())[1000][0]).toHaveLength(6);
        expect(input.getContours).toHaveBeenCalledTimes(2);
    });
    it('shares two parallel, interleaved geometry jobs between contours and labels',async()=>{
        const input={getContours:vi.fn(async({levels})=>Object.fromEntries(levels.map(level=>[level,geometry[level]])))};
        const contour=new StyledContour(input,{...options,contourConcurrency:2});
        const labels=new StyledContourLabels(contour),gl={deleteBuffer:vi.fn()},map={triggerRepaint:vi.fn()};
        await Promise.all([contour.onAdd(map,gl),labels.onAdd(map,gl)]);
        expect(input.getContours).toHaveBeenCalledTimes(2);
        expect(input.getContours.mock.calls.map(([opts])=>opts.levels)).toEqual([[-5,5,20],[0,10]]);
        expect(await contour.getContours()).toEqual(geometry);
        expect(labels.components).toHaveLength(2);
        contour.dispose(gl);labels.dispose(gl);
    });
    it('shares one geometry calculation and groups only occupied colors, widths and dash styles',async()=>{
        const input=field(),contour=new StyledContour(input,options),labels=new StyledContourLabels(contour,{halo:true,font_url_template:'/glyphs/{range}'});
        const gl={deleteBuffer:vi.fn()},map={triggerRepaint:vi.fn()};
        await Promise.all([contour.onAdd(map,gl),labels.onAdd(map,gl)]);
        expect(input.getContours).toHaveBeenCalledTimes(1);
        expect(PolylineCollection.make).toHaveBeenCalledTimes(3);
        expect(PolylineCollection.make.mock.calls.map(call=>call[2])).toEqual(expect.arrayContaining([
            {color:'#0000ff',line_width:1,line_style:'--'},
            {color:'#ff0000',line_width:1,line_style:'-'},
            {color:'#ff0000',line_width:3,line_style:'-'},
        ]));
        expect(labels.components).toHaveLength(2);
        expect(state.labelFactory.mock.calls.map(([subset,opts])=>({levels:Object.keys(subset),color:opts.text_color,halo:opts.halo})))
            .toEqual(expect.arrayContaining([{levels:['-5'],color:'#0000ff',halo:true},{levels:['0','5','10'],color:'#ff0000',halo:true}]));
        labels.render(gl,{});expect(labels.components.every(child=>child.text_collection.render.mock.calls.length===1)).toBe(true);
        const textures=[...contour.contours,...labels.components.map(child=>child.text_collection)].map(c=>c.texture);
        contour.dispose(gl);labels.dispose(gl);contour.dispose(gl);labels.dispose(gl);
        expect(textures.every(texture=>texture.delete.mock.calls.length===1)).toBe(true);
    });

    it('can override label colors per level without changing line styles',async()=>{
        const contour=new StyledContour(field(),{...options,color:'#aabbcc'});
        const labels=new StyledContourLabels(contour,{text_color:v=>v===0?'#ffffff':'#333333'});
        await labels.onAdd({triggerRepaint:vi.fn()},{deleteBuffer:vi.fn()});
        expect(contour.styleAt(-5).color).toBe('#aabbcc');
        expect(state.labelFactory.mock.calls.map(([subset,opts])=>[Object.keys(subset),opts.text_color]))
            .toEqual(expect.arrayContaining([[['0'],'#ffffff'],[['5','10','-5'],'#333333']]));
    });

    it('awaits text readiness and frees results that arrive after disposal',async()=>{
        let finish;
        const text=collection();state.labelFactory.mockImplementation(()=>new Promise(resolve=>{finish=()=>resolve(text);}));
        const contour=new StyledContour({getContours:async()=>({5:paths})},options);
        const labels=new StyledContourLabels(contour),gl={deleteBuffer:vi.fn()};
        let ready=false;const adding=labels.onAdd({triggerRepaint:vi.fn()},gl).then(()=>{ready=true;});
        await vi.waitFor(()=>expect(finish).toBeTypeOf('function'));
        expect(ready).toBe(false);labels.dispose(gl);finish();await adding;
        expect(labels.components).toEqual([]);expect(text.texture.delete).toHaveBeenCalledOnce();
    });

    it('cleans successful line batches on sibling failure and ignores superseded field updates',async()=>{
        const gl={deleteBuffer:vi.fn()},map={triggerRepaint:vi.fn()},allocated=[];
        PolylineCollection.make.mockImplementation(async(_gl,_lines,style)=>{
            if(style.color==='#0000ff')throw Error('batch failed');
            const result=collection();allocated.push(result);return result;
        });
        const contour=new StyledContour(field(),options);
        await expect(contour.onAdd(map,gl)).rejects.toThrow('batch failed');
        expect(allocated.every(c=>c.texture.delete.mock.calls.length===1)).toBe(true);
        PolylineCollection.make.mockImplementation(async()=>collection());
        let release;
        const old={getContours:()=>new Promise(resolve=>{release=resolve;})};
        const pending=contour.updateField(old);
        await vi.waitFor(()=>expect(release).toBeTypeOf('function'));
        await contour.updateField({getContours:async()=>({0:paths})});
        const current=contour.contours;
        release(geometry);await pending;
        expect(contour.contours).toBe(current);expect(current).toHaveLength(1);
        contour.dispose(gl);
    });

    it('does not allocate empty batches and retries failed geometry',async()=>{
        const input={getContours:vi.fn().mockRejectedValueOnce(Error('decode failed')).mockResolvedValue({})};
        const contour=new StyledContour(input),labels=new StyledContourLabels(contour);
        await expect(contour.getContours()).rejects.toThrow('decode failed');
        await Promise.all([contour.onAdd({triggerRepaint:vi.fn()},{}),labels.onAdd({triggerRepaint:vi.fn()},{})]);
        expect(input.getContours).toHaveBeenCalledTimes(2);
        expect(PolylineCollection.make).not.toHaveBeenCalled();expect(state.labelFactory).not.toHaveBeenCalled();
    });

    it('cleans line batches created after removal and text batches whose sibling fails',async()=>{
        let finish;
        const line=collection(),gl={deleteBuffer:vi.fn()},map={triggerRepaint:vi.fn()};
        PolylineCollection.make.mockImplementation(()=>new Promise(resolve=>{finish=()=>resolve(line);}));
        const contour=new StyledContour({getContours:async()=>({0:paths})});
        const adding=contour.onAdd(map,gl);
        await vi.waitFor(()=>expect(finish).toBeTypeOf('function'));
        contour.dispose(gl);finish();await adding;
        expect(line.texture.delete).toHaveBeenCalledOnce();expect(contour.contours).toBeNull();
        const text=collection();state.labelFactory.mockImplementation(async(_subset,opts)=>{
            if(opts.text_color==='#0000ff')throw Error('glyph failed');
            return text;
        });
        const labels=new StyledContourLabels(new StyledContour(field(),options));
        await expect(labels.onAdd(map,gl)).rejects.toThrow('glyph failed');
        expect(text.texture.delete).toHaveBeenCalledOnce();expect(labels.components).toEqual([]);
    });
});
