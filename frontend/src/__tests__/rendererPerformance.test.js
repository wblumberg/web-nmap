import {expect, it} from 'vitest';
import {resolveRendererPerformance} from '../services/rendererPerformance.js';

it('provides bounded defaults and a complete baseline switch without increasing contour worker count', () => {
    expect(resolveRendererPerformance()).toMatchObject({enabled: true, sharedBarbs: true, geometryWorkers: 2,
        gpuCacheBytes: 768 * 1024 * 1024, gpuCacheFrames: Infinity, contourWorkers: 2});
    expect(resolveRendererPerformance({getItem: key => key === 'webnmap.rendererOptimizations' ? 'off' : null}))
        .toMatchObject({enabled: false, sharedBarbs: false, geometryWorkers: 0, gpuCacheBytes: 0, gpuCacheFrames: 0});
    for (const invalid of ['0', '8', '-1', 'NaN']) expect(resolveRendererPerformance({getItem: key => key === 'webnmap.lineGeometryWorkers' ? invalid : null}).geometryWorkers).toBe(2);
});
