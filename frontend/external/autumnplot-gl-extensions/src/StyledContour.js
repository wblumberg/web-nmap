import {Contour, ContourLabels, PlotComponent} from 'autumnplot-gl';
import {PolylineCollection} from 'autumnplot-gl/lib/PolylineCollection.js';
import {disposeCollection} from './RendererLifecycle.js';
import {smoothContourGeometry, smoothContourPath} from './ContourPathSmoothing.js';

const atLevel = (value, level) => typeof value === 'function' ? value(level) : value;

/** Shared contour geometry, with explicit styling at each level.
 * Drawing batches share exact colors instead of sampling palette boundaries.
 */
export class StyledContour extends Contour {
    constructor(field, options = {}) {
        super(field, options);
        smoothContourPath([], this.opts.path_smoothing ?? 0);
        if (this.opts.cmap != null) throw new Error('StyledContour uses color(level); omit cmap');
        this._geometry = null;
        this._revision = 0;
    }

    styleAt(level) {
        return {color: atLevel(this.opts.color, level), line_width: atLevel(this.opts.line_width, level),
            line_style: atLevel(this.opts.line_style, level)};
    }

    getContours() {
        const field = this.field;
        const options = {interval: this.opts.interval, levels: this.opts.levels ?? undefined,
            quad_as_tri: this.opts.quad_as_tri};
        if (this.opts.path_smoothing) options.path_smoothing = this.opts.path_smoothing;
        // Two interleaved groups retain parallelism even when the highest
        // levels are outside the field's range. The adapter shares preparation
        // and prunes each group's impossible levels before worker dispatch.
        const jobs = this.opts.contourConcurrency === 2 && options.levels?.length > 1 ? 2 : 1;
        const key = JSON.stringify({...options, jobs});
        if (!this._geometry || this._geometry.field !== field || this._geometry.key !== key) {
            const entry = {field, key, promise: Promise.resolve().then(async () => {
                const calculate = async opts => {
                    const contours = await field.getContours(opts);
                    return field.getContours.supportsPathSmoothing ? contours
                        : smoothContourGeometry(contours, field.grid, opts.path_smoothing);
                };
                if (jobs === 1) return calculate(options);
                const results = await Promise.all([0, 1].map(part => calculate({...options,
                    levels: options.levels.filter((_, index) => index % 2 === part)})));
                const merged = Object.assign({}, ...results);
                return Object.fromEntries(Array.from(options.levels).filter(level => Object.hasOwn(merged, level))
                    .map(level => [level, merged[level]]));
            })};
            this._geometry = entry;
            entry.promise.catch(() => {if (this._geometry === entry) this._geometry = null;});
        }
        return this._geometry.promise;
    }

    async updateField(field) {
        this.field = field;
        const owner = this.gl_elems, revision = ++this._revision;
        if (!owner) return;
        const geometry = await this.getContours();
        if (owner !== this.gl_elems || revision !== this._revision) return;
        const batches = new Map();
        for (const [level, paths] of Object.entries(geometry)) {
            if (!paths.length) continue;
            const style = this.styleAt(Number(level)), key = JSON.stringify(style);
            if (!batches.has(key)) batches.set(key, {style, lines: []});
            for (const vertices of paths) batches.get(key).lines.push({vertices});
        }
        const results = await Promise.allSettled([...batches.values()]
            .map(({style, lines}) => PolylineCollection.make(owner.gl, lines, style)));
        const collections = results.filter(result => result.status === 'fulfilled').map(result => result.value);
        const failure = results.find(result => result.status === 'rejected');
        if (failure || owner !== this.gl_elems || revision !== this._revision) {
            collections.forEach(collection => disposeCollection(owner.gl, collection));
            if (failure) throw failure.reason;
            return;
        }
        const previous = this.contours;
        this.contours = collections;
        previous?.forEach(collection => disposeCollection(owner.gl, collection));
        owner.map.triggerRepaint();
    }

    dispose(gl = this.gl_elems?.gl) {
        this._revision++;
        this.contours?.forEach(collection => disposeCollection(gl, collection));
        this.contours = null;
        this.gl_elems = null;
        this._geometry = null;
    }
}

/** One label layer; occupied colors get internal text batches. Reusing upstream
 * placement per color preserves its spacing, staggering, fonts and halos.
 */
export class StyledContourLabels extends PlotComponent {
    constructor(contours, options = {}) {
        super();
        this.contours = contours;
        this.opts = options;
        this.components = [];
        this.gl_elems = null;
        this._revision = 0;
    }

    async onAdd(map, gl) {
        this.gl_elems = {map, gl};
        await this.updateField();
    }

    async updateField() {
        const owner = this.gl_elems, revision = ++this._revision;
        if (!owner) return;
        const geometry = await this.contours.getContours();
        if (owner !== this.gl_elems || revision !== this._revision) return;
        const batches = new Map();
        for (const [level, paths] of Object.entries(geometry)) {
            if (!paths.length) continue;
            const color = this.opts.text_color == null ? this.contours.styleAt(Number(level)).color
                : atLevel(this.opts.text_color, Number(level));
            if (!batches.has(color)) batches.set(color, {});
            batches.get(color)[level] = paths;
        }
        const children = [...batches].map(([color, subset]) => new ContourLabels(
            {getContours: () => Promise.resolve(subset)}, {...this.opts, text_color: color}));
        const results = await Promise.allSettled(children.map(async child => {
            child.gl_elems = owner;
            // Upstream onAdd does not await text readiness without the app
            // lifecycle patch. Await updateField directly in either mode.
            await child.updateField();
        }));
        const failure = results.find(result => result.status === 'rejected');
        if (failure || owner !== this.gl_elems || revision !== this._revision) {
            children.forEach(child => this._disposeLabel(child, owner.gl));
            if (failure) throw failure.reason;
            return;
        }
        this.components.forEach(child => this._disposeLabel(child, owner.gl));
        this.components = children;
        owner.map.triggerRepaint();
    }

    _disposeLabel(child, gl) {
        disposeCollection(gl, child.text_collection);
        child.text_collection = null;
        child.gl_elems = null;
    }

    render(gl, arg) {this.components.forEach(child => child.render(gl, arg));}

    dispose(gl = this.gl_elems?.gl) {
        this._revision++;
        this.components.forEach(child => this._disposeLabel(child, gl));
        this.components = [];
        this.gl_elems = null;
    }
}
