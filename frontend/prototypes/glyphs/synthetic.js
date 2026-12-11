import {toGlyphProfile} from '../../src/domain/glyphProfiles.js';

const stations = [
    ['Seattle', -122.33, 47.61], ['Portland', -122.68, 45.52], ['Boise', -116.2, 43.62],
    ['Reno', -119.81, 39.53], ['Salt Lake', -111.89, 40.76], ['Flagstaff', -111.65, 35.2],
    ['Denver', -104.99, 39.74], ['Billings', -108.5, 45.78], ['Bismarck', -100.78, 46.81],
    ['Omaha', -95.94, 41.26], ['Norman', -97.44, 35.22], ['Dallas', -96.8, 32.78],
    ['Houston', -95.37, 29.76], ['Minneapolis', -93.27, 44.98], ['Chicago', -87.63, 41.88],
    ['Memphis', -90.05, 35.15], ['Atlanta', -84.39, 33.75], ['Miami', -80.19, 25.76],
    ['Raleigh', -78.64, 35.78], ['Washington', -77.04, 38.91], ['New York', -74.01, 40.71],
    ['Boston', -71.06, 42.36], ['Burlington', -73.21, 44.48], ['Bangor', -68.77, 44.8],
];

/** Analytic examples only: moist column, elevated inversion, dry column,
 * independent missing traces, and high-terrain below-ground masking.
 */
export function syntheticGlyphRecords(frame = 0, count = 24) {
    return Array.from({length: count}, (_, index) => {
        const base = stations[index % stations.length];
        const kind = index % 5, phase = frame * Math.PI / 6;
        const pressure = Array.from({length: 37}, (_, level) => 1000 - level * 25);
        const height = pressure.map(p => 8000 * Math.log(1000 / p));
        const surfacePressure = kind === 4 ? 800 : 1012;
        const temperature = height.map((z, level) => 28 - z * 0.0066 + 2 * Math.sin(phase + index / 3 + z / 2500)
            + (kind === 1 ? 9 * Math.exp(-(((level - 8) / 2) ** 2)) : 0));
        const dewpoint = temperature.map((t, level) => t - (kind === 0 ? 2 : kind === 2 ? 22 : 9)
            - 3 * (1 + Math.sin(level / 4 + phase)));
        if (kind === 3) {temperature[9] = null; temperature[10] = null; dewpoint[20] = null; dewpoint[21] = null;}
        const extra = Math.floor(index / stations.length);
        const record = toGlyphProfile({id: `synthetic-${String(index).padStart(5, '0')}`,
            name: extra ? `Lattice ${index + 1}` : base[0],
            coord: extra ? {lon: -124 + ((index * 0.61803398875) % 1) * 56, lat: 26 + ((index * 0.41421356237) % 1) * 22}
                : {lon: base[1], lat: base[2]},
            pressure: pressure.map(p => p * 100), temperature: temperature.map(t => t === null ? null : t + 273.15),
            dewpoint: dewpoint.map(t => t === null ? null : t + 273.15), surface_pressure: surfacePressure * 100,
            metadata: {source: 'Synthetic analytic profiles', valid_time: new Date(Date.UTC(2026, 11, 10, frame)).toISOString(),
                cycle: '2026-12-10T00:00:00Z', forecast_hour: frame, member: 'synthetic-01',
                scenario: ['Moist column', 'Elevated inversion', 'Dry column', 'Independent trace gaps', 'High terrain: 800 hPa surface'][kind]},
        }, {pressure_unit: 'Pa', temperature_unit: 'K'});
        return {...record, height_m: height, height_reference: 'AGL',
            speed_ms: height.map(z => 5 + 0.003 * z + 6 * Math.sin(z / 3000 + phase + index / 3)),
            values: [2 + Math.sin(phase + index), 2 + Math.cos(phase + index / 2), 1.5 + Math.sin(phase - index / 3), 1]};
    });
}
