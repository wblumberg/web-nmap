/** Startup settings are retained in each model-load export for A/B comparisons. */
export function resolveRendererPerformance(storage) {
    const enabled = storage?.getItem('webnmap.rendererOptimizations') !== 'off';
    const value = storage?.getItem('webnmap.lineGeometryWorkers');
    return {enabled,
        sharedBarbs: enabled,
        geometryWorkers: enabled ? (/^[1-4]$/.test(value ?? '') ? Number(value) : 2) : 0,
        // Bound model residency by bytes. A fixed eight-frame cap evicted even
        // small textures/contours that still fit, forcing work on every loop.
        gpuCacheBytes: enabled ? 768 * 1024 * 1024 : 0,
        gpuCacheFrames: enabled ? Infinity : 0,
        contourWorkers: 2,
    };
}

export async function installRendererPerformance({apgl, storage, record}) {
    const config = resolveRendererPerformance(storage);
    const [{installRendererLifecycle}, {installStructuredGridThinning}, {StructuredGrid}] = await Promise.all([
        import('autumnplot-gl-extensions/src/RendererLifecycle.js'),
        import('autumnplot-gl-extensions/src/StructuredGridThinning.js'),
        import('autumnplot-gl/lib/grids/StructuredGrid.js'),
    ]);
    installRendererLifecycle(apgl);
    installStructuredGridThinning(StructuredGrid);
    if (config.enabled) {
        const [{BillboardCollection}, {installSharedBarbResources}] = await Promise.all([
            import('autumnplot-gl/lib/BillboardCollection.js'),
            import('autumnplot-gl-extensions/src/SharedBarbs.js'),
        ]);
        installSharedBarbResources(BillboardCollection, {onTiming: timing => record('barb-resource-cache', timing)});
        const [{PolylineCollection}, {createLineGeometryPool, installLineGeometryPool}] = await Promise.all([
            import('autumnplot-gl/lib/PolylineCollection.js'),
            import('autumnplot-gl-extensions/src/LineGeometryPool.js'),
        ]);
        const pool = createLineGeometryPool({size: config.geometryWorkers,
            onTiming: timing => record('line-geometry-worker', timing)});
        installLineGeometryPool(PolylineCollection, {pool,
            onTiming: timing => record('line-geometry-upload', timing)});
    }
    return config;
}
