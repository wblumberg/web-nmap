import { Barbs, PlotComponent, RawVectorField, StationPlot } from 'autumnplot-gl';
import { disposeBarbs } from './BarbResources.js';

/** Color a vector field by independent scalar values, retaining its original grid/thinning.
 * One upstream barb batch per occupied palette color; intended for station observations.
 */
export class ScalarColoredBarbs extends PlotComponent {
    constructor(field, values, options = {}) {
        super();
        this.options = options;
        this.components = [];
        this.setFields(field, values);
    }

    setFields(field, values) {
        if (!this.options.cmap) throw new Error('ScalarColoredBarbs requires cmap');
        if (values.length > field.u_ary.length) throw new Error('Scalar/vector lengths differ');
        const groups = new Map();
        values.forEach((value, i) => {
            if (!Number.isFinite(field.u_ary[i]) || !Number.isFinite(field.v_ary[i])) return;
            const color = Number.isFinite(value)
                ? this.options.cmap.getColor(value) : (this.options.missing_color ?? '#808080');
            if (!groups.has(color)) groups.set(color, []);
            groups.get(color).push(i);
        });
        this.components = [...groups].map(([color, indices]) => {
            const u = new Float32Array(field.u_ary.length).fill(NaN);
            const v = new Float32Array(field.u_ary.length).fill(NaN);
            indices.forEach(i => { u[i] = field.u_ary[i]; v[i] = field.v_ary[i]; });
            return new Barbs(new RawVectorField(field.grid, u, v, { relative_to: field.relative_to }), {
                ...this.options, cmap: null, color,
            });
        });
    }

    async onAdd(map, gl) {
        this.map = map;
        this.gl = gl;
        for (const component of this.components) await component.onAdd(map, gl);
    }

    render(gl, matrix) { this.components.forEach(component => component.render(gl, matrix)); }

    dispose(gl = this.gl) {
        this.components.forEach(component => disposeBarbs(component, gl));
        this.components = [];
        this.map = null;
        this.gl = null;
    }
}

/** StationPlot adapter supporting barb config.cmap, color_by and missing_color. */
export class ScalarColoredStationPlot extends PlotComponent {
    constructor(field, options = {}) {
        super();
        this.options = options;
        this.components = [];
        this.build(field);
    }

    build(field) {
        this.field = field;
        const config = {};
        for (const [key, spec] of Object.entries(this.options.config ?? {})) {
            if (spec.type === 'barb' && spec.color_by && spec.cmap) {
                // Use float32 conversion: upstream RawObsField.getVector uses float16.
                const u = new Float32Array(field.grid.ni * field.grid.nj).fill(NaN);
                const v = new Float32Array(field.grid.ni * field.grid.nj).fill(NaN);
                field.data.forEach((row, i) => {
                    const [speed, direction] = row[key] ?? [];
                    if (!Number.isFinite(speed) || speed < 0 || !Number.isFinite(direction)) return;
                    u[i] = -speed * Math.sin(direction * Math.PI / 180);
                    v[i] = -speed * Math.cos(direction * Math.PI / 180);
                });
                this.components.push(new ScalarColoredBarbs(
                    new RawVectorField(field.grid, u, v, { relative_to: 'earth' }),
                    field.data.map(row => row[spec.color_by]),
                    { ...spec, thin_fac: this.options.thin_fac ?? 1,
                        barb_size_multiplier: spec.barb_size_multiplier ?? spec.barb_size_multipler ?? 1 },
                ));
            } else config[key] = spec;
        }
        if (Object.keys(config).length) this.components.push(new StationPlot(field, { ...this.options, config }));
    }

    async onAdd(map, gl) {
        this.map = map;
        this.gl = gl;
        for (const component of this.components) await component.onAdd(map, gl);
    }

    async updateField(field) {
        const { map, gl } = this;
        this.dispose(gl);
        this.build(field);
        if (map) { await this.onAdd(map, gl); map.triggerRepaint(); }
    }

    render(gl, matrix) { this.components.forEach(component => component.render(gl, matrix)); }

    dispose(gl = this.gl) {
        for (const component of this.components) {
            if (component.dispose) component.dispose(gl);
            else {
                for (const barb of component.gl_elems?.barb_components ?? []) disposeBarbs(barb, gl);
            }
        }
        this.components = [];
        this.map = null;
        this.gl = null;
    }
}
