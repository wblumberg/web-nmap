import {describe, expect, it} from 'vitest';
import {localForecastProgress} from '../domain/localForecastProgress.js';

describe('local forecast progress', () => {
    it('reports the local available and expected hours', () => {
        expect(localForecastProgress({available: 2, expected: 3})).toEqual({
            available: 2, expected: 3, percent: 67,
        });
        expect(localForecastProgress({available: 0, expected: 84}).percent).toBe(0);
    });

    it('does not present malformed or unavailable inventory as progress', () => {
        for (const value of [null, {}, {available: 3, expected: 2},
            {available: -1, expected: 2}, {available: 1, expected: 0},
            {available: 0.5, expected: 2}]) {
            expect(localForecastProgress(value)).toBeNull();
        }
    });
});
