import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
    clearDiagnosticEvents,
    clearDiagnosticSnapshots,
    clearBackendDiagnostics,
    buildDiagnosticExport,
    estimateValueBytes,
    getDiagnosticEvents,
    recordDiagnostic,
    setDiagnosticSnapshotProvider,
    getDiagnosticSnapshot,
    getDiagnosticSnapshots,
    sampleDiagnosticSnapshot,
    subscribeDiagnostics,
    recordBackendDiagnosticSnapshot,
} from '../services/mapDiagnostics.js';

describe('map diagnostics service', () => {
    it('correlates bounded GC pauses and incremental inventory events across API processes', () => {
        const recent = Array.from({length:80}, (_, i) => ({started_at:i,timestamp:i+.1,duration_ms:100,
            generation:2,thread_name:'status-inventory_0',inventory:{source:'MRMS',operation:'scan'}}));
        recordBackendDiagnosticSnapshot({instance_id:'gc-a',captured_at:Date.now()/1000,
            garbage_collection:{enabled:true,maximum_ms:100,total_pause_ms:8000,recent},
            inventory_snapshots:[{source:'MRMS',incremental_updates:5,scans:1}]});
        const report = recordBackendDiagnosticSnapshot({instance_id:'gc-b',captured_at:Date.now()/1000,
            garbage_collection:{enabled:true,maximum_ms:120,total_pause_ms:9000,recent}});
        expect(report.garbage_collection).toMatchObject({enabled_processes:2,maximum_ms:120,total_pause_ms:17000});
        expect(report.garbage_collection.recent).toHaveLength(128);
        expect(report.garbage_collection.recent[0]).toMatchObject({backend_instance_id:'gc-a',inventory:{source:'MRMS'}});
        expect(report.inventory_snapshots[0].incremental_updates).toBe(5);
    });
    it('exports bounded stall stacks, shared indices and metadata-cache reuse with process IDs', () => {
        const stacks = Array.from({length:60}, (_, i) => ({timestamp:i,overdue_ms:120,
            threads:[{name:'event-loop',stack:[{file:'probe.py',line:9,function:'blocked'}]}]}));
        const result = recordBackendDiagnosticSnapshot({instance_id:'sampled',captured_at:Date.now()/1000,
            event_loop:{stack_samples:stacks},inventory_snapshots:[{source:'MRMS',entries:100,hits:30,scans:1}],
            grid_metadata_cache:{entries:1,hits:29,misses:1}});
        expect(result.event_loop.stack_samples).toHaveLength(48);
        expect(result.event_loop.stack_samples[0]).toMatchObject({backend_instance_id:'sampled',timestamp:59});
        expect(result.inventory_snapshots[0]).toMatchObject({backend_instance_id:'sampled',source:'MRMS',scans:1});
        expect(result.grid_metadata_cache).toEqual({entries:1,hits:29,misses:1});
    });
    it('retains loop stalls and scan queues with process IDs without inventing missing values', () => {
        const empty = recordBackendDiagnosticSnapshot({instance_id:'old',captured_at:Date.now()/1000});
        expect(empty.event_loop.maximum_ms).toBeNull();
        const result = recordBackendDiagnosticSnapshot({instance_id:'new',captured_at:Date.now()/1000,
            event_loop:{sample_count:8,maximum_ms:85,p95_ms:12,recent_stalls:[{timestamp:100,lag_ms:85}]},
            inventory_scans:{recent:[{source:'SFCOA',duration_ms:40,queue_ms:6}]}});
        expect(result.event_loop.maximum_ms).toBe(85);
        expect(result.event_loop.recent_stalls[0]).toMatchObject({backend_instance_id:'new',lag_ms:85});
        expect(result.inventory_scans.recent[0]).toMatchObject({backend_instance_id:'new',source:'SFCOA',queue_ms:6});
    });
    it('exports correlated request phases and contour identifiers with clock and overlap notes', () => {
        clearDiagnosticEvents();
        recordDiagnostic('zarr-frame-ready', {source:'SFCOA', key:'revision', workerRequests:[{
            path:'/api/v1/zarr/SFCOA/revision/ml_cape/0.0',
            resourceTiming:{timeOrigin:1000,requestStart:20,responseStart:40,responseEnd:45},
        }]});
        recordDiagnostic('contour-prepared', {frameKey:'revision',field:'ml_cape',levelGroup:'levels:[100,250]',
            jobId:3,queueMs:50,dispatchCopyMs:2,dispatchToWorkerMs:4,returnMs:1});
        const report=buildDiagnosticExport();
        expect(report.events.find(event=>event.type==='zarr-frame-ready').workerRequests[0])
            .toMatchObject({source:'SFCOA',frameKey:'revision',field:'ml_cape',levelGroup:null,
                resourceTiming:{timeOrigin:1000,requestStart:20,responseStart:40,responseEnd:45}});
        expect(report.events.find(event=>event.type==='contour-prepared'))
            .toMatchObject({frameKey:'revision',field:'ml_cape',levelGroup:'levels:[100,250]',jobId:3});
        expect(report.notes.contourStages).toContain('overlap');
        expect(report.notes.requestPhases).toContain('timeOrigin');
    });
    it('exports cache delivery observations without duplicating pinned load events', () => {
        clearDiagnosticEvents();
        recordDiagnostic('map-load-start');
        recordDiagnostic('zarr-frame-ready', {workerRequests: [{cfCacheStatus: 'HIT', ageSeconds: 24,
            cacheSource: 'cloudflare-cache', backendHeadersReplayed: true, responseBytes: 123,
            resourceTiming: {transferSize: 423}}], mainThreadRequests: []});
        recordDiagnostic('map-load-complete');
        const report = buildDiagnosticExport();
        expect(report.summary.zarrDelivery).toMatchObject({observations: 1,
            cacheSources: {'cloudflare-cache': 1}, cfCacheStatuses: {HIT: 1}, measuredTransferBytes: 423});
        expect(report.notes.zarrDelivery).toContain('not a fresh backend call');
    });
    it('preserves the complete load trace when later GPU-cache playback events exceed recent history', () => {
        clearDiagnosticEvents();
        recordDiagnostic('map-load-start');
        recordDiagnostic('renderer-optimization-config', {geometryWorkers: 2});
        recordDiagnostic('map-load-complete', {durationMs: 100});
        for (let i = 0; i < 2100; i++) recordDiagnostic('gpu-frame-restored', {key: String(i)});
        const report = buildDiagnosticExport();
        expect(report.latestLoad).toMatchObject({eventCount: 3, truncated: false});
        expect(report.latestLoad.completedAt).not.toBeNull();
        expect(report.events.filter(event => event.phase === 'load').map(event => event.type))
            .toEqual(['map-load-start', 'renderer-optimization-config', 'map-load-complete']);
        expect(report.events.filter(event => event.phase === 'interaction')).toHaveLength(2000);
        expect(new Set(report.events.map(event => event.id)).size).toBe(report.events.length);
        clearDiagnosticEvents(); expect(buildDiagnosticExport().latestLoad.eventCount).toBe(0);
    });
    beforeEach(() => {
        clearDiagnosticEvents();
        clearDiagnosticSnapshots();
        clearBackendDiagnostics();
    });

    it('reports multi-worker grid cache capacity as a per-process limit', () => {
        const report = instance_id => ({
            instance_id,
            captured_at: Date.now() / 1000,
            active_requests: 0,
            totals: {},
            window: {request_count: 0, top_endpoints: []},
            grid_cache: {entries: 1, bytes: 1024, max_bytes: 512 * 1024 * 1024},
        });
        recordBackendDiagnosticSnapshot(report('worker-a'));
        const aggregate = recordBackendDiagnosticSnapshot(report('worker-b'));

        expect(aggregate.grid_cache.max_bytes).toBe(512 * 1024 * 1024);
        expect(aggregate.grid_cache.max_bytes_per_process).toBe(512 * 1024 * 1024);
        expect(aggregate.grid_cache.aggregate_max_bytes).toBe(1024 * 1024 * 1024);
        expect(aggregate.grid_cache.bytes).toBe(2048);
        expect(aggregate.grid_cache.capacity_scope).toBe('per-process');
    });

    it('estimates shared typed arrays once and includes point payload values', () => {
        const raster = new Float32Array(16);
        const bytes = estimateValueBytes({raster, duplicate: raster, points: [{lat: 35, name: 'KTLX'}]});
        expect(bytes).toBeGreaterThanOrEqual(raster.byteLength + 8 + 8);
        expect(bytes).toBeLessThan(raster.byteLength * 3);
    });

    it('finds typed arrays retained inside Map and Set containers', () => {
        const upload = new Float32Array(32);
        const containers = new Map([
            ['texture', {spec: {image: upload}}],
            ['duplicates', new Set([upload])],
        ]);
        const bytes = estimateValueBytes(containers);
        expect(bytes).toBeGreaterThanOrEqual(upload.byteLength);
        expect(bytes).toBeLessThan(upload.byteLength * 2);
    });

    it('counts multiple views of one transferred buffer once', () => {
        const buffer = new ArrayBuffer(256);
        const bytes = estimateValueBytes({
            field: new Uint8Array(buffer),
            textureSpec: new Uint16Array(buffer),
        });
        expect(bytes).toBeGreaterThanOrEqual(buffer.byteLength);
        expect(bytes).toBeLessThan(buffer.byteLength * 2);
    });

    it('publishes events and exposes live snapshots', () => {
        const listener = vi.fn();
        const unsubscribe = subscribeDiagnostics(listener);
        recordDiagnostic('frame-added', {source: 'MRMS', key: '1200', bytes: 42});
        expect(getDiagnosticEvents()).toHaveLength(1);
        expect(listener).toHaveBeenCalled();
        setDiagnosticSnapshotProvider(() => ({timelineFrames: 12}));
        expect(getDiagnosticSnapshot().timelineFrames).toBe(12);
        sampleDiagnosticSnapshot();
        expect(getDiagnosticSnapshots()).toHaveLength(1);
        expect(getDiagnosticSnapshots()[0].timelineFrames).toBe(12);
        const report = buildDiagnosticExport();
        expect(report.schemaVersion).toBe(1);
        expect(report.summary.sampleCount).toBe(1);
        expect(report.summary.eventTypeCounts['frame-added']).toBe(1);
        unsubscribe();
    });
});
