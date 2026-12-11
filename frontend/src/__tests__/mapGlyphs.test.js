import {describe, expect, it, vi} from 'vitest';
vi.mock('autumnplot-gl', () => ({PlotComponent: class {}, PlotLayer: class {constructor(id, field) {Object.assign(this, {id, field});}}}));
import {clipSegment, profileRows} from '../../external/autumnplot-gl-extensions/src/GlyphGeometry.js';
import {SkewTGlyphs, skewTPoint} from '../../external/autumnplot-gl-extensions/src/SkewTGlyphs.js';
import {VerticalProfileGlyphs} from '../../external/autumnplot-gl-extensions/src/VerticalProfileGlyphs.js';
import {PieGlyphs, pieFractions} from '../../external/autumnplot-gl-extensions/src/PieGlyphs.js';
import {GlyphPlotLayer, layoutGlyphs, glyphResourceStats} from '../../external/autumnplot-gl-extensions/src/GlyphCollection.js';
import {toGlyphProfile} from '../domain/glyphProfiles.js';
import {syntheticGlyphRecords} from '../../prototypes/glyphs/synthetic.js';

const record = {id: 'a', coord: {lon: 0, lat: 0}, pressure_hpa: [1000, 900, 800, 700],
    temperature_c: [20, 10, 0, -10], dewpoint_c: [10, 0, -10, -20]};
const chartOptions = {width_px: 100, height_px: 200, pressure_range_hpa: [1000, 100], temperature_range_c: [-50, 50]};
const traceColors = vertices => {
    const counts = {temperature: 0, dewpoint: 0};
    for (let i = 0; i < vertices.length; i += 7) counts[vertices[i + 2] > 0.9 ? 'temperature' : 'dewpoint']++;
    return counts;
};

describe('Skew-T scientific coordinates and canonical adapter', () => {
    it('uses log pressure, Celsius bottom-axis positions, and a 30-degree screen skew', () => {
        expect(skewTPoint(0, 1000, chartOptions)).toEqual([50, 200]);
        const [x, y] = skewTPoint(0, Math.sqrt(1000 * 100), chartOptions);
        expect(y).toBeCloseTo(100); expect(x).toBeCloseTo(50 + 100 * Math.tan(Math.PI / 6));
        expect(skewTPoint(-50, 100, chartOptions)[1]).toBeCloseTo(0);
    });
    it('converts Pa/K without converting missing values to zero, retaining identity and metadata', () => {
        const p = toGlyphProfile({id: 'x', metadata: {member: 3}, pressure: [100000, 85000],
            temperature: [273.15, null], dewpoint: [NaN, 263.15], surface_pressure: 95000},
        {pressure_unit: 'Pa', temperature_unit: 'K'});
        expect(p.pressure_hpa).toEqual([1000, 850]); expect(p.temperature_c).toEqual([0, null]);
        expect(p.dewpoint_c).toEqual([null, -10]); expect(p.surface_pressure_hpa).toBe(950);
        expect(p.id).toBe('x'); expect(p.metadata.member).toBe(3);
        expect(() => toGlyphProfile({pressure: [0], temperature: [1], dewpoint: [2]})).toThrow('Pressure');
        expect(() => toGlyphProfile({pressure: [1], temperature: [], dewpoint: [2]})).toThrow('align');
        expect(() => toGlyphProfile({}, {temperature_unit: 'F'})).toThrow('units');
    });
    it('sorts aligned rows descending and keeps the first entire duplicate row', () => {
        expect(profileRows({pressure_hpa: [500, 1000, 500, 700], t: [null, 20, 5, 0], d: [-10, 10, -5, null]},
            'pressure_hpa', ['t', 'd'])).toEqual([
            {level: 1000, values: [20, 10]}, {level: 700, values: [0, null]}, {level: 500, values: [null, -10]},
        ]);
        expect(() => new SkewTGlyphs([{...record, pressure_hpa: [1000, -1, 800, 700]}])).toThrow('Invalid');
        expect(() => new SkewTGlyphs([{...record, dewpoint_c: []}])).toThrow('Aligned');
    });
    it('preserves independent trace gaps and masks below-ground levels without extrapolation', () => {
        const independent = new SkewTGlyphs([{...record, temperature_c: [20, null, 0, -10]}], chartOptions);
        expect(traceColors(independent.vertices)).toEqual({temperature: 6, dewpoint: 18});
        const terrain = new SkewTGlyphs([{...record, surface_pressure_hpa: 850}], chartOptions);
        expect(traceColors(terrain.vertices)).toEqual({temperature: 6, dewpoint: 6});
        const gap = new SkewTGlyphs([{...record, pressure_hpa: [1000, 700, 400, 100]}], chartOptions);
        expect(gap.vertices.length).toBe(0);
    });
    it('rejects invalid axis ranges, dimensions, and surface pressure', () => {
        for (const options of [{width_px: 0}, {pressure_range_hpa: [100, 1000]}, {temperature_range_c: [1, 1]}, {skew_angle_deg: 90}]) {
            expect(() => new SkewTGlyphs([], options)).toThrow();
        }
        expect(() => new SkewTGlyphs([{...record, surface_pressure_hpa: NaN}])).toThrow();
    });
});

