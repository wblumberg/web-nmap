import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {transform} from 'sucrase';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const productRoot = path.join(root, 'src/domain/dataProducts');
const nodeRequire = createRequire(import.meta.url);

export function compilePreviewModule(source, filename) {
    if (/\.[cm]?js$/.test(filename)) {
        // VM scripts need CommonJS imports/exports; ordinary JS needs no
        // TypeScript transpilation or ECMAScript syntax downleveling.
        return transform(source, {transforms:['imports'], disableESTransforms:true, filePath:filename}).code;
    }
    const ts = nodeRequire('typescript');
    return ts.transpileModule(source, {fileName:filename, compilerOptions:{
        module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022,
        esModuleInterop:true}}).outputText;
}

/** Four missing cells and metadata-only plot classes; no prepare_data, network,
 * workers, DOM, or GPU setup. Product colors remain authored in one place. */
export function generateProductPreviews({output = path.join(root, 'src/config/productPreviews.generated.json')} = {}) {
    const dependencies = new Set([fileURLToPath(import.meta.url)]);
    const dependencyHashes = {};
    const readInput = filename => {
        const source = fs.readFileSync(filename, 'utf8');
        dependencyHashes[filename] = createHash('sha256').update(source).digest('hex');
        return source;
    };
    for (const filename of dependencies) readInput(filename);
    const modules = new Map(), errors = {}, grid = {ni:2,nj:2,nx:2,ny:2,dx:6000,dy:6000};
    class Field {
        static aggregateFields() {return new Field();}
        constructor(g = grid, data = new Float32Array(4).fill(NaN)) {this.grid=g; this.data=data; this.u_ary=data; this.v_ary=data;}
        multiply() {return this;} add() {return this;} subtract() {return this;} divide() {return this;}
        magnitude() {return this;} renderCPU() {return this;} sampleField() {return NaN;}
        *iterateCPU() {yield* this.data;}
        getContours() {throw Error('Contours are unavailable during metadata extraction');}
    }
    class ColorMap {
        constructor(levels, colors, options = {}) {Object.assign(this, {levels, colors}, options);}
        getColors() {return this.colors;}
        getOpacities() {return this.colors.map(color => typeof color === 'string' && color.length===9 ? parseInt(color.slice(-2),16)/255 : 1);}
        getColor(value) {const i=this.levels.findIndex(level=>level>value);return this.colors[Math.max(0,Math.min(this.colors.length-1,i-1))];}
    }
    const plot = kind => class {
        constructor(field, opts = {}) {Object.assign(this,{field,opts,previewKind:kind});}
    };
    const apgl = {ColorMap, RawScalarField:Field, RawVectorField:Field, RawObsField:Field, ComputedScalarField:Field,
        UnstructuredGrid:class {constructor(points){this.points=points;}}, StationPlot:plot('symbols'),
        ComputedVectorField:class extends Field {constructor(u,v,opts) {super(u.grid,u.data);Object.assign(this,{u,v,opts});}},
        PlotComponent:class {}, PlotLayer:class {constructor(id,field) {Object.assign(this,{id,field});}},
        Contour:plot('line'), ContourLabels:plot('labels'), ContourFill:plot('fill'), Raster:plot('fill'),
        Paintball:plot('categorical'), Barbs:plot('symbols'), WindBarbs:plot('symbols'),
        makeColorBar:function(cmap, options = {}) {return {previewLegend:{cmap,...options}};},
        makePaintballKey:function(colors,names) {return {previewLegend:{colors,names}};},
    };
    const noop = () => {};
    const fallback = new Proxy({}, {get:(_,key)=> key==='__esModule'?true:key==='then'?undefined:noop});
    const services = {
        'float16.js':{Float16Array:Float32Array},
        'fieldTimingContext.js':{fieldTimingContext:()=>({}),tagFieldTiming:value=>value},
        'mapDiagnostics.js':{recordDiagnostic:noop},
        'smoothingWasm.js':{smoothFloat16Wasm:()=>null,gaussianFloat16Wasm:()=>null},
    };
    const extensions = {...apgl, StyledContour:apgl.Contour, StyledContourLabels:apgl.ContourLabels,
        ScalarColoredStationPlot:apgl.StationPlot,
        PatternedContourFill:apgl.ContourFill, GeometryComponent:plot('symbols'),
        ExtremaLabels:plot('symbols'), extremaRadiusForKm:() => 1,
        BicubicContours:plot('line'),
        createDeformationAxes:()=>({layers:[],colorbar:[]})};
    const context = vm.createContext({console:{log:noop,warn:noop,error:noop,info:noop},Float32Array,Float64Array,
        Float16Array:Float32Array,Uint8Array,Uint16Array,Int16Array,Uint32Array,Int32Array,
        TextEncoder,TextDecoder,URL,performance:{now:()=>0},apgl,
        fetch:()=>{throw Error('Network is disabled during preview extraction');},
        Worker:class {constructor(){throw Error('Workers are disabled during preview extraction');}},
        window:{apgl,devicePixelRatio:1},navigator:{hardwareConcurrency:1},
        localStorage:{getItem:()=>null}, setTimeout:()=>{throw Error('Timers are disabled during preview extraction');}});
    function load(filename) {
        if (modules.has(filename)) return modules.get(filename).exports;
        dependencies.add(filename);
        if (filename.endsWith('.json')) return JSON.parse(readInput(filename));
        const module = {exports:{}}; modules.set(filename,module);
        const source = readInput(filename);
        const compiled = compilePreviewModule(source, filename);
        const require = specifier => {
            if (specifier==='autumnplot-gl') return apgl;
            if (specifier==='autumnplot-gl-extensions') return extensions;
            if (specifier==='@petamoriken/float16') return {Float16Array:Float32Array};
            const name=path.basename(specifier);
            if (services[name]) return services[name];
            if (specifier.startsWith('.')) {
                let target=path.resolve(path.dirname(filename),specifier);
                if (!fs.existsSync(target) && fs.existsSync(target+'.js')) target += '.js';
                if (target === path.join(productRoot,'utils.js')) {
                    dependencies.add(target);
                    readInput(target);
                    return {smooth2D:values=>values,hasFiniteValues:()=>true};
                }
                if (fs.existsSync(target) && (target.startsWith(productRoot) || target.startsWith(path.join(root,'src/config'))
                    || (target.startsWith(path.resolve(root,'../backend/weather_definitions')+path.sep) && target.endsWith('.json'))
                    || target.endsWith('/smoothingOptions.js') || target.endsWith('/Color.js'))) return load(target);
                if (target.endsWith('/Colormap.js')) return load(target);
                return fallback;
            }
            return fallback;
        };
        const wrapper = new vm.Script(`(function(require,module,exports){${compiled}\n})`,{filename});
        context.__initialize = wrapper.runInContext(context,{timeout:1000});
        context.__require=require;context.__module=module;
        new vm.Script('__initialize(__require,__module,__module.exports)').runInContext(context,{timeout:10000});
        return module.exports;
    }
    const {extractProductPreview}=load(path.join(root,'src/domain/productPreviewMetadata.js'));
    const builtin=load(path.join(root,'node_modules/autumnplot-gl/lib/Colormap.js'));
    apgl.colormaps=builtin;
    const registry=load(path.join(productRoot,'productIndex.js')).PRODUCT_SUITES;
    const products={}, palettes={}, paletteIds=new Map();
    for (const [id,product] of Object.entries(registry)) {
        context.__product=product;
        context.__grid=grid;
        context.__data=new Proxy({}, {get:(_,key)=>typeof key==='symbol'?undefined:key==='obs_json'?[]:new Field()});
        try {
            const result=new vm.Script('__product.make_layers(__data,__grid)').runInContext(context,{timeout:150});
            const bands=extractProductPreview(result);
            if (!bands.length) continue;
            products[id]=bands.map(band=>{
                const {kind,label,ticks,names,dash,...palette}=band;
                const key=JSON.stringify(palette);
                if (!paletteIds.has(key)) {const ref=`p${paletteIds.size}`;paletteIds.set(key,ref);palettes[ref]=palette;}
                return {palette:paletteIds.get(key),kind,...(label?{label}:{}),...(ticks?.length?{ticks}:{}),...(names?{names}:{}),...(dash&&dash!=='-'?{dash}:{})};
            });
        } catch(error) {errors[id]=String(error.message ?? error).split('\n')[0];}
    }
    const content=JSON.stringify({version:1,palettes,products})+'\n';
    if (!fs.existsSync(output)||fs.readFileSync(output,'utf8')!==content) fs.writeFileSync(output,content);
    return {dependencies:[...dependencies],dependencyHashes,products:Object.keys(products).length,total:Object.keys(registry).length,
        palettes:Object.keys(palettes).length,bytes:content.length,errors};
}
if (process.argv[1]===fileURLToPath(import.meta.url)) {
    const report=generateProductPreviews();
    if (process.argv.includes('--report')) console.log(JSON.stringify(report,null,2));
    else console.log(`Product previews: ${report.products}/${report.total} products, ${report.palettes} palettes, ${report.bytes} bytes`);
}
