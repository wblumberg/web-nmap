import {describe, expect, it, vi} from 'vitest';

vi.mock('autumnplot-gl', () => ({
    ColorMap: class {constructor(levels, colors) {
        if (levels.length !== colors.length+1) throw Error('Invalid color map');
    }},
    PlotLayer: class {constructor(id, component) {Object.assign(this, {id, component});}},
    makeColorBar: (cmap, options) => ({cmap, options}),
}));
vi.mock('autumnplot-gl-extensions', () => ({GeometryComponent: class {
    constructor(features) {this.features = features;}
    queryPoint() {return this.features;}
}}));

import products from '../domain/dataProducts/atcf.js';
import {cycloneFrameRequest} from '../domain/cycloneTracks.js';
import {trackChoices} from '../views/panels/cycloneTrackFilters.js';

const point = (fhr, wind = 40) => ({type:'Feature',geometry:{type:'Point',coordinates:[170+fhr/6,-10]},
    properties:{storm_id:'SP06',model:'AC00',cycle_time:'2026-12-05T00:00:00Z',
        valid_time:`2026-12-05T${String(fhr).padStart(2,'0')}:00:00Z`,fhr,max_wind_kt:wind,min_pressure_mb:995}});
const track = {type:'Feature',geometry:{type:'LineString',coordinates:[[170,-10],[171,-10]]},
    properties:{...point(0).properties, wind_kt_array:[40,null], forecast_points:[
        {...point(0).properties,coordinates:[170,-10]}, {...point(6,null).properties,coordinates:[171,-10]}]}};

describe('ATCF full tracks and forecast points', () => {
    it('shares the existing framework with both sources and includes the GEFS control', () => {
        for (const id of ['atcf_tracks_all_models','atcf_tracks_gefs','atcf_tracks_intensity','atcf_tracks_ensemble_means',
            'atcf_points_f024','atcf_points_ensemble_members']) {
            expect(products[id].available_for).toEqual(['ATCF_TRACKS','ENSEMBLE_TRACKER']);
            expect(products[id].group).toBe('cyclone_tracks');
        }
        expect(products.atcf_tracks_gefs.default_query_params).toEqual({family:'gefs',members_only:true});
        expect(products.atcf_tracks_all_models.frame_mode).toBe('cycle');
        expect(products.atcf_points_f024.frame_mode).toBe('fhr');
    });
    it('renders complete tracks and samples actual forecast points, preserving missing intensity', () => {
        const output = products.atcf_tracks_intensity.make_layers({_all:{type:'FeatureCollection',features:[track]}});
        const line = output.layers[0].component.features.find(f => f.geometry.type === 'LineString');
        expect(line.data).toBeUndefined();
        expect(line.style.line_color).toBe('#cbd5e1');
        expect(output.colorbar[0].options.label).toContain('kt');
        const sample = output.sampler(171,-10).Cyclone;
        expect(sample).toContain('F006');
        expect(sample).toContain('Valid 2026-12-05T06:00:00Z');
        expect(sample).not.toContain('40 kt');
    });
    it('renders single-hour points with working labels, unknown winds and sampling metadata', () => {
        const output = products.atcf_points_f024.make_layers({_all:{features:[point(6,null)]}});
        expect(output.layers[0].component.features).toHaveLength(2);
        expect(output.layers[0].component.features[0].style.text_color).toBe('#cbd5e1');
        expect(output.layers[0].component.features[1].text).toContain('AC00 F006');
        expect(output.sampler(171,-10).Cyclone).toContain('995 mb');
    });
    it('keeps one-position tracks visible and handles empty frames', () => {
        const output = products.atcf_tracks_all_models.make_layers({_all:{features:[point(0)]}});
        expect(output.layers[0].component.features.some(f=>f.geometry.type==='Point')).toBe(true);
        expect(products.atcf_points_f024.make_layers({_all:{features:[]}}).layers[0].component.features).toEqual([]);
    });
    it('uses initialization cycles for full tracks and selected-cycle leads for forecast points', () => {
        const cycle = new Date('2026-12-05T00:00:00Z'), frame = new Date('2026-12-05T06:00:00Z');
        expect(cycloneFrameRequest('cycle',frame,cycle,'cycle')).toEqual({cycle:'2026120506'});
        expect(cycloneFrameRequest('cycle',frame,cycle,'fhr')).toEqual({cycle:'2026120500'});
        expect(cycloneFrameRequest('fhr',frame,cycle,'fhr')).toEqual({cycle:'2026120500',fhr:6});
        expect(cycloneFrameRequest('fhr',new Date(frame.getTime()+60000),cycle,'fhr')).toBeNull();
    });
    it('offers only observed storm/model/member combinations', () => {
        expect(trackChoices(null,{},'storm_uid')).toEqual([]);
        expect(trackChoices(null,{},'family')).toEqual([]);
        const inventory = {tracks:[
            {basin:'SP',storm_uid:'SP06',model:'AC00',family:'gefs',role:'control'},
            {basin:'SP',storm_uid:'SP06',model:'AP01',family:'gefs',role:'perturbed'},
            {basin:'SI',storm_uid:'SI05',model:'A000',family:'aigefs',role:'control'},
        ],models:[{id:'AC00',label:'GEFS control'}]};
        expect(trackChoices(inventory,{family:'gefs'},'model').map(o=>o.id)).toEqual(['AC00','AP01']);
        expect(trackChoices(inventory,{basin:'SP'},'storm_uid').map(o=>o.id)).toEqual(['SP06']);
        expect(trackChoices(inventory,{family:'gefs',role:'control'},'model')).toEqual([{id:'AC00',label:'GEFS control'}]);
    });
});