describe('local clipping and other chart types', () => {
    it('clips crossing lines and rejects lines outside or with nonfinite endpoints', () => {
        expect(clipSegment([-5, 5], [15, 5], 10, 10)).toEqual([[0, 5], [10, 5]]);
        expect(clipSegment([-2, -3], [-1, -4], 10, 10)).toBeNull();
        expect(clipSegment([5, -5], [5, 15], 10, 10)).toEqual([[5, 0], [5, 10]]);
        expect(clipSegment([NaN, 1], [2, 3], 10, 10)).toBeNull();
    });
    it('requires vertical coordinates and matching height references, and preserves gaps', () => {
        const options = {coordinate: 'height', height_range_m: [0, 10000], height_reference: 'AGL', value_range: [0, 40],
            series: [{key: 'speed', label: 'Wind', units: 'm/s'}]};
        const p = {...record, height_m: [0, 1000, 2000, 3000], height_reference: 'AGL', speed: [10, null, 20, 30]};
        expect(new VerticalProfileGlyphs([p], options).vertices.length).toBe(42);
        expect(() => new VerticalProfileGlyphs([], {})).toThrow('coordinate');
        expect(() => new VerticalProfileGlyphs([p], {...options, height_reference: 'MSL'})).toThrow('match');
        expect(() => new VerticalProfileGlyphs([], {...options, height_reference: undefined})).toThrow('height_reference');
    });
    it('normalizes amounts safely, requires declared fractions to sum to one, and omits all-zero pies', () => {
        expect(pieFractions([2, 1, 1])).toEqual([0.5, 0.25, 0.25]);
        expect(pieFractions([Number.MAX_VALUE, Number.MAX_VALUE])).toEqual([0.5, 0.5]);
        expect(pieFractions([0, 0])).toBeNull();
        expect(pieFractions([0.3, 0.7], 'fractions')).toEqual([0.3, 0.7]);
        for (const values of [[-1, 2], [NaN, 1], [Infinity, 2], [null, 2]]) expect(() => pieFractions(values)).toThrow();
        expect(() => pieFractions([1, 1], 'fractions')).toThrow('sum');
        const pies = new PieGlyphs([{...record, values: [0, 0]}, {...record, id: 'b', values: [1, 3]}]);
        expect(pies.records.map(r => r.id)).toEqual(['b']);
        expect(pies.vertices.length).toBeGreaterThan(0);
    });
});

