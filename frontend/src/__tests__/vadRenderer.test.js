import {afterAll, describe, expect, it, vi} from 'vitest';
// The plotting package starts a worker at import; these tests only exercise its
// real observation-to-barb-vector conversion, which does not use the worker.
vi.hoisted(() => vi.stubGlobal('Worker', class {
    postMessage() {} addEventListener() {} removeEventListener() {} terminate() {}
}));
afterAll(() => vi.unstubAllGlobals());
import products from '../domain/dataProducts/vad.js';
import {interpolateProfileWind, MS_TO_KT} from '../domain/vadWinds.js';
import profiles from './fixtures/vad/southeast-20261201.json';

describe('VAD inputs to the installed station barb renderer', () => {
    for (const level of [3, 6]) {
        it(`omits unsupported ${level}-km barbs while preserving observed wind direction`, () => {
            const obs_json = profiles.filter(row => ['FFC', 'MLB'].includes(row.station_id)).map(row => ({
                coord: {lon: row.station_id === 'FFC' ? -84.566 : -80.654, lat: row.station_id === 'FFC' ? 33.363 : 28.113},
                data: {station_id: row.station_id, station_elevation_m: row.station_elevation_m,
                    profile: {variables: row.variables}},
            }));
            const built = products[`vad_profile_barbs_${level}km`].make_layers({obs_json});
            const observations = built.layers[0].field.field;
            const rendered = observations.getVector('wind');
            const atlanta = observations.data.findIndex(row => row.station_id === 'FFC');
            const melbourne = observations.data.findIndex(row => row.station_id === 'MLB');
            expect(Number.isNaN(rendered.u.data[atlanta])).toBe(true);
            expect(Number.isNaN(rendered.v.data[atlanta])).toBe(true);
            const profile = profiles.find(row => row.station_id === 'MLB');
            const [u, v] = interpolateProfileWind(profile.variables, level + profile.station_elevation_m / 1000);
            expect(Math.abs(rendered.u.data[melbourne] - u * MS_TO_KT)).toBeLessThan(0.04);
            expect(Math.abs(rendered.v.data[melbourne] - v * MS_TO_KT)).toBeLessThan(0.04);
        });
    }
});
