import { describe, expect, it, vi } from 'vitest';

vi.mock('../config/colormaps.js', () => ({ default: {} }));
vi.mock('autumnplot-gl', () => ({
    colormaps: {},
    ColorMap: class {},
    PlotLayer: class { constructor(id, field) { this.id = id; this.field = field; } },
    makeColorBar: () => ({}),
}));
vi.mock('autumnplot-gl-extensions', () => ({
    GeometryComponent: class { constructor(features) { this.features = features; } },
    MultiPlotLayer: class {
        constructor(id) { this.id = id; this.fields = {}; }
        addField(field, key) { this.fields[key] = field; }
        setActiveKey(key) { this.activeKey = key; }
    },
    ScatterometerTimeSeriesLayer: class {},
    TemporalScatterometerLayer: class {},
}));

import pointProducts from '../domain/dataProducts/point.js';
import { buildStaticLayers, buildMultiLayers } from '../domain/layerBuilder.js';
import { clearDiagnosticEvents, getDiagnosticEvents } from '../services/mapDiagnostics.js';
import * as apgl from 'autumnplot-gl';

vi.stubGlobal('apgl', apgl);

describe('lightning product range loading', () => {
    it('paginates long strike-by-age loops so early frames keep their lookback window', () => {
        const product = pointProducts.strikes_by_age;

        expect(product.point_range_paginate).toBe(true);
        expect(product.point_range_page_size).toBe(100000);
        expect(product.point_range_minute_resolution).toBe(true);
    });

    it('recognizes packed lightning frames without reporting missing source fields', () => {
        clearDiagnosticEvents();
        const data = {lightning_columns: {
            coordinates: new Float32Array([-97, 35]),
            ages: new Float32Array([5]),
            polarityCodes: new Int8Array([-1]),
        }};
        const result = buildStaticLayers(pointProducts.strikes_by_age, data, null, 'lightning');
        expect(result.layers[0].field.features[0].text_codes[0]).toBe(-1);
        expect(result.layers[0].field.features[0].data[0]).toBe(5);
        expect(getDiagnosticEvents().filter(event => event.type === 'data-keys-missing')).toHaveLength(0);
    });

    it('recognizes frame-derived age and current-derived polarity in raw frames', () => {
        clearDiagnosticEvents();
        const reference = Date.parse('2026-11-11T20:10:00Z');
        const data = {
            age_reference_ms: reference,
            obs_time_ms: new Float64Array([reference - 120000]),
            obs_json: [{coord: {lon: -97, lat: 35}, data: {peak_current: -7}}],
        };
        const result = buildStaticLayers(pointProducts.strikes_by_age, data, null, 'lightning');
        const feature = result.layers[0].field.features[0];
        expect(feature.data).toEqual([2]);
        expect(feature.text).toEqual(['-']);
        expect(getDiagnosticEvents().filter(event => event.type === 'data-keys-missing')).toHaveLength(0);
    });

    it('still reports genuinely absent lightning inputs', () => {
        clearDiagnosticEvents();
        buildStaticLayers(pointProducts.strikes_by_age, {
            obs_json: [{coord: {lon: -97, lat: 35}, data: {}}],
        }, null, 'lightning');
        expect(getDiagnosticEvents()).toContainEqual(expect.objectContaining({
            type: 'data-keys-missing',
            missingDataKeys: ['age_minutes', 'peak_current', 'polarity'],
        }));
    });

    it('does not hide missing packed polarity or age columns', () => {
        clearDiagnosticEvents();
        buildStaticLayers(pointProducts.strikes_by_age, {
            lightning_columns: {coordinates: new Float32Array([-97, 35])},
        }, null, 'lightning');
        expect(getDiagnosticEvents()).toContainEqual(expect.objectContaining({
            type: 'data-keys-missing',
            missingDataKeys: ['age_minutes', 'peak_current', 'polarity'],
        }));
    });

    it('supports empty packed frames without false warnings', () => {
        clearDiagnosticEvents();
        buildStaticLayers(pointProducts.strikes_by_age, {lightning_columns: {
            coordinates: new Float32Array(0),
            ages: new Float32Array(0),
            polarityCodes: new Int8Array(0),
        }}, null, 'lightning');
        expect(getDiagnosticEvents().filter(event => event.type === 'data-keys-missing')).toHaveLength(0);
    });

    it('handles packed frames through the multi-frame layer builder', () => {
        clearDiagnosticEvents();
        const frame = age => ({lightning_columns: {
            coordinates: new Float32Array([-97, 35]),
            ages: new Float32Array([age]),
            polarityCodes: new Int8Array([-1]),
        }});
        const result = buildMultiLayers(pointProducts.strikes_by_age,
            {first: frame(5), second: frame(10)}, null, ['first', 'second'], 'lightning');
        expect(Object.keys(result.layers[0].fields)).toEqual(['first', 'second']);
        expect(getDiagnosticEvents().filter(event => event.type === 'data-keys-missing')).toHaveLength(0);
    });
});