const layoutOptions = {width_px: 40, height_px: 60, minimum_spacing_px: 50, label_padding_px: 10};
function fakeMap(overrides = {}) {
    return {getCanvas: () => ({clientWidth: 400, clientHeight: 300}), getCenter: () => ({lng: 0}),
        getBounds: () => ({getWest: () => -180, getEast: () => 180}), getProjection: () => ({type: 'mercator'}),
        getRenderWorldCopies: () => false, project: ({lng, lat}) => ({x: 200 + lng * 3, y: 150 - lat}), ...overrides};
}
describe('geographic layout and ownership', () => {
    it('thins by stable identity, culls offscreen anchors and invalid coordinates, and reserves label room', () => {
        const records = [{id: 'b', coord: {lon: 0, lat: 0}}, {id: 'a', coord: {lon: 10, lat: 0}},
            {id: 'offscreen', coord: {lon: 150, lat: 0}}, {id: 'bad', coord: {lon: 0, lat: 95}}];
        expect(layoutGlyphs(records, fakeMap(), layoutOptions).map(p => p.record.id)).toEqual(['a']);
        expect(layoutGlyphs([...records].reverse(), fakeMap(), layoutOptions).map(p => p.record.id)).toEqual(['a']);
        expect(layoutGlyphs(records, fakeMap(), {...layoutOptions, minimum_spacing_px: 0})).toHaveLength(2);
    });
    it('wraps longitudes near the dateline and rejects occluded globe anchors', () => {
        const map = fakeMap({getCenter: () => ({lng: 180}), getBounds: () => ({getWest: () => 150, getEast: () => 210}),
            getRenderWorldCopies: () => true, project: ({lng}) => ({x: 200 + (lng - 180) * 5, y: 150})});
        expect(layoutGlyphs([{id: 'date', coord: {lon: -179, lat: 20}}], map, layoutOptions)[0].world).toBe(1);
        map.getProjection = () => ({type: 'globe'}); map.transform = {isLocationOccluded: () => true};
        expect(layoutGlyphs([record], map, layoutOptions)).toEqual([]);
    });
    it('retains each visible world copy at low zoom', () => {
        const map = fakeMap({getBounds: () => ({getWest: () => -540, getEast: () => 540}),
            getRenderWorldCopies: () => true, project: ({lng}) => ({x: 200 + lng / 3, y: 150})});
        expect(layoutGlyphs([record], map, {...layoutOptions, minimum_spacing_px: 0}).map(p => p.world)).toEqual([-1, 0, 1]);
    });
    it('requires stable unique identities and static layers release their component on removal', () => {
        expect(() => new SkewTGlyphs([record, record])).toThrow('unique');
        const component = {dispose: vi.fn()};
        new GlyphPlotLayer('glyphs', component).onRemove(); expect(component.dispose).toHaveBeenCalledOnce();
        expect(glyphResourceStats({})).toEqual({backgrounds: 0, references: 0, sharedBytes: 0});
    });
    it('shares immutable GPU backgrounds across frames and releases the last owner exactly once', async () => {
        const gl = Object.fromEntries(['createShader', 'createProgram', 'createBuffer', 'createVertexArray', 'createTexture']
            .map(key => [key, vi.fn(() => ({}))]));
        for (const name of ['shaderSource', 'compileShader', 'attachShader', 'linkProgram', 'bindBuffer', 'bufferData',
            'deleteShader', 'deleteProgram', 'deleteBuffer', 'deleteTexture', 'deleteVertexArray', 'drawArraysInstanced']) gl[name] = vi.fn();
        gl.getShaderParameter = gl.getProgramParameter = () => true;
        gl.getUniformLocation = () => ({});
        const map = {on: vi.fn(), off: vi.fn(), triggerRepaint: vi.fn()};
        const a = new SkewTGlyphs([record]), b = new SkewTGlyphs([record]);
        await a.onAdd(map, gl); await b.onAdd(map, gl);
        expect(glyphResourceStats(gl).references).toBe(2);
        expect(gl.createProgram).toHaveBeenCalledOnce();
        a.dispose(); a.dispose();
        expect(glyphResourceStats(gl).references).toBe(1);
        expect(gl.deleteProgram).not.toHaveBeenCalled();
        b.dispose();
        expect(glyphResourceStats(gl).backgrounds).toBe(0);
        expect(gl.deleteProgram).toHaveBeenCalledOnce();
        expect(gl.deleteBuffer).toHaveBeenCalledTimes(3); // shared axes + two trace buffers
        expect(gl.deleteTexture).toHaveBeenCalledTimes(2);
        expect(gl.deleteVertexArray).toHaveBeenCalledTimes(2);
    });
    it('generates deterministic aligned profiles and moves traces between synthetic frames', () => {
        const a = syntheticGlyphRecords(0, 120), b = syntheticGlyphRecords(1, 120);
        expect(a).toEqual(syntheticGlyphRecords(0, 120)); expect(a).toHaveLength(120);
        expect(a.map(r => r.id)).toEqual(b.map(r => r.id));
        expect(a[0].temperature_c).not.toEqual(b[0].temperature_c);
        expect(a.every(r => r.pressure_hpa.length === r.temperature_c.length && r.pressure_hpa.length === r.dewpoint_c.length)).toBe(true);
    });
});
