import {describe, expect, it, vi} from 'vitest';
import {interpolateProfileWind, normalizeProfileAltitudeKm, windFromUV, MS_TO_KT} from '../domain/vadWinds.js';
import profiles from './fixtures/vad/southeast-20261201.json';

vi.mock('autumnplot-gl', () => ({
    UnstructuredGrid: class {constructor(coords) {this.coords = coords;}},
    RawObsField: class {constructor(grid, data) {Object.assign(this, {grid, data});}},
    StationPlot: class {constructor(field) {this.field = field;}},
    PlotLayer: class {constructor(id, field) {Object.assign(this, {id, field});}},
    RawProfileField: class {constructor(grid, profiles) {Object.assign(this, {grid, profiles});}},
    ColorMap: class {}, Hodographs: class {constructor(field) {this.field = field;}},
}));
import products from '../domain/dataProducts/vad.js';

const vars = (z, u, v, units = 'km') => ({altitude: {values: z, units},
    u_wind: {values: u, units: 'm/s'}, v_wind: {values: v, units: 'm/s'}});
const obs = row => ({coord: {lon: -84, lat: 33}, data: {station_id: row.station_id,
    station_elevation_m: row.station_elevation_m, profile_id: row.profile_id,
    revision: row.revision, profile: {variables: row.variables}}});
function plot(row, level) {
    return products[`vad_profile_barbs_${level}km`].make_layers({obs_json: [obs(row)]}).layers[0].field.field.data[0];
}

describe('VAD component interpolation', () => {
    it('requires bracketing levels instead of copying low-level winds to 3 or 6 km', () => {
        const p = vars([0.5, 1.5, 2.5], [0, 2, 3], [-10, -12, -15]);
        for (const target of [0, 3, 6]) expect(interpolateProfileWind(p, target)).toEqual([null, null]);
        expect(interpolateProfileWind(p, 2.5)).toEqual([3, -15]);
        expect(interpolateProfileWind(vars([3], [5], [10]), 3)).toEqual([5, 10]);
    });
    it('interpolates U/V across north without averaging directions through south', () => {
        const p = vars([2.5, 3.5], [1, -1], [-10, -10]);
        expect(interpolateProfileWind(p, 3)).toEqual([0, -10]);
        expect(windFromUV(...interpolateProfileWind(p, 3))).toEqual([10 * MS_TO_KT, 0]);
    });
    it('keeps height and wind arrays aligned across nulls and invalid components', () => {
        const p = vars([2.5, null, 3.5], [10, 999, 20], [2, -999, 4]);
        expect(interpolateProfileWind(p, 3)).toEqual([15, 3]);
        expect(interpolateProfileWind(vars([2.5, 3, 3.5], [10, -9999, 20], [2, -9999, 4]), 3)).toEqual([15, 3]);
    });
    it('uses declared height units and refuses unknown units', () => {
        expect(normalizeProfileAltitudeKm({units: 'm', values: [10, null, 50]})).toEqual([0.01, null, 0.05]);
        expect(interpolateProfileWind(vars([2500, 3500], [10, 20], [2, 4], 'm'), 3)).toEqual([15, 3]);
        expect(normalizeProfileAltitudeKm({units: 'ft', values: [10000]})[0]).toBeCloseTo(3.048, 12);
        expect(interpolateProfileWind(vars([2.5, 3.5], [10, 20], [2, 4], 'unknown'), 3)).toEqual([null, null]);
    });
    it('rejects broad unsupported gaps but retains exact observed winds', () => {
        const p = vars([0.5, 4, 6], [-10, 10, 20], [-10, 5, 10]);
        expect(interpolateProfileWind(p, 3)).toEqual([null, null]);
        expect(interpolateProfileWind(p, 6)).toEqual([20, 10]);
    });
    it('sorts paired levels and handles duplicate heights without division by zero', () => {
        const p = vars([3.5, 2.5, 2.5], [20, 10, 10], [4, 2, 2]);
        expect(interpolateProfileWind(p, 3)).toEqual([15, 3]);
        expect(interpolateProfileWind(p, 2.5)).toEqual([10, 2]);
    });
});

