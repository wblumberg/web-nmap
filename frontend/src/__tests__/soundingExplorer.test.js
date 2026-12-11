import {describe, expect, it, vi} from 'vitest';

vi.mock('autumnplot-gl', () => ({}));

import {haversineKm, SoundingExplorer} from '../views/panels/soundingExplorer.js';

describe('Stage 1 Sounding Explorer', () => {
    it('calculates station distance for nearest-profile selection', () => {
        expect(haversineKm({lat: 35.22, lon: -97.46}, {lat: 35.22, lon: -97.46})).toBe(0);
        expect(haversineKm({lat: 35, lon: -97}, {lat: 36, lon: -97})).toBeCloseTo(111.2, 0);
    });

    it('exports a singleton controller with lifecycle methods', () => {
        expect(typeof SoundingExplorer.init).toBe('function');
        expect(typeof SoundingExplorer.open).toBe('function');
        expect(typeof SoundingExplorer.close).toBe('function');
        expect(typeof SoundingExplorer.dispose).toBe('function');
    });
});
