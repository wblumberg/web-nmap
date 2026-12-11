import { describe, expect, it, vi } from 'vitest';

vi.mock('../services/lightningAgeWorkerClient.js', () => ({
    fetchLightningAgeFrameInWorker: vi.fn(),
    fetchLightningAgeFramesInWorker: vi.fn(),
}));

import { fetchLivePointFrame } from '../services/livePointFrame.js';
import { fetchLightningAgeFrameInWorker } from '../services/lightningAgeWorkerClient.js';

describe('live point frame reconstruction', () => {
    it('uses a paginated raw range and retains 45-60 minute lightning strikes', async () => {
        const center = new Date('2026-08-13T12:00:00Z');
        const strike = minutes => ({
            coord: {lon: -97, lat: 35},
            valid_time: new Date(center.getTime() - minutes * 60_000).toISOString(),
            data: {polarity: '-'},
        });

        const fetchRange = vi.fn().mockResolvedValue({
            obs_json: [strike(2), strike(50), strike(61)],
            meta: {
                binflag: 'true', before_minutes: '60', after_minutes: '0', return_age: 'true',
            },
        });

        const result = await fetchLivePointFrame({
            sourceId: 'LIGHTNING',
            frameKey: '20260813_1200',
            centerTime: center,
            dataKeys: ['age_minutes', 'polarity'],
            pointPolicy: {binflag: true, before_minutes: 60, after_minutes: 0, return_age: true},
            productSuite: {
                point_range_page_size: 100000,
                point_range_paginate: true,
                cache_live_point_ranges: false,
            },
            queryParams: {},
            fetchRange,
        });

        expect(fetchRange).toHaveBeenCalledWith(
            'LIGHTNING',
            ['age_minutes', 'polarity'],
            new Date('2026-08-13T11:00:00Z'),
            center,
            expect.objectContaining({limit: 100000, paginate: true, cache: false}),
        );
        expect(result.data.obs_json).toHaveLength(2);
        expect([...result.data.obs_time_ms]).toEqual([
            center.getTime() - 50 * 60_000,
            center.getTime() - 2 * 60_000,
        ]);
    });

    it('requests the entire last lightning minute on fallback', async () => {
        const fetchRange = vi.fn().mockResolvedValue({
            obs_json: [{coord: {lon: -97, lat: 35},
                valid_time_ms: Date.parse('2026-11-11T20:06:00Z'),
                data: {polarity: '-'}}],
            meta: {binflag: 'true', before_minutes: '60', return_age: 'true'},
        });
        const result = await fetchLivePointFrame({
            sourceId: 'LIGHTNING', frameKey: '20261111_2006',
            centerTime: new Date('2026-11-11T20:06:00Z'),
            dataKeys: ['polarity'],
            pointPolicy: {binflag: true, before_minutes: 60, return_age: true},
            productSuite: {point_range_minute_resolution: true},
            queryParams: {}, fetchRange,
        });
        expect(fetchRange.mock.calls[0][3]).toBe('2026-11-11T20:06:59.999999Z');
        expect(result.data.obs_json).toHaveLength(1);
    });

    it('passes the complete last minute to the live lightning worker', async () => {
        fetchLightningAgeFrameInWorker.mockResolvedValue({data: {lightning_columns: {}}});
        await fetchLivePointFrame({
            sourceId: 'LIGHTNING', frameKey: '20261111_2006',
            centerTime: new Date('2026-11-11T20:06:00Z'),
            dataKeys: ['polarity'],
            pointPolicy: {binflag: true, before_minutes: 60},
            productSuite: {point_range_minute_resolution: true, live_point_worker: 'lightning-age'},
            queryParams: {}, fetchRange: vi.fn(),
        });
        expect(fetchLightningAgeFrameInWorker).toHaveBeenLastCalledWith(expect.objectContaining({
            startIso: '2026-11-11T19:06:00.000Z',
            endIso: '2026-11-11T20:06:59.999999Z',
        }));
    });
});