describe('real southeastern VAD profiles and product barbs', () => {
    it('does not plot Atlanta/Macon low-level northerlies at 3 or 6 km', () => {
        for (const id of ['FFC', 'JGX']) {
            const p = profiles.find(row => row.station_id === id);
            expect(p.variables.v_wind.values.at(-1)).toBeLessThan(0);
            expect(plot(p, 3).wind).toEqual([null, null]);
            expect(plot(p, 6).wind).toEqual([null, null]);
        }
    });
    it('retains bracketed Jacksonville 3-km winds and Melbourne 3/6-km winds', () => {
        for (const [id, level] of [['JAX', 3], ['MLB', 3], ['MLB', 6]]) {
            const p = profiles.find(row => row.station_id === id);
            const [speed, direction] = plot(p, level).wind;
            expect(speed).toBeGreaterThan(0);
            expect(direction).toBeGreaterThan(180);
            expect(direction).toBeLessThan(270);
            // StationPlot converts [speed kt, direction from] back to components.
            const components = interpolateProfileWind(p.variables, level + p.station_elevation_m / 1000);
            expect(-speed * Math.sin(direction * Math.PI / 180) / MS_TO_KT).toBeCloseTo(components[0], 8);
            expect(-speed * Math.cos(direction * Math.PI / 180) / MS_TO_KT).toBeCloseTo(components[1], 8);
        }
        expect(plot(profiles.find(row => row.station_id === 'JAX'), 6).wind).toEqual([null, null]);
    });
    it('does not interpolate Miami 3-km winds across a 3.4-km hole', () => {
        const p = profiles.find(row => row.station_id === 'AMX');
        expect(plot(p, 3).wind).toEqual([null, null]);
        expect(plot(p, 6).wind[0]).toBeGreaterThan(0);
    });
    it('uses station elevation for AGL levels and does not invent missing elevation', () => {
        const p = {station_id: 'TEST', station_elevation_m: 500,
            variables: vars([3, 4], [10, 20], [2, 4])};
        expect(plot(p, 3).wind).toEqual(windFromUV(15, 3));
        expect(plot({...p, station_elevation_m: null}, 3).wind).toEqual([null, null]);
    });
    it('preserves height/component pairing in hodographs with missing heights', () => {
        const p = {station_id: 'TEST', variables: vars([1, null, 3], [10, 999, 20], [2, -999, 4])};
        const field = products.vad_profile_hodographs.make_layers({obs_json: [obs(p)]}).layers[0].field.field;
        expect([...field.profiles[0].z]).toEqual([1, 3]);
        expect([...field.profiles[0].u]).toEqual([Math.fround(10 * MS_TO_KT), Math.fround(20 * MS_TO_KT)]);
    });
    it('retains all valid hodograph levels without the 30-level preview truncation', () => {
        const z = Array.from({length: 31}, (_, i) => i + 1);
        const u = z.map(i => i);
        const v = z.map(i => -i);
        const p = {station_id: 'TEST', variables: vars(z, u, v)};
        const field = products.vad_profile_hodographs.make_layers({obs_json: [obs(p)]}).layers[0].field.field;
        expect(field.profiles[0].z).toHaveLength(31);
        expect(field.profiles[0].u).toHaveLength(31);
    });
    it('retains exact profile and revision identity in prepared hodographs', () => {
        const p = {station_id: 'TEST', profile_id: 'profile-123', revision: 'revision-456', variables: vars([1, 2], [10, 20], [2, 4])};
        const field = products.vad_profile_hodographs.make_layers({obs_json: [obs(p)]}).layers[0].field.field;
        expect(field.profiles[0].station_id).toBe('TEST');
        expect(field.profiles[0].profile_id).toBe('profile-123');
        expect(field.profiles[0].revision).toBe('revision-456');
    });
});
