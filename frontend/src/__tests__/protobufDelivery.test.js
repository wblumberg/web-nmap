import {afterEach, describe, expect, it, vi} from 'vitest';
import fixture from './fixtures/protobuf-grid.json';
import {decodeGridResponse} from '../services/decoding/protobufGrid.js';

vi.mock('autumnplot-gl', () => ({RawScalarField: class {
    constructor(grid, data) {this.grid = grid; this.data = data;}
}}));
vi.mock('../domain/gridFactory.js', () => ({makeApglGrid: vi.fn(info => ({...info}))}));
import {fetchAnalysisFieldsAuto, fetchForecastFieldsAuto, invalidateSourceCache, getCacheStats} from '../services/api/dataClient.js';

const bytes = () => Uint8Array.from(Buffer.from(fixture.base64, 'base64'));
afterEach(() => {vi.unstubAllGlobals(); invalidateSourceCache('TEST');});
describe('Python protobuf delivered to the browser', () => {
    it('preserves grid, cycle, forecast hour, scale, and missing values', () => {
        const decoded = decodeGridResponse(bytes().buffer);
        expect(decoded).toMatchObject({key: '2026120300_f006', cycle: '2026120300', fhr: 6, sourceId: 'TEST',
            gridInfo: {ni: 2, nj: 2, lon_min: -100, lat_min: 35}});
        expect(decoded.fields.pressure.rawData).toEqual(new Int16Array([1000,-32768,1013,0]));
        expect(decoded.fields.pressure.scale_factor).toBe(100);
        expect(decoded.fields.temperature.rawData[1]).toBeNaN();
    });
    it.each(['analysis', 'forecast'])('requests binary %s data and restores pressure without float16 overflow', async mode => {
        vi.stubGlobal('window', {location: {origin: 'http://localhost'}});
        const fetch = vi.fn(async () => new Response(bytes(), {headers: {'content-type': 'application/x-protobuf'}}));
        vi.stubGlobal('fetch', fetch);
        const result = mode === 'analysis'
            ? await fetchAnalysisFieldsAuto('TEST', ['pressure','temperature'], '20261203_0000', null, {})
            : await fetchForecastFieldsAuto('TEST', ['pressure','temperature'], '2026120300', 6, null, {});
        expect(fetch.mock.calls[0][1].headers.Accept).toBe('application/x-protobuf');
        expect(fetch.mock.calls[0][0]).toContain(`/gridded/TEST/${mode === 'analysis' ? 'field' : 'forecast'}?`);
        expect(result.fields.pressure.data).toEqual(new Float32Array([100000, NaN, 101300, 0]));
        expect(result.fields.temperature.data).toEqual(new Float32Array([270, NaN, 290, 300]));
        expect(getCacheStats()).toMatchObject({entries: 1, bytes: 32});
    });
});
