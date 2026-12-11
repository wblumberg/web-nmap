import {describe, expect, it, vi} from 'vitest';
import {componentPipelineOptions, runComponentFramePipeline} from '../services/componentFramePipeline.js';

const deferred = () => {
    let resolve;
    const promise = new Promise(done => {resolve = done;});
    return {promise, resolve};
};

describe('component scheduling across frames', () => {
    it('starts later datasets while earlier downloads and components wait, with ordered bounded publication', async () => {
        const temperature = deferred(), height = deferred();
        const fetched = [], prepared = [], published = [];
        let fetching = 0, peak = 0;
        const components = [
            {id: 'height', dataKeys: ['h']}, {id: 'temperature', dataKeys: ['t']},
            {id: 'shading', dataKeys: ['u', 'v']}, {id: 'barbs', dataKeys: ['u', 'v']},
        ];
        const run = runComponentFramePipeline({frames: [0, 1, 2, 3], components, maxFrames: 3, fetchConcurrency: 2,
            async fetchField(frame, name) {
                fetched.push(`${frame}:${name}`);
                peak = Math.max(peak, ++fetching);
                if (frame === 0 && name === 't') await temperature.promise;
                fetching--;
                return `${frame}:${name}`;
            },
            async prepareComponent(frame, component, fields) {
                expect(component.dataKeys.every(name => fields[name] === `${frame}:${name}`)).toBe(true);
                prepared.push(`${frame}:${component.id}`);
                if (frame === 0 && component.id === 'height') await height.promise;
            },
            publishFrame: frame => published.push(frame),
        });
        await vi.waitFor(() => expect(prepared).toContain('2:height'));
        expect(prepared).not.toContain('0:temperature');
        expect(prepared).toContain('0:barbs');
        expect(published).toEqual([]);
        expect(fetched.some(key => key.startsWith('3:'))).toBe(false);
        expect(peak).toBe(2);
        height.resolve(); temperature.resolve();
        await run;
        expect(published).toEqual([0, 1, 2, 3]);
        expect(new Set(fetched).size).toBe(16);
        expect(fetched).toHaveLength(16); // U/V are fetched once for both consumers.
    });

    it('holds a window slot until publication finishes', async () => {
        const commit = deferred(), fetched = [];
        const run = runComponentFramePipeline({frames: [0, 1, 2], components: [{id: 'a', dataKeys: ['a']}],
            maxFrames: 1, fetchField: frame => {fetched.push(frame); return frame;},
            prepareComponent() {}, publishFrame: frame => frame === 0 ? commit.promise : undefined});
        await vi.waitFor(() => expect(fetched).toEqual([0]));
        commit.resolve(); await run;
        expect(fetched).toEqual([0, 1, 2]);
    });

    it('stops dispatch and drains active callbacks on a preparation failure', async () => {
        const blockedFetch = deferred(), blockedPreparation = deferred();
        let drained = false, rejected = false;
        const fetched = [], published = [];
        const run = runComponentFramePipeline({frames: [0, 1], maxFrames: 1,
            components: [{id: 'bad', dataKeys: ['a']}, {id: 'waiting', dataKeys: ['a']},
                {id: 'other', dataKeys: ['b']}, {id: 'queued', dataKeys: ['c']}],
            async fetchField(frame, name) {
                fetched.push(name);
                if (name === 'b') await blockedFetch.promise;
                return name;
            },
            async prepareComponent(frame, component) {
                if (component.id === 'bad') throw Error('contour failed');
                await blockedPreparation.promise; drained = true;
            }, publishFrame: frame => published.push(frame)});
        const result = run.catch(error => {rejected = true; return error;});
        await vi.waitFor(() => expect(fetched).toContain('b'));
        expect(rejected).toBe(false);
        blockedPreparation.resolve(); blockedFetch.resolve();
        expect((await result).message).toBe('contour failed');
        expect(drained).toBe(true);
        expect(published).toEqual([]);
        // No later frame is admitted after the failure.
        expect(fetched.filter(name => name === 'a')).toHaveLength(1);
    });

    it('rejects missing dependencies and never publishes a partial frame', async () => {
        const publishFrame = vi.fn();
        await expect(runComponentFramePipeline({frames: [0], components: [{id: 'wind', dataKeys: ['u', 'v']}],
            fetchField: (_, name) => name === 'u' ? new Uint16Array([1]) : null,
            prepareComponent: vi.fn(), publishFrame})).rejects.toThrow('Missing component field: v');
        expect(publishFrame).not.toHaveBeenCalled();
    });

    it('cancels without starting preparation or later fetches after an active download completes', async () => {
        const gate = deferred(), prepareComponent = vi.fn(), publishFrame = vi.fn();
        let cancelled = false;
        const fetchField = vi.fn(() => gate.promise);
        const run = runComponentFramePipeline({frames: [0, 1], components: [{id: 'a', dataKeys: ['a']}],
            fetchConcurrency: 1, fetchField, prepareComponent, publishFrame, isCancelled: () => cancelled});
        const result = expect(run).rejects.toThrow('cancelled');
        await vi.waitFor(() => expect(fetchField).toHaveBeenCalledTimes(1));
        cancelled = true; gate.resolve('a'); await result;
        expect(fetchField).toHaveBeenCalledTimes(1);
        expect(prepareComponent).not.toHaveBeenCalled();
        expect(publishFrame).not.toHaveBeenCalled();
    });

    it('requires an explicit setting and eligible product', () => {
        const storage = {getItem: () => 'on'};
        expect(componentPipelineOptions('DYNAMICAL_RRFS', 'dynamical_suite_upper_air_500hpa_grid').enabled).toBe(false);
        expect(componentPipelineOptions('DYNAMICAL_RRFS', 'dynamical_suite_upper_air_500hpa_grid', storage).enabled).toBe(true);
        expect(componentPipelineOptions('SPC_REFS', 'spc_refs_upper_air_500hpa_grid', storage).enabled).toBe(true);
        expect(componentPipelineOptions('DYNAMICAL_HRRR', 'dynamical_suite_upper_air_500hpa_grid', storage).enabled).toBe(false);
        expect(componentPipelineOptions('DYNAMICAL_RRFS', '700mb', storage).enabled).toBe(false);
    });
});
