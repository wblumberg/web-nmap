import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => ({ lines: [], text: [], fills: [], thin: [] }));
vi.mock('../../external/autumnplot-gl-extensions/src/ThinLineCollection.js', () => ({
    ThinLineCollection: class {constructor(gl,lines,opts) {calls.thin.push({lines,opts});}},
}));

vi.mock('autumnplot-gl', () => {
    class FakeColor {
        constructor(rgba) { this.rgba = rgba; this.a = rgba[3]; }
        static fromHex(hex) {
            const parts = hex.slice(1).match(/.{2}/g).map(part => parseInt(part, 16) / 255);
            return new FakeColor([parts[0], parts[1], parts[2], parts[3] ?? 1]);
        }
        withOpacity(alpha) { return new FakeColor([...this.rgba.slice(0, 3), alpha]); }
        toRGBATuple() { return this.rgba; }
        toRGBAHex() { return '#' + this.rgba.map(value => Math.round(value * 255).toString(16).padStart(2, '0')).join(''); }
    }
    class FakeColorMap {
        constructor(levels, colors, options = {}) {
            Object.assign(this, { levels, colors, underflow_color: options.underflow_color ?? null, overflow_color: options.overflow_color ?? null });
        }
    }
    return { PlotComponent: class {}, Color: FakeColor, ColorMap: FakeColorMap };
});
vi.mock('autumnplot-gl/lib/Map.js', () => ({
    LngLat: class { constructor(lon, lat) { this.lon = lon; this.lat = lat; } toMercatorCoord() { return { x: this.lon, y: this.lat }; } },
}));
vi.mock('autumnplot-gl/lib/utils.js', () => ({ normalizeOptions: (options, defaults) => ({ ...defaults, ...options }) }));
vi.mock('autumnplot-gl/lib/PolylineCollection.js', () => ({
    PolylineCollection: { make: async (_gl, lines, opts) => { calls.lines.push({ lines, opts }); return {}; } },
}));
vi.mock('autumnplot-gl/lib/TextCollection.js', () => ({
    TextCollection: { make: async (_gl, text, url, opts) => { calls.text.push({ text, url, opts }); return {}; } },
}));
vi.mock('../../external/autumnplot-gl-extensions/src/PolygonCollection.js', () => ({
    PolygonCollection: class { constructor(_gl, vertices, opts) { calls.fills.push({ vertices: [...vertices], opts }); } },
}));

import { Color, ColorMap } from 'autumnplot-gl';
import { GeometryComponent, createSpaghettiPlot } from '../../external/autumnplot-gl-extensions/src/Geometry.js';

const map = { getStyle: () => ({ glyphs: '/font/{fontstack}/{range}.pbf' }), triggerRepaint: vi.fn() };

beforeEach(() => { calls.lines.length = 0; calls.text.length = 0; calls.fills.length = 0; calls.thin.length = 0; });

describe('geometry extension', () => {
    it('uses compact thin geometry for members while retaining wide mean lines', async () => {
        const features=createSpaghettiPlot([[[0,0],[1,1]]],{line_width:1,line_color:'#ff0000'});
        features.push(...createSpaghettiPlot([[[0,0],[2,2]]],{line_width:3,line_color:'#ff0000'}));
        await new GeometryComponent(features,{thin_lines:true}).onAdd(map,{});
        expect(calls.thin).toHaveLength(1);expect(calls.lines).toHaveLength(1);
        expect(calls.lines[0].opts.line_width).toBe(3);
    });
    it('renders packed lightning symbols with one GPU-colored text batch', async () => {
        const cmap = new ColorMap([0, 10], [Color.fromHex('#ff0000')]);
        const component = new GeometryComponent([{
            geometry: { type: 'PackedMultiPoint', coordinates: new Float32Array([-90, 30, -91, 31]) },
            text_codes: new Int8Array([-1, 1]), text_code_map: { '-1': '-', 1: '+' },
            data: new Float32Array([3, 5]), style: { text_cmap: cmap, text_halo: true },
        }]);
        await component.onAdd(map, {});
        expect(calls.text).toHaveLength(1);
        expect(calls.text[0].text).toEqual([
            { lon: -90, lat: 30, text: '-', min_zoom: 0, data_value: 3 },
            { lon: -91, lat: 31, text: '+', min_zoom: 0, data_value: 5 },
        ]);
        expect(calls.text[0].opts.cmap).toBe(cmap);
    });

    it('colors multiline vertices and outlines every polygon ring', async () => {
        const cmap = new ColorMap([0, 10], [Color.fromHex('#ff0000')]);
        const component = new GeometryComponent([
            { geometry: { type: 'MultiLineString', coordinates: [[[0, 0], [1, 1]], [[2, 2], [3, 3]]] }, data: [1, 2, 3, 4], style: { line_cmap: cmap, line_opacity: 0.5 } },
            { geometry: { type: 'Polygon', coordinates: [[[0, 0], [4, 0], [4, 4], [0, 4], [0, 0]], [[1, 1], [1, 2], [2, 2], [2, 1], [1, 1]]] }, style: { fill_color: '#ff0000', outline_color: '#00ff00' } },
        ]);
        await component.onAdd(map, {});
        const colored = calls.lines.find(call => call.opts.cmap);
        expect(colored.lines.map(line => line.data)).toEqual([[1, 2], [3, 4]]);
        expect(colored.opts.cmap.colors[0].a).toBeCloseTo(0.5);
        const outline = calls.lines.find(call => call.opts.color);
        expect(outline.lines).toHaveLength(2);
        const verts = calls.fills[0].vertices;
        let area = 0;
        for (let i = 0; i < verts.length; i += 6) {
            area += Math.abs((verts[i + 2] - verts[i]) * (verts[i + 5] - verts[i + 1])
                - (verts[i + 3] - verts[i + 1]) * (verts[i + 4] - verts[i])) / 2;
        }
        expect(area).toBe(15);
    });

    it('samples tracks and polygon holes and creates spaghetti members', () => {
        const lines = createSpaghettiPlot([[[0, 0], [2, 0]], [[0, 1], [2, 1]]], { line_color: '#ff0000' });
        const polygon = { geometry: { type: 'Polygon', coordinates: [[[0, 0], [4, 0], [4, 4], [0, 4]], [[1, 1], [3, 1], [3, 3], [1, 3]]] } };
        const component = new GeometryComponent([...lines, polygon]);
        expect(component.queryPoint(1, 0)).toContain(lines[0]);
        expect(component.queryPoint(2, 2)).not.toContain(polygon);
        expect(component.queryPoint(0.5, 2)).toContain(polygon);
    });

    it('draws and samples compact spaghetti paths through the same geometry helper', async () => {
        const coordinates = new Float64Array([-100,35,-99,36,-98,37]);
        const features = createSpaghettiPlot([coordinates],{line_color:'#ff0000'});
        const component = new GeometryComponent(features);
        await component.onAdd(map,{});
        expect(features[0].geometry.type).toBe('PackedLineString');
        expect(features[0].geometry.coordinates).toBe(coordinates);
        expect(calls.lines[0].lines[0].vertices).toEqual([[-100,35],[-99,36],[-98,37]]);
        expect(component.queryPoint(-99,36)).toContain(features[0]);
    });
});
