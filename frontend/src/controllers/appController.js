import {createTimelinePlayback} from '../services/timelinePlayback.js';
import {sourceSlot, sourceLoadIdentity, reconcileSourceSlots, setSourceLayerVisibility} from '../domain/sourceRetention.js';
import {cycloneFrameRequest} from '../domain/cycloneTracks.js';
import {createSourceCatalogRecovery} from '../services/sourceCatalogRecovery.js';
import {adjustedPlaybackDwell, speedShortcutDirection} from '../domain/playbackSpeed.js';
import {analysisRevisionFrame} from '../domain/analysisRevision.js';
import {fieldTimingContext, tagFieldTiming} from '../services/fieldTimingContext.js';
import {dateToFrameKey, frameKeyValidTime, sourceFrameValidTime} from '../domain/frameKeys.js';
/**
 * appController.js — Main application orchestrator for web-nmap
 *
 * This is the "glue" module that connects all the individual pieces of the
 * application into one working pipeline.  If you're coming from Python, think
 * of this as the equivalent of a Flask/FastAPI app factory combined with the
 * main request handling logic.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * ARCHITECTURE OVERVIEW
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * The pieces being connected:
 *
 *   catalogClient.js   — Discovers what data sources & times exist on the server
 *   dataClient.js      — Fetches actual field values (Float32Arrays) from the API
 *   productIndex.js    — Registry of product visualization configs (like GEMPAK restore files)
 *   gridFactory.js     — Converts API grid descriptors → autumnplot-gl Grid objects
 *   layerBuilder.js    — Creates MultiPlotLayers from data + products (enables looping)
 *   TimeMatcher         — Matches times across different data sources
 *   LayerManager (view) — UI dialog for selecting data sources / frame config
 *   ProductGen (view)   — UI panel for drawing products on the map
 *   store.js           — Simple global state for catalog data + map reference
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE MAIN FLOW
 * ═══════════════════════════════════════════════════════════════════════════
 *
 *   1. init() — called once on page load:
 *      ├── Create the MapLibre map
 *      ├── Wire up toolbar buttons + keyboard shortcuts
 *      └── Fetch catalog and group products without blocking the map
 *
 *   2. User clicks "Load Data" → opens LayerManager
 *      ├── User adds data sources (e.g., GFS, MESOANALYSIS_GRID)
 *      ├── User sets dominant source (controls the timeline)
 *      ├── User configures number of frames, skip interval
 *      └── User clicks "Apply"
 *
 *   3. _onLayerManagerApply(config) — THE KEY CONNECTION POINT:
 *      For each selected source:
 *      ├── Pick a product → determines what variables to fetch + how to render
 *      ├── Fetch available times from API → get proper key strings
 *      ├── Time-match frame times to available keys
 *      ├── Fetch field data for each matched frame (batched)
 *      ├── Call buildMultiLayers() → creates MultiPlotLayers for looping
 *      └── Add MultiPlotLayers to the map
 *      Then:
 *      ├── Display colorbars
 *      ├── Set up mouse readout
 *      └── Jump to newest frame
 *
 *   4. Frame controls (keyboard / toolbar buttons):
 *      └── Each step calls controller.setKey() on all MultiPlotLayer controllers
 *          → autumnplot-gl swaps the GPU texture instantly (no flicker!)
 */

import * as apgl from 'autumnplot-gl';

// Make autumnplot-gl available globally so product suite make_layers() functions
// can reference apgl.RawScalarField, apgl.ContourFill, etc.
// (Product files like basic.js, instability.js use `apgl` as a global.)
window.apgl = apgl;

import * as CatalogClient from '../services/api/catalogClient.js';
import {productAvailableForSource} from '../domain/productAvailability.js';
import * as DataClient    from '../services/api/dataClient.js';
import {
    fetchAnalysisFieldsAuto,
    streamAnalysisFramesAuto,
    streamForecastFramesAuto,
} from '../services/api/dataClient.js';
import { PRODUCT_SUITES, PRODUCT_GROUPS } from '../domain/dataProducts/productIndex.js';
import { makeApglGrid }   from '../domain/gridFactory.js';
import {
    buildMultiLayers,
    buildProgressiveMultiLayers,
    buildProgressiveComponentLayers,
    buildTemporalScatterometerLayers,
} from '../domain/layerBuilder.js';
import { getState, setState } from '../app/store.js';
import { LayerManager }    from '../views/panels/productManager.js';
import { ProductGen }      from '../views/panels/productGenView.js';
import { initForecastAssignments } from '../views/panels/forecastAssignmentsView.js';
import { SoundingExplorer } from '../views/panels/soundingExplorer.js';
import { DatasetStatus }   from '../views/panels/datasetStatus.js';
import { MapDiagnostics }  from '../views/panels/mapDiagnostics.js';
import { BasemapStyleView } from '../views/panels/basemapStyleView.js';
import {initAccountStatus} from '../views/accountStatus.js';
import { ProcedureManager } from '../views/panels/procedureManager.js';
import { resolveTitle }    from '../domain/titleResolver.js';
import {
    buildPointFrames,
    normalizePointPolicy,
    pointRangeEndIso,
    pointRangeForFrames,
} from '../domain/pointFrames.js';
import { runRollingFramePipeline } from '../services/rollingFramePipeline.js';
import {forecastPreparationOptions} from '../services/framePreparation.js';
import {forecastFrameBundleOptions} from '../services/frameBundleOptions.js';
import {componentPipelineOptions, runComponentFramePipeline} from '../services/componentFramePipeline.js';
import {installRendererPerformance} from '../services/rendererPerformance.js';
import {configureRrfsContourExperiment} from '../domain/dataProducts/rrfsContourExperiment.js';
import { fetchLivePointFrame, fetchLightningAgeFramesInWorker } from '../services/livePointFrame.js';
import {createLiveUpdateQueue} from '../services/liveUpdateQueue.js';
import {shouldAppendLiveFrame} from '../services/liveTimelineSelection.js';
import { orderSourcesForRendering } from '../domain/sourceRenderOrder.js';
import {
    ensureGeometryDiagnostics,
    shareAdjacentGeometryData,
} from '../domain/geometryFrames.js';
import {
    estimateValueBytes,
    recordDiagnostic,
    setDiagnosticSnapshotProvider,
} from '../services/mapDiagnostics.js';

// Load TimeMatcher (IIFE side-effect import — sets window.TimeMatcher)
import './timeMatcherController.js';


// ═════════════════════════════════════════════════════════════════════════════
// PRIVATE STATE
// ═════════════════════════════════════════════════════════════════════════════
//
// All mutable state is kept here in module-level variables.
// The store.js is used for catalog data + map reference that other modules need.
// Layer/frame state is managed internally by this controller.

/** @type {maplibregl.Map} */
let _map = null;

// ── Active layers currently displayed on the map ──
const _retainedSources = new Map();
let _sourceSegmentSerial = 0;
const _catalogRecovery = createSourceCatalogRecovery({
    load: () => CatalogClient.listSources({timeoutMs: 30000}),
    loading: () => setState({catalogStatus: 'loading', catalogError: null}),
    ready: sources => {
        const grouped = _buildGroupedProducts(sources);
        setState({sources, grouped_products: grouped, catalogStatus: 'ready', catalogError: null});
        window.NMAP_SOURCES = sources;
        window.NMAP_GROUPED_PRODUCTS = grouped;
    },
    failed: error => {
        setState({catalogStatus: 'error', catalogError: error.message});
        console.warn('[NMAP] Catalog temporarily unavailable:', error.message);
    },
});
let _sourceConfigurationLoading = false;
let _loadingSourceContext = null;
let _frameLoadProgress = null;
let _activeMultiLayers = [];    // MultiPlotLayer instances added to the map
let _profileFrames = new Map(); // sourceId -> frameKey -> obs_json for the Sounding Explorer
let _layerControllers  = [];    // controller objects from buildMultiLayers()
let _rendererPerformanceConfig = null;
let _activeColorbars   = [];    // SVG colorbar elements
/** @deprecated — use _layerControllers + getSampler() instead */ 
let _activeSampler     = null;  // kept only for legacy non-progressive paths
let _samplerEnabled    = false; // whether the cursor popup is active
let _dataLayerOpacity  = 1;
let _appliedDataLayerOpacity = new WeakMap();
let _mousemoveHandler  = null;  // current map mousemove handler
let _mousemoveRaf      = null;  // coalesce high-frequency pointer events
let _pendingMouseEvent = null;

// ── Frame timeline ──
let _frameTimes      = [];      // Date[], sorted oldest → newest
let _frameKeys       = [];      // string[], parallel to _frameTimes
let _currentFrameIdx = -1;      // index into _frameTimes / _frameKeys

// ── Playback state ──
let _playbackMode       = 'pause'; // 'pause' | 'loop-fwd' | 'loop-back' | 'rock'
let PLAY_INTERVAL_MS    = 100;     // ms between frames during playback
let END_OF_LOOP_PAUSE_MS = 500;    // ms to hold at the last frame before wrapping
const MIN_PLAY_INTERVAL_MS = 10;
const MAX_PLAY_INTERVAL_MS = 500;

function _sliderToMs(value, minValue, maxValue) {
    const sliderValue = Number(value);
    const low = Number.isFinite(Number(minValue)) ? Number(minValue) : 0;
    const high = Number.isFinite(Number(maxValue)) ? Number(maxValue) : 100;
    if (!Number.isFinite(sliderValue)) return MAX_PLAY_INTERVAL_MS;
    const clamped = Math.min(high, Math.max(low, sliderValue));
    const fraction = (clamped - low) / Math.max(1, high - low);
    return Math.round(MAX_PLAY_INTERVAL_MS - fraction * (MAX_PLAY_INTERVAL_MS - MIN_PLAY_INTERVAL_MS));
}

function _msToSlider(ms, minValue, maxValue) {
    const low = Number(minValue);
    const high = Number(maxValue);
    const dwell = Math.min(MAX_PLAY_INTERVAL_MS, Math.max(MIN_PLAY_INTERVAL_MS, Number(ms)));
    const fraction = (MAX_PLAY_INTERVAL_MS - dwell) / (MAX_PLAY_INTERVAL_MS - MIN_PLAY_INTERVAL_MS);
    return low + fraction * (high - low);
}

function _setPlaybackDwell(ms, {syncSlider = true} = {}) {
    const parsed = Number(ms);
    if (!Number.isFinite(parsed)) return;
    PLAY_INTERVAL_MS = Math.round(Math.min(MAX_PLAY_INTERVAL_MS, Math.max(MIN_PLAY_INTERVAL_MS, parsed)));
    const slider = document.getElementById('loop_speed');
    if (slider && syncSlider) slider.value = String(Math.round(_msToSlider(PLAY_INTERVAL_MS, slider.min, slider.max)));
    const label = `${PLAY_INTERVAL_MS} ms/frame`;
    const tooltip = document.getElementById('loop-speed-tooltip');
    if (tooltip) tooltip.textContent = label;
    if (slider) slider.title = `Dwell: ${label} — move right to play faster`;
}

// ── Cached DOM elements ──
let _frameTimeEl       = null;
let _colorbarPanel     = null;
let _colorbarContainer = null;
let _samplerPopupEl    = null;

// ── Auto-update state ──
//
// _currentLoadConfig  — snapshot of the last LayerManager apply ({sources, dominantId, numFrames})
//                       so we know which source is dominant and how many frames to keep.
// _sourceUpdateState  — one entry per loaded source; each entry holds enough context to
//                       append a new frame without reloading everything:
//                         { srcId, addFrame(key,data), controller, isPointObs, dataKeys,
//                           productSuite, cycleTime }
// _autoUpdateSse      — the live EventSource connection to /api/v1/events/data
// _autoUpdateActive   — whether auto-update is currently enabled by the user
// _autoUpdatePending  — keys currently in-flight to stop duplicate fetches
let _currentLoadConfig  = null;
let _sourceUpdateState  = [];
let _autoUpdateSse      = null;
let _autoUpdateActive   = false;
let _autoUpdatePending  = new Set();
let _autoUpdateQueue    = Promise.resolve();
const _liveUpdates = createLiveUpdateQueue({
    isVisible: () => document.visibilityState !== 'hidden',
    isEnabled: () => _autoUpdateActive,
    limit: () => (_currentLoadConfig?.numFrames ?? 10) * (_currentLoadConfig?.frameSkip ?? 1)
        * Math.max(1, Math.ceil(((_currentLoadConfig?.frameSpacing?.intervalMinutes ?? 0) * 60000)
            / (_currentLoadConfig?.frameSpacing?.nativeIntervalMs || 3600000))),
    enqueue: task => {
        _autoUpdateQueue = _autoUpdateQueue.catch(() => {}).then(task);
    },
    apply: payload => _applyNewDominantFrame(payload),
    onError: (err, payload) => {
        console.error('[NMAP] Auto-update error:', err);
        recordDiagnostic('auto-update-error', {
            source: payload?.source_id, key: payload?.key, message: err.message,
        });
    },
});

// Accumulates switch-to-render latency while the user plays through a loop.
// A summary is emitted after every frame has reached a MapLibre render event.
let _loopRenderTiming = null;

// ── Map title element (position:absolute inside #map — stays locked to bottom of viewport) ──
/** @type {HTMLDivElement|null} */
let _titleEl = null;

/** Minimal HTML-escape to prevent XSS when inserting resolved title strings. */
const _escHtml = s => s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');


// ═════════════════════════════════════════════════════════════════════════════
// PUBLIC API: init()
// ═════════════════════════════════════════════════════════════════════════════

/**
 * Initialize the entire application.
 *
 * This is the JavaScript equivalent of Python's:
 *     if __name__ == '__main__':
 *         app = create_app()
 *         app.run()
 *
 * Call this once from main.js after the page loads.
 */
export async function init() {
    // Start module loading and codec compilation without holding up map setup.
    import('../services/zarrDecodeWorkerClient.js').then(({warmZarrDecodeWorkers}) => warmZarrDecodeWorkers())
        .then(timing => recordDiagnostic('zarr-decode-workers-warmed', timing))
        .catch(error => recordDiagnostic('zarr-decode-workers-warmup-failed', {message: error.message}));
    initAccountStatus();
    console.info('%c[NMAP]%c Initializing web-nmap...',
        'color:#55d46a;font-weight:bold', 'color:inherit');

    // ── Pre-initialize the autumnplot-gl WASM module ──
    // The marchingsquares.wasm binary (used for contour computation) must be
    // loaded from a known URL. We ship it in public/ so webpack-dev-server
    // serves it at '/'.
    const packedContours = localStorage.getItem('webnmap.packedContours') !== 'off';
    apgl.initAutumnPlot({ wasm_base_url: '/', contour_workers: packedContours ? 1 : Math.max(2, Math.min(navigator.hardwareConcurrency ?? 4, 8)) });
    // Bulk contour output avoids millions of per-vertex WASM binding calls and
    // nested-array worker copies. Keep the upstream path for comparison/fallback.
    if (packedContours) {
        const {installPackedContours, createPackedContourPool} = await import('autumnplot-gl-extensions');
        const pool = createPackedContourPool({workerFactory: () => new Worker(new URL('../workers/appContour.worker.js', import.meta.url))});
        installPackedContours(apgl.RawScalarField, {pool, getContext: fieldTimingContext,
            onTiming: timing => recordDiagnostic('contour-prepared', timing),
            onPrepared: (timing, field) => {
                const smoothingId = timing.smoothingBackend ? `contour-smooth-${timing.jobId}` : timing.smoothingId ?? null;
                if (smoothingId) tagFieldTiming(field, {...fieldTimingContext(field), smoothingId});
                recordDiagnostic('contour-input-prepared', {...timing, smoothingId});
                if (timing.smoothingBackend) recordDiagnostic('smoothing-complete', {...timing, smoothingId,
                    durationMs: timing.smoothingMs, executionThread: 'worker', levelGroup: null});
            }});
        const warmupStarted = performance.now();
        void pool.warmup().then(() => recordDiagnostic('contour-workers-warmed', {
            durationMs: performance.now()-warmupStarted, workers: 2,
        })).catch(error => recordDiagnostic('contour-warmup-error', {message: error.message}));
    }
    _rendererPerformanceConfig = {...await installRendererPerformance({apgl, storage: localStorage, record: recordDiagnostic}),
        packedContours, contourWorkers: packedContours ? 2 : Math.max(2, Math.min(navigator.hardwareConcurrency ?? 4, 8))};
    document.addEventListener('visibilitychange', () => {
        const visible = document.visibilityState !== 'hidden';
        recordDiagnostic('page-visibility', {state: document.visibilityState});
        _layerControllers.forEach(controller => controller.setPreloadEnabled?.(
            visible && !_sourceConfigurationLoading && _playbackMode !== 'pause'));
        if (visible) _liveUpdates.flush();
    });
    const [{installRendererTiming}, {PolylineCollection}, {TextCollection}] = await Promise.all([
        import('autumnplot-gl-extensions'), import('autumnplot-gl/lib/PolylineCollection.js'), import('autumnplot-gl/lib/TextCollection.js'),
    ]);
    installRendererTiming({PolylineCollection, TextCollection}, recordDiagnostic);

    // Cache DOM elements so we don't re-query the DOM on every frame step
    _frameTimeEl       = document.querySelector('#frame-time-value');
    _colorbarPanel     = document.querySelector('#colorbar-panel');
    _colorbarContainer = document.querySelector('#colorbar');
    _samplerPopupEl    = document.querySelector('#sampler-popup');

    // ── Step 1: Fetch the catalog of available data sources from the API ──
    //
    // Python equivalent:
    //     resp = requests.get('/api/v1/catalog/sources')
    //     sources = resp.json()['sources']
    // The basemap is served independently of the API. A stalled catalog must
    // not prevent creating the map or registering its load handler.
    setState({sources: [], grouped_products: {}, catalogStatus: 'loading', catalogError: null});
    window.NMAP_SOURCES = [];
    window.NMAP_GROUPED_PRODUCTS = {};
    document.addEventListener('catalog-retry-request', () => _catalogRecovery.refresh({manual: true}));
    const catalogReady = _catalogRecovery.refresh();

    // ── Step 2: Create the MapLibre GL map ──
    _map = new maplibregl.Map({
        container: 'map',
        style: '/styles/style.json',
        center: [-97.5, 38.5],   // centered on CONUS
        zoom: 4,
        maxZoom: 7,
        // Keep recently visited globe tiles resident across a few more zoom
        // levels, discard obsolete in-flight zoom requests, and rely on the
        // immutable HTTP cache rather than revalidating static basemap tiles.
        maxTileCacheZoomLevels: 7,
        cancelPendingTileRequestsWhileZooming: true,
        refreshExpiredTiles: false,
        // MapLibre does not resolve root-relative URLs found inside TileJSON
        // before passing them to Request(). Make every map resource absolute
        // at request time while retaining the hostname used to open the app.
        transformRequest: url => ({
            url: new URL(url, window.location.origin).href,
        }),
    });
    setState({ map: _map });
    // Register before the initial style finishes loading so the persisted
    // basemap projection and layer settings are applied on the first paint.
    BasemapStyleView.init(_map);
    SoundingExplorer.init(_map, {
         getProfilesAtFrame: () => {
             const frameKey = _currentFrameIdx >= 0 ? _frameKeys[_currentFrameIdx] : null;
             if (frameKey) {
                 for (const [sourceId, frameMap] of _profileFrames) {
                     if (sourceId === 'VAD_PROFILE') {
                         const observations = frameMap.get(frameKey);
                         if (observations) return observations.map(({obs_json}) => obs_json);
                     }
                 }
             }
             return [];
         },
     });

    _map.on('idle', _applyDataLayerOpacity);

    // ── Step 3: Wire everything after the map's GL context is ready ──
    //
    // MapLibre fires 'load' once tiles are loaded and the GL context is
    // initialized. We must wait for this before adding any layers.
    _map.on('load', () => {
        console.info('%c[NMAP]%c Map loaded — ready for layers',
            'color:#55d46a;font-weight:bold', 'color:inherit');
        ProductGen.init(_map, {
            getCurrentFrameTime: () => (
                _currentFrameIdx >= 0 && _currentFrameIdx < _frameTimes.length
                    ? new Date(_frameTimes[_currentFrameIdx].getTime()) : null
            ),
        });
        initForecastAssignments(_map, ProductGen);
        DatasetStatus.init();
        setDiagnosticSnapshotProvider(_getFrameDiagnostics);
        MapDiagnostics.init();
        _wireToolbar();
        _wireKeyboard();
        _updateFrameDisplay();
    });
    await catalogReady;
}


// ═════════════════════════════════════════════════════════════════════════════
// TOOLBAR & KEYBOARD WIRING
// ═════════════════════════════════════════════════════════════════════════════

function _wireToolbar() {
    // ── "Load Data" button → opens the Layer Manager dialog ──
    //
    // The Layer Manager is the main entry point for selecting data sources.
    // When the user clicks "Apply", our _onLayerManagerApply() callback fires
    // with the full configuration (sources, dominant, frames).
    LayerManager.init();
    document.addEventListener('source-visibility-change', event => {
        _setSourceVisibility(event.detail.slotId, event.detail.visible);
    });
    document.querySelector('#btn-load').addEventListener('click', () => {
        LayerManager.open((config) => _onLayerManagerApply(config), {
            dominantId: _currentLoadConfig?.dominantId, frames: _frameTimes,
            frameSkip: _currentLoadConfig?.frameSkip,
            cycleTime: _currentLoadConfig?.sources.find(source => source.id === _currentLoadConfig.dominantId)?.cycleTime,
        });
    });

    // Helper to wire a button click
    const wire = (selector, handler) => {
        const el = document.querySelector(selector);
        if (el) el.addEventListener('click', handler);
    };

    const opacitySlider = document.querySelector('#data-opacity');
    const opacityValue = document.querySelector('#data-opacity-value');
    opacitySlider?.addEventListener('input', event => {
        _dataLayerOpacity = Number(event.target.value) / 100;
        if (opacityValue) opacityValue.value = `${event.target.value}%`;
        _applyDataLayerOpacity();
    });

    ProcedureManager.init({
        captureProcedure: _captureProcedureDefinition,
        loadProcedure: _loadProcedureDefinition,
    });
    wire('#btn-procedures', () => {
        const open = ProcedureManager.toggle();
        document.querySelector('#btn-procedures').classList.toggle('active', open);
    });

    // ── Playback buttons ──
    wire('#btn-goto-first', () => { _stopPlayback(); _setFrame(0); });
    wire('#btn-goto-last',  () => { _stopPlayback(); _setFrame(_frameTimes.length - 1); });
    wire('#btn-step-back',  () => { _stopPlayback(); _stepFrame(-1); });
    wire('#btn-step-fwd',   () => { _stopPlayback(); _stepFrame(+1); });
    wire('#btn-loop-back',  () => _togglePlayback('loop-back'));
    wire('#btn-loop-fwd',   () => _togglePlayback('loop-fwd'));
    wire('#btn-rock',       () => _togglePlayback('rock'));

    const slider = document.getElementById('loop_speed');
    // Initialize PLAY_INTERVAL_MS to match the slider default value so UI and
    // runtime are consistent. Fall back to a sane default if the slider is
    // missing or malformed.
    if (slider) {
        const minV = slider.min ?? 1;
        const maxV = slider.max ?? 50;
        const valV = slider.value ?? ((Number(minV) + Number(maxV)) / 2);
        _setPlaybackDwell(_sliderToMs(valV, minV, maxV), {syncSlider: false});
    } else {
        _setPlaybackDwell(500, {syncSlider: false});
    }

    if (slider) slider.addEventListener('input', (ev) => {
        const target = ev?.target || {};
        const val = target.value;
        const minV = target.min ?? slider.min ?? 1;
        const maxV = target.max ?? slider.max ?? 50;
        const prevMode = _playbackMode;
        const wasPlaying = _timelinePlayback.active;
        _setPlaybackDwell(_sliderToMs(val, minV, maxV), {syncSlider: false});
        document.getElementById('loop-speed-tooltip')?.classList.add('visible');
        console.info(`[NMAP] Playback speed set to ${PLAY_INTERVAL_MS} ms/frame (slider value: ${val}, range: ${minV}-${maxV})`);
        if (wasPlaying) {
            // Restart playback using the previous mode so changes take effect immediately.
            _stopPlayback();
            if (prevMode && prevMode !== 'pause') _togglePlayback(prevMode);
        }
    });
    slider?.addEventListener('change', () => {
        document.getElementById('loop-speed-tooltip')?.classList.remove('visible');
    });

    // ── Freeze Map Location ──
    let frozen = false;
    wire('#btn-freeze', () => {
        frozen = !frozen;
        const btn = document.querySelector('#btn-freeze');
        btn.classList.toggle('active', frozen);
        btn.title = frozen ? 'Unfreeze Map Location' : 'Freeze Map Location';
        const interactions = [
            'dragPan', 'scrollZoom', 'boxZoom',
            'doubleClickZoom', 'touchZoomRotate', 'keyboard'
        ];
        interactions.forEach(name => _map[name][frozen ? 'disable' : 'enable']());
    });

    // ── Auto-Update — SSE-driven live frame append ──
    wire('#btn-autoupdate', () => {
        _setAutoUpdateEnabled(!_autoUpdateActive);
    });

    // ── Product Generation panel toggle ──
    wire('#btn-product', () => {
        const btn = document.querySelector('#btn-product');
        const nowOpen = ProductGen.toggle();
        btn.classList.toggle('active', nowOpen);
    });

    // ── Basemap style configuration ──
    wire('#btn-basemap', () => {
        const btn = document.querySelector('#btn-basemap');
        btn.classList.toggle('active', BasemapStyleView.toggle());
    });

    // ── Data Sampler popup toggle ──
    wire('#btn-sampler', () => {
        _samplerEnabled = !_samplerEnabled;
        const btn = document.querySelector('#btn-sampler');
        btn.classList.toggle('active', _samplerEnabled);
        btn.title = _samplerEnabled ? 'Data Sampler (on)' : 'Data Sampler (off)';
        if (!_samplerEnabled && _samplerPopupEl) {
            _samplerPopupEl.classList.add('hidden');
        }
    });

    // ── Dataset availability / freshness monitor ──
    wire('#btn-dataset-status', () => {
        const open = DatasetStatus.toggle();
        document.querySelector('#btn-dataset-status').classList.toggle('active', open);
    });
    wire('#btn-map-diagnostics', () => {
        const open = MapDiagnostics.toggle();
        document.querySelector('#btn-map-diagnostics').classList.toggle('active', open);
    });
}

function _applyDataLayerOpacity() {
    for (const layer of _activeMultiLayers) {
        if (!layer || typeof layer.setOpacity !== 'function') continue;
        if (_appliedDataLayerOpacity.get(layer) === _dataLayerOpacity) continue;
        layer.setOpacity(_dataLayerOpacity);
        _appliedDataLayerOpacity.set(layer, _dataLayerOpacity);
    }
}

function _captureProcedureDefinition() {
    const layerConfiguration = LayerManager.getConfiguration();
    const center = _map.getCenter();
    return {
        schemaVersion: 1,
        display: {
            sources: layerConfiguration.sources,
            sourceOrder: layerConfiguration.sourceOrder,
            dominantSlotId: layerConfiguration.dominantSlotId,
        },
        timeline: layerConfiguration.timeline,
        runtime: {
            autoUpdate: _autoUpdateActive,
            dwellTimeMs: PLAY_INTERVAL_MS,
        },
        map: {
            view: {
                center: [center.lng, center.lat],
                zoom: _map.getZoom(),
                bearing: _map.getBearing(),
                pitch: _map.getPitch(),
            },
            basemap: BasemapStyleView.getConfiguration(),
        },
    };
}

async function _loadProcedureDefinition(definition) {
    _stopPlayback();
    _setAutoUpdateEnabled(false);
    if (Number.isFinite(Number(definition.runtime?.dwellTimeMs))) {
        _setPlaybackDwell(Number(definition.runtime.dwellTimeMs));
    }
    if (definition.map?.basemap) {
        BasemapStyleView.setConfiguration(definition.map.basemap);
    }
    const view = definition.map?.view;
    if (Array.isArray(view?.center) && view.center.length === 2) {
        _map.jumpTo({
            center: view.center,
            zoom: Number.isFinite(view.zoom) ? view.zoom : _map.getZoom(),
            bearing: Number.isFinite(view.bearing) ? view.bearing : 0,
            pitch: Number.isFinite(view.pitch) ? view.pitch : 0,
        });
    }
    await LayerManager.loadConfiguration({
        ...definition.display,
        timeline: definition.timeline,
    }, _onLayerManagerApply);
    _setAutoUpdateEnabled(definition.runtime?.autoUpdate === true);
}

function _wireKeyboard() {
    document.addEventListener('keydown', (ev) => {
        const speedDirection = speedShortcutDirection(ev);
        if (speedDirection) {
            ev.preventDefault();
            ev.stopPropagation();
            const next = adjustedPlaybackDwell(PLAY_INTERVAL_MS, speedDirection);
            if (next === PLAY_INTERVAL_MS) return;
            const mode = _playbackMode;
            _setPlaybackDwell(next);
            document.getElementById('loop-speed-tooltip')?.classList.add('visible');
            if (mode !== 'pause') {_stopPlayback(); _togglePlayback(mode);}
            return;
        }
        // Don't intercept typing in form fields
        if (ev.target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(ev.target.tagName)) return;

        switch (ev.code) {
            case 'Space':
                ev.preventDefault();
                _playbackMode === 'pause'
                    ? _togglePlayback('loop-fwd')
                    : _stopPlayback();
                break;
            case 'Comma':
                ev.preventDefault();
                _stopPlayback();
                _stepFrame(-1);
                break;
            case 'Period':
                ev.preventDefault();
                _stopPlayback();
                _stepFrame(+1);
                break;
            case 'KeyL':
                ev.preventDefault();
                _togglePlayback('loop-fwd');
                break;
            case 'KeyK':
                ev.preventDefault();
                _togglePlayback('loop-back');
                break;
        }
    }, true);
}


// ═════════════════════════════════════════════════════════════════════════════
// LAYER MANAGER APPLY — THE MAIN CONNECTION POINT
// ═════════════════════════════════════════════════════════════════════════════
//
// When the user configures sources in the Layer Manager and clicks "Apply",
// this callback fires.  It's the bridge between the UI and the data pipeline.
//
// Input shape (from LayerManager):
//   {
//     sources:    [{ uid, id, name, color, entry, cycleTime }],
//     dominantId: string,
//     numFrames:  number,
//     frameSkip:  number,
//     frames:     Date[]   // newest → oldest
//   }
//
// What happens next:
// Retain unchanged source slots and their frames; load only missing time ranges.
// Rebuild the loop when its dominant source/cycle changes.

function _onLayerManagerApply(configuration) {
    // Share the mutation queue with live updates: a late SSE frame must not
    // commit into a source while its slot is being removed or replaced.
    const snapshot = {...configuration, sources: configuration.sources.map(source => ({...source,
        entry: {...source.entry}, queryParams: source.queryParams ? {...source.queryParams} : null})),
        frames: configuration.frames.map(frame => new Date(frame))};
    const task = _autoUpdateQueue.catch(() => {}).then(() => _applySourceConfiguration(snapshot));
    _autoUpdateQueue = task.catch(error => console.error('[NMAP] Source configuration failed:', error));
    return task;
}

function _mountSourceLayer(layer, source) {
    setSourceLayerVisibility(layer, source.visible !== false);
    _map.addLayer(layer, 'coastline');
}

function _releaseSourceSegment(segment) {
    segment.controllers.forEach(controller => controller.dispose?.());
    for (const layer of segment.layers) {
        if (_map.getLayer(layer.id)) _map.removeLayer(layer.id);
    }
}

function _syncRetainedSources() {
    const ordered = orderSourcesForRendering(_currentLoadConfig?.sources ?? [], PRODUCT_SUITES)
        .map(source => _retainedSources.get(sourceSlot(source))).filter(Boolean);
    _activeMultiLayers = ordered.flatMap(group => group.layers);
    _layerControllers = ordered.flatMap(group => group.controllers);
    _activeColorbars = ordered.flatMap(group => group.colorbars);
    _sourceUpdateState = ordered.map(group => group.liveState).filter(Boolean);
    _activeSampler = null;
    // moveLayer preserves GPU resources and restores the intended overlay stack
    // even when a backfill's new layers were mounted after other sources.
    for (const layer of _activeMultiLayers) {
        if (_map.getLayer(layer.id)) _map.moveLayer(layer.id, 'coastline');
    }
    _applyDataLayerOpacity();
}

function _setSourceVisibility(slot, visible) {
    const group = _retainedSources.get(String(slot));
    if (!group) return;
    group.setVisible(visible);
    const source = _currentLoadConfig?.sources.find(item => sourceSlot(item) === String(slot));
    if (source) source.visible = visible;
    // A newly mounted segment is not in its retained group until preparation
    // finishes. Include it when toggling visibility during an ongoing load.
    for (const layer of _activeMultiLayers) {
        if (layer.id.startsWith(`${slot}/`)) setSourceLayerVisibility(layer, visible);
    }
    if (_loadingSourceContext?.slot === String(slot)) {
        for (const controller of _layerControllers.slice(_loadingSourceContext.controllerStart)) controller.sourceVisible = visible;
    }
    if (!_sourceConfigurationLoading) _syncRetainedSources();
    _renderColorbars();
    _setFrame(_currentFrameIdx);
    if (_samplerPopupEl) _samplerPopupEl.classList.add('hidden');
    _map.triggerRepaint();
    document.dispatchEvent(new CustomEvent('source-visibility-updated', {detail: {slotId: String(slot), visible}}));
}

async function _applySourceConfiguration({sources, dominantId, numFrames, frameSkip, frameSpacing = null, frames}) {
    const started = performance.now();
    // Capture the old selection before replacing the timeline below. Retaining
    // a loop when another product is added must keep its selected valid time.
    const selectedTime = _frameTimes[_currentFrameIdx]?.getTime();
    const sortedFrames = frames.filter(date => Number.isFinite(date.getTime())).sort((a, b) => a - b);
    if (sources.length && !sortedFrames.length) return;
    const previousDominant = _currentLoadConfig?.sources.find(source => source.id === _currentLoadConfig.dominantId);
    const nextDominant = sources.find(source => source.id === dominantId);
    const retainLoop = previousDominant && nextDominant
        && sourceSlot(previousDominant) === sourceSlot(nextDominant)
        && sourceLoadIdentity(previousDominant, _currentLoadConfig.dominantId) === sourceLoadIdentity(nextDominant, dominantId);
    recordDiagnostic('map-load-start', {message: `${sources.length} source(s), ${sortedFrames.length} frame(s); ${retainLoop ? 'retaining loop' : 'new loop'}`});
    if (!retainLoop) {_liveUpdates.clear(); _clearActiveLayers();}
    _currentLoadConfig = {sources, dominantId, numFrames, frameSkip, frameSpacing};
    _frameTimes = sortedFrames;
    _frameKeys = sortedFrames.map(_dateToKey);
    _currentFrameIdx = retainLoop && selectedTime != null
        ? sortedFrames.reduce((best, date, index) => Math.abs(date.getTime() - selectedTime) < Math.abs(sortedFrames[best].getTime() - selectedTime) ? index : best, 0)
        : Math.max(0, sortedFrames.length - 1);
    const desiredFrameIdx = _currentFrameIdx;
    _sourceConfigurationLoading = true;
    const totalWork = sources.length * sortedFrames.length;
    let completedWork = sources.reduce((sum, source) => {
        const group = _retainedSources.get(sourceSlot(source));
        if (group?.identity !== sourceLoadIdentity(source, dominantId)) return sum;
        const keys = new Set(group.keys);
        return sum + _frameKeys.filter(key => keys.has(key)).length;
    }, 0);
    _frameLoadProgress = {total: totalWork, complete: completedWork, label: 'Preparing sources…'};
    _updateFrameDisplay();
    setState({ui: {...getState().ui, loading: true, error: null}});
    try {
        await reconcileSourceSlots({groups: _retainedSources,
            sources: orderSourcesForRendering(sources, PRODUCT_SUITES), dominantId,
            frames: sortedFrames, keyForTime: _dateToKey,
            release: _releaseSourceSegment,
            changed: () => {
                _syncRetainedSources();
                _renderColorbars();
                _createTitleEl();
                _setFrame(_currentFrameIdx);
            },
            load: async (source, missingFrames) => {
                const workBeforeRun = completedWork;
                _frameLoadProgress.label = `Loading ${source.name || source.id}…`;
                _updateFrameDisplay();
                const counts = [_activeMultiLayers.length, _layerControllers.length, _activeColorbars.length, _sourceUpdateState.length];
                _loadingSourceContext = {slot: sourceSlot(source), controllerStart: counts[1], layerStart: counts[0]};
                const updateVisibility = () => {
                    for (const controller of _layerControllers.slice(counts[1])) {
                        controller.sourceVisible = source.visible !== false;
                        controller.setPreloadEnabled?.(false);
                    }
                };
                const showAvailableFrame = () => {
                    updateVisibility();
                    if (!retainLoop && sourceSlot(source) === sourceSlot(nextDominant)) {
                        const layers = _activeMultiLayers.slice(counts[0]);
                        // Streaming responses can arrive out of order. Select
                        // a frame actually uploaded, rather than assuming F0
                        // (or the newest requested frame) is already available.
                        const available = _frameKeys.map((key, index) => ({key, index}))
                            .filter(({key}) => layers.some(layer => layer.fields?.get(key)?.ready));
                        if (available.length) _currentFrameIdx = available.at(-1).index;
                    }
                    _setFrame(_currentFrameIdx);
                };
                const capture = () => ({layers: _activeMultiLayers.slice(counts[0]),
                    controllers: _layerControllers.slice(counts[1]), colorbars: _activeColorbars.slice(counts[2]),
                    states: _sourceUpdateState.slice(counts[3])});
                try {
                    await _loadAndBuildSource({...source, uid: `${sourceSlot(source)}/part-${++_sourceSegmentSerial}`}, missingFrames, {
                        onFirstFrame: showAvailableFrame,
                        onProgress(loaded, total) {
                            _frameLoadProgress.complete = workBeforeRun + missingFrames.length * Math.min(1, (loaded || 0) / (total || missingFrames.length));
                            showAvailableFrame();
                        },
                    });
                    const segment = capture();
                    if (!segment.states.length) {_releaseSourceSegment(segment); return null;}
                    recordDiagnostic('source-load-complete', {source: source.id, product: source.productKey,
                        message: `${missingFrames.length} missing frame(s) requested; existing frames retained`});
                    return segment;
                } catch (error) {
                    _releaseSourceSegment(capture());
                    recordDiagnostic('source-load-error', {source: source.id, product: source.productKey, message: error.message});
                    console.error(`[NMAP] Failed to update source ${source.id}:`, error);
                    return null;
                } finally {
                    completedWork += missingFrames.length;
                    _frameLoadProgress.complete = completedWork;
                    _loadingSourceContext = null;
                }
            },
        });
        if (!retainLoop) _currentFrameIdx = desiredFrameIdx;
        _setupReadout();
        _setFrame(_currentFrameIdx);
        recordDiagnostic('map-load-complete', {durationMs: performance.now() - started,
            message: `${sources.length} source(s), ${sortedFrames.length} selected frame(s)`});
    } finally {
        _sourceConfigurationLoading = false;
        _frameLoadProgress = null;
        _updateFrameDisplay();
        setState({ui: {...getState().ui, loading: false}});
    }
}


// ═════════════════════════════════════════════════════════════════════════════
// DATA LOADING PIPELINE — per source
// ═════════════════════════════════════════════════════════════════════════════

/**
 * Load data for one source across all frame times, then build layers.
 *
 * Dispatches to a source-type-specific loader based on `src.entry.endpoint_type`
 * as reported by the catalog.  New endpoint types can be handled by adding
 * a case here and implementing the corresponding `_load*Source` function.
 *
 * @param {object} src        - { uid, id, name, color, entry, cycleTime }
 * @param {Date[]} frameTimes - sorted oldest → newest
 */
async function _loadAndBuildSource(src, frameTimes, { onFirstFrame, onProgress } = {}) {
    if (PRODUCT_SUITES[src.productKey]?.transport === 'stored_contours') {
        return _loadGeometrySource(src, frameTimes, {onFirstFrame, onProgress});
    }
    const endpointType = src.entry?.endpoint_type ?? 'gridded';

    switch (endpointType) {
        case 'gridded':
            return _loadGriddedSource(src, frameTimes, { onFirstFrame, onProgress });
        case 'point_obs':
            return _loadPointObsSource(src, frameTimes, { onFirstFrame, onProgress });
        case 'profile_obs':
            return _loadProfileObsSource(src, frameTimes, { onFirstFrame, onProgress });
        case 'geometry':
            return _loadGeometrySource(src, frameTimes, { onFirstFrame, onProgress });
        default:
            console.warn(
                `[NMAP] Source "${src.id}" has unknown endpoint_type="${endpointType}" — skipping.`
            );
            return;
    }
}

/**
 * Load gridded data for one source across all frame times, then build MultiPlotLayers.
 *
 * This is the core of the gridded data pipeline.  In Python pseudocode:
 *
 *     product = PRODUCT_SUITES[product_id]            # visualization config
 *     grid_info = catalog_client.get_grid_info(src)   # coordinate system
 *     grid = make_apgl_grid(grid_info)                # autumnplot-gl grid
 *
 *     available = catalog_client.list_times(src)      # what times exist
 *     for frame_time in frame_times:
 *         key = time_match(frame_time, available)     # find nearest match
 *         data[key] = data_client.fetch(src, product.data_keys, key)
 *
 *     multi_layers = build_multi_layers(product, data, grid, keys)
 *     map.add_layers(multi_layers)
 *
 * @param {object} src        - { uid, id, name, color, entry, cycleTime }
 * @param {Date[]} frameTimes - sorted oldest → newest
 */
async function _loadGriddedSource(src, frameTimes, { onFirstFrame, onProgress } = {}) {
    // ── Step A: Pick a product for this source ──
    //
    // Each data source (GFS, RAP, MESOANALYSIS_GRID) can render many products
    // (2m Temperature, 500mb Heights, CAPE, etc.).  The product determines:
    //   - What variables to fetch from the API (data_keys)
    //   - How to visualize them (make_layers function)
    //
    // Use the product the user explicitly selected in the DataSelector dialog.
    // Fall back to auto-picking the first available product if none was chosen.
    const productId = src.productKey || _pickDefaultProduct(src.id);
    if (!productId) {
        console.warn(`[NMAP] No products available for source "${src.id}" — skipping`);
        return;
    }

    const productSuite = configureRrfsContourExperiment(PRODUCT_SUITES[productId], src.id, productId, localStorage);
    const dataKeys = productSuite.data_keys;  // e.g. ['t2m'] or ['hght_500mb', 'ugrd_500mb', 'vgrd_500mb']
    const queryParams = _getSourceQueryParams(src, productSuite);

    console.info(
        `[NMAP] Source "${src.id}" → product "${productId}" (variables: [${dataKeys.join(', ')}])`
    );
    console.warn('[NMAP] productSuite =', productSuite);
    console.warn('[NMAP] src.entry =', src.entry);
    console.warn('[NMAP] isForecast will be:', !!(src.entry?.has_cycles || src.cycleTime));

    // ── Step B: Fetch grid info from the API ──
    //
    // The grid descriptor tells autumnplot-gl the coordinate system, resolution,
    // and extent of the data.  We convert it to an apgl Grid object.
    // This is cached internally by fetchGridInfoCached — the grid never changes.
    const setupStarted = performance.now();
    const setupStage = async (stage, action) => {
        const started = performance.now(), startedAtMs = Date.now();
        try {return await action();}
        finally {recordDiagnostic('source-setup-stage', {source: src.id, product: productId,
            slot: src.uid, stage, message: stage, startedAtMs, completedAtMs: Date.now(),
            durationMs: performance.now() - started});}
    };
    const gridInfo = await setupStage('grid-info', () => CatalogClient.fetchGridInfoCached(src.id,
        productSuite.grid_variable ? {variable: productSuite.grid_variable} : {}));
    console.warn('[NMAP] gridInfo for', src.id, '=', JSON.stringify(gridInfo));
    const grid = await setupStage('grid-construction', () => makeApglGrid(gridInfo));
    console.warn('[NMAP] apgl grid =', grid, '| type:', grid?.constructor?.name);

    // ── Step C: Determine if this is a forecast or analysis source ──
    //
    // Forecast sources have cycles (init times) and forecast hours.
    // Analysis/observation sources have simple valid times.
    const isForecast = !!(src.entry?.has_cycles || src.cycleTime);
    const isDominant  = src.id === (_currentLoadConfig?.dominantId);

    // ── Step D: Match frame times to available API keys ──
    //
    // For the dominant source (or forecast sources): use catalog fhrs / TimeMatcher.
    // For secondary analysis/obs sources: use the server-side build_map endpoint
    // so window enforcement is consistent with what the timematch API returns.
    const frameValidTimes = new Map();
    let frameToKey;   // Map<number(ms), string(apiKey)>
    if (isForecast && src.cycleTime) {
        frameToKey = await setupStage('time-matching', () => _matchForecastFrames(src, frameTimes, queryParams, frameValidTimes));
    } else if (isDominant) {
        frameToKey = await setupStage('time-matching', () => _matchAnalysisFrames(src, frameTimes, queryParams, frameValidTimes));
    } else {
        frameToKey = await setupStage('time-matching', () => _matchFramesViaApi(src, frameTimes, queryParams, frameValidTimes));
    }

    recordDiagnostic('source-setup-complete', {source: src.id, product: productId, slot: src.uid,
        frameCount: frameToKey.size, durationMs: performance.now() - setupStarted});

    console.warn('[NMAP] frameToKey size =', frameToKey.size, '| entries:', [...frameToKey.entries()].slice(0, 5).map(([ms, k]) => `${new Date(ms).toISOString()} → ${k}`));

    if (!frameToKey.size) {
        console.warn(`[NMAP] No matching times found for source "${src.id}" — skipping`);
        return;
    }

    // ── Step E: Progressive frame loading ──
    //
    // For forecast sources with a single Zarr store, we use a streaming
    // batch endpoint that opens the store once and sends all frames over
    // one HTTP connection.  For analysis/obs sources, we still fetch
    // frames individually (they're separate files).
    //
    // autumnplot-gl's MultiPlotLayer.addField() works after the layer
    // has been added to the map — it uploads the new texture and repaints.
    const namespace = src.uid || src.id;
    const frameEntries = [...frameToKey.entries()];  // [[ms, apiKey], ...]
    const totalFrames = frameEntries.length;
    const frameApiKeys = new Map(frameEntries.map(([frameMs, apiKey]) => [
        _dateToKey(new Date(frameMs)), apiKey,
    ]));

    if (isForecast && src.cycleTime && !src.entry?.has_fhrs) {
        // ────────────────────────────────────────────────────────────────────────────
        // ── STREAMING FORECAST PATH (single-store sources only) ──
        // Sources where all fhrs live in one Zarr store (e.g. HREF).
        // Per-file sources (has_fhrs=true, e.g. ECMWF_HR) fall through
        // to the per-frame path below.
        // Build a fhr→frameKey mapping and use the batch stream endpoint.
        // ────────────────────────────────────────────────────────────────────────────

        const cycleStr = _dateToCycleStr(src.cycleTime);
        const cycleMs  = src.cycleTime.getTime();

        // Ordered list of { fhr, frameKey } matching the frameEntries order
        const fhrMap = frameEntries.map(([frameMs]) => ({
            fhr:      ((frameValidTimes.get(_dateToKey(new Date(frameMs))).getTime() - cycleMs) / 3_600_000),
            frameKey: _dateToKey(new Date(frameMs)),
        }));
        const fhrs = [...new Set(fhrMap.map(f => f.fhr))];
        // Multiple imagery scans can share one matched forecast hour.
        const serverKeyToFrameKeys = new Map();
        for (const frame of fhrMap) {
            const serverKey = `${cycleStr}_f${String(frame.fhr).padStart(3, '0')}`;
            if (!serverKeyToFrameKeys.has(serverKey)) serverKeyToFrameKeys.set(serverKey, []);
            serverKeyToFrameKeys.get(serverKey).push(frame.frameKey);
        }

        console.info(`[NMAP] Streaming ${fhrs.length} forecast frames for "${src.id}" cycle=${cycleStr}`);

        let progressive = null;
        let loaded = 0;

        const preparationOptions = forecastPreparationOptions(src.id, localStorage);
        const componentOptions = componentPipelineOptions(src.id, productId, localStorage);
        const useComponents = Boolean(componentOptions.enabled && src.entry?.zarr_transport && productSuite.make_components);
        const frameBundleOptions = {...forecastFrameBundleOptions(src.id, productId, localStorage, window.location.origin),
            ...(useComponents ? {frameBundles: false} : {})};
        const transportOrigin = frameBundleOptions.zarrTransportOrigin ?? window.location.origin;
        recordDiagnostic('zarr-delivery-config', {source: src.id, product: productId,
            frameBundles: frameBundleOptions.frameBundles,
            frontendOrigin: window.location.origin, transportOrigin,
            frontendProxyBypassed: transportOrigin !== window.location.origin,
            mode: useComponents ? 'component-fields' : frameBundleOptions.frameBundles ? 'frame-bundle' : 'individual-chunks'});
        const {preparationConcurrency} = preparationOptions;
        const modelFrameCache = {
            keys: fhrMap.map(frame => frame.frameKey),
            gpuBytes: _rendererPerformanceConfig?.gpuCacheBytes || 192 * 1024 * 1024,
            maxFrames: _rendererPerformanceConfig?.gpuCacheFrames || Infinity,
            retainLocalFrames: true, maxLocalBytes: 96 * 1024 * 1024, uploadAhead: 2,
            loadFrame: async frameKey => {
                const validTime = frameValidTimes.get(frameKey);
                if (!validTime) return null;
                const fhr = (validTime.getTime() - cycleMs) / 3_600_000;
                const result = await DataClient.fetchForecastFieldsAuto(src.id, dataKeys, cycleStr, fhr,
                    gridInfo, src.entry, {queryParams, apglGrid: grid, ...frameBundleOptions, cacheResult: false});
                return result.fields;
            },
        };
        recordDiagnostic('renderer-optimization-config', {source: src.id, product: productId,
            ..._rendererPerformanceConfig, gpuCacheEnabled: true,
            visibility: document.visibilityState, hardwareConcurrency: navigator.hardwareConcurrency,
            rendererReadinessAwaited: true});

        if (useComponents) {
            const started = performance.now();
            progressive = buildProgressiveComponentLayers(productSuite, grid, namespace);
            for (const layer of progressive.layers) _mountSourceLayer(layer, src);
            _activeMultiLayers.push(...progressive.layers);
            _layerControllers.push(progressive.controller);
            if (progressive.colorbars?.length) _activeColorbars.push(...progressive.colorbars);
            progressive.controller.configureFrameRing(modelFrameCache);
            recordDiagnostic('component-pipeline-start', {source: src.id, product: productId,
                frames: fhrMap.length, maxFrames: componentOptions.maxFrames,
                fetchConcurrency: componentOptions.fetchConcurrency, frameBundles: false,
                components: progressive.componentPlan.components.map(({id, dataKeys}) => ({id, dataKeys}))});
            try {
                await runComponentFramePipeline({
                    frames: fhrMap, components: progressive.componentPlan.components,
                    maxFrames: componentOptions.maxFrames, fetchConcurrency: componentOptions.fetchConcurrency,
                    isCancelled: () => progressive.controller.disposed,
                    fetchField: async ({fhr}, variable) => {
                        const result = await DataClient.fetchForecastFieldsAuto(src.id, [variable], cycleStr, fhr,
                            gridInfo, src.entry, {apglGrid: grid, ...frameBundleOptions,
                                decodeWorker: true, cacheResult: false});
                        return result.fields[variable];
                    },
                    prepareComponent: ({frameKey}, component, fields) => progressive.stageComponent(frameKey, component, fields),
                    publishFrame: async ({frameKey}, fields) => {
                        await progressive.commitComponentFrame(frameKey, fields);
                        if (!loaded) {
                            await progressive.ready();
                            _activeSampler = progressive.controller.getSampler();
                            recordDiagnostic('renderer-first-frame-ready', {source: src.id, key: frameKey,
                                durationMs: performance.now() - started, componentPipeline: true});
                            onFirstFrame?.();
                        }
                        loaded++;
                        onProgress?.(loaded, totalFrames);
                    },
                    onEvent: (type, {frame, ...detail}) => recordDiagnostic(type,
                        {source: src.id, key: frame.frameKey, fhr: frame.fhr, ...detail}),
                });
                recordDiagnostic('component-pipeline-complete', {source: src.id, frames: loaded,
                    durationMs: performance.now() - started});
            } catch (error) {
                recordDiagnostic('component-pipeline-error', {source: src.id, message: error.message});
                throw error;
            } finally {progressive.discardComponentFrames();}
        } else await streamForecastFramesAuto(
            src.id, dataKeys, cycleStr, fhrs, gridInfo,
            // onFrame callback — invoked for each frame as it arrives from the stream
            async ({ fields, gridInfo, key: serverKey }) => {
                const frameKeys = serverKeyToFrameKeys.get(serverKey) || [serverKey];
                for (const frameKey of frameKeys) {
                    if (!progressive) {
                        const bootstrapStarted = performance.now();
                        // First frame: build layers and add to map
                        console.info(`[NMAP] First streamed frame "${frameKey}" — building layers (namespace="${namespace}")`);
                        progressive = await buildProgressiveMultiLayers(
                            productSuite, frameKey, fields, grid, namespace
                        );
                        for (const ml of progressive.layers) {
                            try { _mountSourceLayer(ml, src); }
                            catch (err) { console.error(`[NMAP] FAILED to add layer "${ml.id}":`, err); }
                        }
                        _activeMultiLayers.push(...progressive.layers);
                        _layerControllers.push(progressive.controller);
                        if (progressive.colorbars?.length) _activeColorbars.push(...progressive.colorbars);
                        if (progressive.sampler) _activeSampler = progressive.sampler;
                        progressive.controller.configureFrameRing(modelFrameCache);
                        await progressive.ready();
                        recordDiagnostic('renderer-first-frame-ready', {source: src.id, key: frameKey,
                            durationMs: performance.now() - bootstrapStarted});
                        onFirstFrame?.();
                    } else {
                        // Subsequent frame: append to existing layers
                        await progressive.addFrame(frameKey, fields);
                    }
                    loaded++;
                    onProgress?.(loaded, totalFrames);
                }
            },
            src.entry,
            {
                queryParams,
                apglGrid: grid,
                ...preparationOptions,
                ...frameBundleOptions,
                cacheResult: false,
            },
        );

        if (!progressive) {
            console.warn(`[NMAP] No data loaded for "${src.id}" — skipping layer build`);
            return;
        }

        console.info(`[NMAP] Streamed ${loaded}/${totalFrames} frames for "${src.id}/${productId}"`);
        _sourceUpdateState.push({
            srcId: src.id, addFrame: progressive.addFrame, removeFrame: progressive.removeFrame,
            controller: progressive.controller, isPointObs: false, isForecast, dataKeys,
            productSuite, cycleTime: src.cycleTime ?? null,
            srcEntry: src.entry, gridInfo,
            queryParams,
            frameApiKeys, frameValidTimes,
        });

    } else if (!isForecast) {
        // ────────────────────────────────────────────────────────────────────────────
        // ── ANALYSIS/OBSERVATION STREAMING PATH ──
        // Batch all keys through the analysis_stream endpoint (single HTTP
        // connection, length-prefixed protobuf frames, same wire format as
        // forecast_stream).  Client-side cache is checked first inside
        // DataClient.streamAnalysisFrames so cached frames skip the network.
        // ────────────────────────────────────────────────────────────────────────────

        // Build a one-to-many map: apiKey → [frameKey, ...] so that when multiple
        // dominant frames time-match to the same secondary API key (e.g. MESOANALYSIS_GRID
        // updating only once per hour while radar updates every 2 min), the layer
        // controller gets a frame registered under every dominant key, not just the last.
        const apiKeyToFrameKeys = new Map();
        for (const [frameMs, apiKey] of frameEntries) {
            const frameKey = _dateToKey(new Date(frameMs));
            if (!apiKeyToFrameKeys.has(apiKey)) apiKeyToFrameKeys.set(apiKey, []);
            apiKeyToFrameKeys.get(apiKey).push(frameKey);
        }
        // Deduplicate so we only request each unique API key once from the server.
        const apiKeys = [...apiKeyToFrameKeys.keys()];

        console.info(`[NMAP] Streaming ${apiKeys.length} unique analysis keys (${frameEntries.length} frames) for "${src.id}"`);

        let progressive = null;
        let loaded = 0;

        await streamAnalysisFramesAuto(
            src.id, dataKeys, apiKeys, gridInfo,
            async ({ fields, gridInfo: _gi, key: serverKey }) => {
                // All dominant frameKeys that map to this API key
                const frameKeys = apiKeyToFrameKeys.get(serverKey) || [serverKey];
                const primaryFrameKey = frameKeys[0];
                loaded++;

                if (!progressive) {
                    console.info(`[NMAP] First streamed frame "${primaryFrameKey}" — building layers (namespace="${namespace}")`);
                    try {
                        progressive = await buildProgressiveMultiLayers(
                            productSuite, primaryFrameKey, fields, grid, namespace
                        );
                    } catch (err) {
                        console.warn(`[NMAP] make_layers failed for first frame "${primaryFrameKey}" — will retry with next frame:`, err);
                        // progressive stays null; the next frame will attempt to build the template
                        return;
                    }
                    for (const ml of progressive.layers) {
                        try { _mountSourceLayer(ml, src); }
                        catch (err) { console.error(`[NMAP] FAILED to add layer "${ml.id}":`, err); }
                    }
                    _activeMultiLayers.push(...progressive.layers);
                    _layerControllers.push(progressive.controller);
                    if (progressive.colorbars?.length) _activeColorbars.push(...progressive.colorbars);
                    if (progressive.sampler) _activeSampler = progressive.sampler;
                    onFirstFrame?.();
                    if (src.entry?.gpu_frame_budget_bytes) {
                        progressive.controller.configureFrameRing?.({
                            keys: frameEntries.map(([frameMs]) => _dateToKey(new Date(frameMs))),
                            gpuBytes: src.entry.gpu_frame_budget_bytes,
                            maxFrames: src.entry.gpu_frame_max_frames ?? 4,
                            uploadAhead: src.entry.gpu_upload_ahead_frames ?? 1,
                            loadFrame: async frameKey => {
                                const apiKey = frameApiKeys.get(frameKey);
                                if (!apiKey) return null;
                                const result = await fetchAnalysisFieldsAuto(
                                    src.id, dataKeys, apiKey, gridInfo, src.entry,
                                    {queryParams, apglGrid: grid},
                                );
                                return result.fields;
                            },
                        });
                    }
                } else {
                    await progressive.addFrame(primaryFrameKey, fields);
                }
                // One hourly analysis can cover many scans. Reuse its prepared
                // contours, labels, sampler and GPU buffers for those times.
                for (let i = 1; i < frameKeys.length; i++) {
                    await progressive.addFrameAlias(frameKeys[i], primaryFrameKey);
                }
                onProgress?.(loaded, apiKeys.length);
            },
            src.entry,   // contains zarr_transport + variable_map flags
            {
                queryParams,
                apglGrid: grid,
            },
        );

        if (!progressive) {
            console.warn(`[NMAP] No data loaded for "${src.id}" — skipping layer build`);
            return;
        }

        console.info(`[NMAP] Streamed ${loaded}/${totalFrames} frames for "${src.id}/${productId}"`);
        _sourceUpdateState.push({
            srcId: src.id, addFrame: progressive.addFrame, removeFrame: progressive.removeFrame,
            addFrameAlias: progressive.addFrameAlias,
            controller: progressive.controller, isPointObs: false, isForecast, dataKeys,
            productSuite, cycleTime: src.cycleTime ?? null,
            srcEntry: src.entry, gridInfo,
            queryParams,
            frameApiKeys, frameValidTimes,
        });

    } else {
        // ────────────────────────────────────────────────────────────────────────────
        // ── Per-frame path for per-file forecast sources (e.g. ECMWF_HR) ──
        // These sources have separate .zarr files per forecast hour, so they
        // cannot use the streaming store endpoint and are fetched individually.
        // ────────────────────────────────────────────────────────────────────────────
        const fetchOneFrame = async ([frameMs, apiKey]) => {
            const frameKey = _dateToKey(new Date(frameMs));
            try {
                const result = await fetchAnalysisFieldsAuto(
                    src.id, dataKeys, apiKey, gridInfo, src.entry,
                    { queryParams, apglGrid: grid, cacheResult: false }
                );
                return { frameKey, fields: result.fields };
            } catch (err) {
                console.warn(`[NMAP] Failed to fetch frame ${frameKey} for "${src.id}":`, err.message);
                return { frameKey, fields: null };
            }
        };

        // Fetch the first successful frame
        let firstResult = null;
        let firstIndex = 0;
        for (let i = 0; i < frameEntries.length; i++) {
            const r = await fetchOneFrame(frameEntries[i]);
            if (r.fields) {
                firstResult = r;
                firstIndex = i;
                break;
            }
        }

        if (!firstResult) {
            console.warn(`[NMAP] No data loaded for "${src.id}" — skipping layer build`);
            return;
        }

        // Build progressive MultiPlotLayers from the first frame
        console.info(`[NMAP] First frame "${firstResult.frameKey}" arrived — building layers (namespace="${namespace}")`);
        const progressive = await buildProgressiveMultiLayers(
            productSuite, firstResult.frameKey, firstResult.fields, grid, namespace
        );

        for (const ml of progressive.layers) {
            try { _mountSourceLayer(ml, src); }
            catch (err) { console.error(`[NMAP] FAILED to add layer "${ml.id}":`, err); }
        }

        _activeMultiLayers.push(...progressive.layers);
        _layerControllers.push(progressive.controller);
        if (progressive.colorbars?.length) _activeColorbars.push(...progressive.colorbars);
        if (progressive.sampler) _activeSampler = progressive.sampler;
        progressive.controller.configureFrameRing({
            keys: frameEntries.map(([frameMs]) => _dateToKey(new Date(frameMs))),
            gpuBytes: _rendererPerformanceConfig?.gpuCacheBytes || 192 * 1024 * 1024,
            maxFrames: _rendererPerformanceConfig?.gpuCacheFrames || Infinity,
            retainLocalFrames: true, maxLocalBytes: 96 * 1024 * 1024, uploadAhead: 2,
            loadFrame: async frameKey => {
                const apiKey = frameApiKeys.get(frameKey);
                if (!apiKey) return null;
                const result = await fetchAnalysisFieldsAuto(src.id, dataKeys, apiKey, gridInfo, src.entry,
                    {queryParams, apglGrid: grid, cacheResult: false});
                return result.fields;
            },
        });
        onFirstFrame?.();
        let loaded = 1;
        onProgress?.(loaded, totalFrames);

        // Keep network requests rolling while preparing one frame at a time.
        const remaining = [
            ...frameEntries.slice(0, firstIndex),
            ...frameEntries.slice(firstIndex + 1),
        ];
        await runRollingFramePipeline(
            remaining,
            fetchOneFrame,
            async ({ frameKey, fields }) => {
                if (fields) {
                    await progressive.addFrame(frameKey, fields);
                    loaded++;
                }
                onProgress?.(loaded, totalFrames);
            },
        );

        console.info(`[NMAP] Loaded ${loaded}/${totalFrames} frames for "${src.id}/${productId}" (per-file)`);
        _sourceUpdateState.push({
            srcId: src.id, addFrame: progressive.addFrame, removeFrame: progressive.removeFrame,
            controller: progressive.controller, isPointObs: false, isForecast, dataKeys,
            productSuite, cycleTime: src.cycleTime ?? null,
            srcEntry: src.entry, gridInfo,
            queryParams,
            frameApiKeys, frameValidTimes,
        });
    }
}


// ═════════════════════════════════════════════════════════════════════════════
// GEOMETRY / ALERT POLYGON LOADING PIPELINE
// ═════════════════════════════════════════════════════════════════════════════

/**
 * Load alert polygon data (endpoint_type === 'geometry') for one source
 * across all frame times, then build MultiPlotLayers for looping.
 *
 * The `data_keys` on the product are VTEC phenomenon slugs (e.g. 'flash_flood',
 * 'tornado') or the sentinel '_all' to fetch all phenomena for the source's
 * significance level (Warnings / Watches / Advisories).
 *
 * Each frame fetches one GeoJSON FeatureCollection per slug via:
 *   GET /api/v1/geometries/{sourceId}/features?at=<ISO>&phen=<slug>
 * Slugs are fetched in parallel; all results are combined into a single
 * GeometryComponent PlotLayer by the product's make_layers().
 *
 * Unlike gridded sources, no time-matching against the catalog is performed:
 * the frame times from the dominant source are used directly as `at` values,
 * so the polygons shown always match the active frame's valid time.
 *
 * @param {object} src        - { uid, id, name, color, entry, cycleTime }
 * @param {Date[]} frameTimes - sorted oldest → newest
 */
async function _loadGeometrySource(src, frameTimes, { onFirstFrame, onProgress } = {}) {
    const productId = src.productKey || _pickDefaultProduct(src.id);
    if (!productId) {
        console.warn(`[NMAP] No products available for geometry source "${src.id}" — skipping`);
        return;
    }

    const productSuite = PRODUCT_SUITES[productId];
    const slugs        = productSuite.data_keys;   // e.g. ['flash_flood'] or ['_all']
    const queryParams  = _getSourceQueryParams(src, productSuite);
    const frameMode    = productSuite.frame_mode || (src.entry?.has_fhrs ? 'fhr' : 'valid_time');
    const storedContours = productSuite.transport === 'stored_contours';
    const trackSource = !!src.entry?.track_filters;
    const dominantSource = _currentLoadConfig?.sources.find(s => s.id === _currentLoadConfig.dominantId);
    const dominantMode = PRODUCT_SUITES[dominantSource?.productKey]?.frame_mode;
    const frameValidTimes = new Map();
    const frameApiKeys = storedContours
        ? new Map([...(await _matchForecastFrames(src, frameTimes, queryParams, frameValidTimes))]
            .map(([ms, key]) => [_dateToKey(new Date(ms)), key])) : null;
    if (storedContours) frameTimes = frameTimes.filter(time => frameApiKeys.has(_dateToKey(time)));

    console.info(
        `[NMAP] Geometry source "${src.id}" → product "${productId}" (slugs: [${slugs.join(', ')}])`
    );

    const namespace   = src.uid || src.id;
    const totalFrames = frameTimes.length;

    // Fetch one frame: parallel requests for each slug, build data object.
    const fetchOneFrame = async (frameTime) => {
        const frameKey = _dateToKey(frameTime);
        try {
            const fetchOpts = {
                queryParams,
            };
            if (trackSource) {
                const trackRequest = cycloneFrameRequest(frameMode, frameTime, src.cycleTime, dominantMode);
                if (!trackRequest) return {frameKey, data: Object.fromEntries(slugs.map(slug =>
                    [slug, {type: 'FeatureCollection', features: []}]))};
                Object.assign(fetchOpts, trackRequest);
            } else if (frameMode === 'cycle') {
                fetchOpts.cycle = _dateToCycleStr(frameTime);
            } else if (frameMode === 'fhr' && src.cycleTime instanceof Date) {
                fetchOpts.cycle = _dateToCycleStr(src.cycleTime);
                fetchOpts.fhr = Math.max(0, (((frameValidTimes.get(frameKey) ?? frameTime).getTime() - src.cycleTime.getTime()) / 3_600_000));
            }

            let data = {};
            await Promise.all(slugs.map(async slug => {
                const phen = slug === '_all' ? undefined : slug;
                data[slug] = await DataClient.fetchGeometryFeatures(src.id, frameKey, {
                    phen,
                    ...fetchOpts,
                });
            }));
            // Stored contour preparation is idempotent packing. Compact before
            // diagnostics and buffering, then reuse the same typed coordinates
            // in both the renderer and the bounded local frame cache.
            if (storedContours && productSuite.prepare_data) data = await productSuite.prepare_data(data, null);
            return { frameKey, data };
        } catch (err) {
            console.warn(
                `[NMAP] Failed to fetch geometry frame ${frameKey} for "${src.id}":`,
                err.message
            );
            return { frameKey, data: null };
        }
    };

    // Find first successful frame to bootstrap the progressive layer build.
    let firstResult = null;
    let firstIndex  = 0;
    for (let i = 0; i < frameTimes.length; i++) {
        const r = await fetchOneFrame(frameTimes[i]);
        if (r.data) { firstResult = r; firstIndex = i; break; }
    }

    if (!firstResult) {
        console.warn(`[NMAP] No geometry data loaded for "${src.id}" — skipping layer build`);
        return;
    }

    // Geometry products pass null grid — make_layers() ignores the grid arg.
    console.info(
        `[NMAP] First geometry frame "${firstResult.frameKey}" — building layers (namespace="${namespace}")`
    );
    let previousGeometryData = shareAdjacentGeometryData(null, firstResult.data);
    _recordGeometryFrameDiagnostic(namespace, firstResult.frameKey, previousGeometryData);
    const progressive = await buildProgressiveMultiLayers(
        productSuite, firstResult.frameKey, previousGeometryData, null, namespace
    );

    for (const ml of progressive.layers) {
        try { _mountSourceLayer(ml, src); }
        catch (err) { console.error(`[NMAP] FAILED to add geometry layer "${ml.id}":`, err); }
    }
    _activeMultiLayers.push(...progressive.layers);
    _layerControllers.push(progressive.controller);
    if (progressive.colorbars?.length) _activeColorbars.push(...progressive.colorbars);
    if (progressive.sampler) _activeSampler = progressive.sampler;
    if (storedContours) progressive.controller.configureFrameRing({
        keys: frameTimes.map(_dateToKey), gpuBytes: 192 * 1024 * 1024, maxFrames: 8,
        loadFrame: async key => (await fetchOneFrame(frameKeyValidTime(key))).data,
        ...productSuite.frame_cache,
    });
    onFirstFrame?.();
    let loaded = 1;
    let lastNonEmptyData = _geometryDataHasFeatures(previousGeometryData)
        ? previousGeometryData
        : null;
    onProgress?.(loaded, totalFrames);

    // Keep requests rolling while bounding decoded geometry waiting for preparation.
    const remaining = [
        ...frameTimes.slice(0, firstIndex),
        ...frameTimes.slice(firstIndex + 1),
    ];
    await runRollingFramePipeline(
        remaining,
        fetchOneFrame,
        async ({ frameKey, data }) => {
            if (data) {
                const sharedData = shareAdjacentGeometryData(previousGeometryData, data);
                previousGeometryData = sharedData;
                _recordGeometryFrameDiagnostic(namespace, frameKey, sharedData);
                await progressive.addFrame(frameKey, sharedData);
                if (_geometryDataHasFeatures(sharedData)) lastNonEmptyData = sharedData;
                loaded++;
            }
            onProgress?.(loaded, totalFrames);
        },
        productSuite.frame_pipeline,
    );

    console.info(
        `[NMAP] Loaded ${loaded}/${totalFrames} geometry frames for "${src.id}/${productId}"`
    );
    _sourceUpdateState.push({
        srcId: src.id, addFrame: progressive.addFrame, removeFrame: progressive.removeFrame,
        controller: progressive.controller, isPointObs: false, isGeometry: true, isForecast: storedContours, dataKeys: slugs,
        productSuite, cycleTime: storedContours || trackSource ? src.cycleTime : null,
        trackSource,
        ...(storedContours ? {frameApiKeys, frameValidTimes} : {}),
        queryParams,
        lastNonEmptyData,
        lastGeometryData: previousGeometryData,
    });
}

function _geometryDataHasFeatures(data) {
    if (!data || typeof data !== 'object') return false;
    return Object.values(data).some(value =>
        Array.isArray(value?.features) && value.features.length > 0
    );
}

function _recordGeometryFrameDiagnostic(source, key, data) {
    const stats = ensureGeometryDiagnostics(data);
    if (!stats) return;
    recordDiagnostic('geometry-frame-prepared', {
        source,
        key,
        bytes: stats.retainedBytes,
        geometryLogicalBytes: stats.logicalBytes,
        geometrySharedBytes: stats.sharedBytes,
        featureCount: stats.featureCount,
        coordinateCount: stats.coordinateCount,
        message: `${stats.featureCount} feature(s) · ${stats.coordinateCount} coordinate(s)` +
            (stats.sharedFeatures ? ` · ${stats.sharedFeatures} shared` : ''),
    });
}


// ═════════════════════════════════════════════════════════════════════════════
// POINT OBSERVATION LOADING PIPELINE
// =════════════════════════════════════════════════════════════════════════════

/**
 * Load point observation data (endpoint_type === 'point_obs') for one source
 * across all frame times, then build MultiPlotLayers for looping.
 *
 * Key differences from _loadGriddedSource:
 *   - No grid_info call: UnstructuredGrid is built per-frame from the lat/lon
 *     values embedded in the PointResponse, so moving sources (ships, lightning)
 *     update their point positions on every frame step.
 *   - One raw-range Protobuf request covers every overlapping frame window;
 *     frame selection and age calculation happen locally over the unique pool.
 *   - data_keys are forwarded to the backend `fields=` query param so only
 *     the properties the product's SPConfig references are transferred.
 *
 * @param {object} src        - { uid, id, name, color, entry, cycleTime }
 * @param {Date[]} frameTimes - sorted oldest → newest
 */
async function _loadPointObsSource(src, frameTimes, { onFirstFrame, onProgress } = {}) {
    const sourceStarted = performance.now();
    // ── Step A: Pick product + determine which fields to request ──
    const productId = src.productKey || _pickDefaultProduct(src.id);
    if (!productId) {
        console.warn(`[NMAP] No products available for source "${src.id}" — skipping`);
        return;
    }

    const productSuite = PRODUCT_SUITES[productId];
    // data_keys drive the backend `fields=` filter; only listed properties
    // are returned in each PointObs.variables map.
    const dataKeys = productSuite.data_keys;
    const queryParams = _getSourceQueryParams(src, productSuite);

    console.info(
        `[NMAP] Point source "${src.id}" → product "${productId}" (fields: [${dataKeys.join(', ')}])`
    );

    // ── Step B: Match frame times to available API keys ──
    const matchingStarted = performance.now();
    // Point range loading uses the displayed frame dates as window centers and
    // never dereferences matched API keys. This applies equally to dominant and
    // secondary point sources; empty local windows naturally represent missing
    // secondary data without a separate catalog/build_map round trip.
    const frameToKey = new Map(frameTimes.map(frameTime => [
        frameTime.getTime(),
        _dateToKey(frameTime),
    ]));
    const matchingFinished = performance.now();
    if (!frameToKey.size) {
        console.warn(`[NMAP] No matching times found for source "${src.id}" — skipping`);
        return;
    }

    const namespace    = src.uid || src.id;
    const frameEntries = [...frameToKey.entries()];   // [[ms, apiKey], ...]
    const totalFrames  = frameEntries.length;

    // ── Step C: Fetch one raw range and reconstruct frames locally ──
    // Point windows are centered on the displayed (dominant) frame time. The
    // matched source key only establishes that this source has data near the
    // frame; using it as the center can make window boundaries jitter between
    // frames and cause otherwise-current stations to flicker.
    const catalogPolicy = normalizePointPolicy(src.entry || {});
    const frameSpecs = frameEntries.map(([frameMs]) => ({
        frameKey: _dateToKey(new Date(frameMs)),
        centerMs: frameMs,
    }));
    const requiredRange = pointRangeForFrames(frameSpecs, catalogPolicy);
    const rangeEndIso = pointRangeEndIso(requiredRange.endMs, productSuite);

    let rangeResult;
    let workerFrameResults = null;
    const rangeRequestStarted = performance.now();
    try {
        if (productSuite.live_point_worker === 'lightning-age') {
            try {
                const workerResult = await fetchLightningAgeFramesInWorker({
                    sourceId: src.id,
                    fields: dataKeys,
                    startIso: new Date(requiredRange.startMs).toISOString(),
                    endIso: rangeEndIso,
                    frameSpecs,
                    beforeMinutes: catalogPolicy.beforeMinutes,
                    afterMinutes: catalogPolicy.afterMinutes,
                    binflag: catalogPolicy.binflag,
                    queryParams,
                    limit: productSuite.point_range_page_size ?? productSuite.point_range_limit,
                    paginate: productSuite.point_range_paginate === true,
                });
                workerFrameResults = workerResult.frames;
                rangeResult = {obs_json: [], meta: workerResult.meta, timing: workerResult.timing};
                recordDiagnostic('point-worker-initial', {
                    source: src.id,
                    durationMs: workerResult.timing.workerMs,
                    bytes: workerFrameResults.reduce((sum, frame) => sum + estimateValueBytes(frame.data), 0),
                    workerNetworkMs: workerResult.timing.networkMs,
                    workerDecodeMs: workerResult.timing.decodeMs,
                    workerPrepareMs: workerResult.timing.prepareMs,
                    payloadBytes: workerResult.timing.payloadBytes,
                    message: `${workerResult.timing.points} unique point(s) · ${workerFrameResults.length} packed frame(s)`,
                });
            } catch (workerError) {
                console.warn(
                    `[NMAP] Initial lightning worker failed for "${src.id}"; ` +
                    'falling back to main-thread range preparation:',
                    workerError,
                );
                recordDiagnostic('point-worker-fallback', {
                    source: src.id,
                    message: workerError.message,
                });
            }
        }

        if (!rangeResult) {
            rangeResult = await DataClient.fetchDbPointRange(
                src.id, dataKeys, new Date(requiredRange.startMs),
                productSuite.point_range_minute_resolution ? rangeEndIso : new Date(requiredRange.endMs),
                {queryParams, limit: productSuite.point_range_page_size ?? productSuite.point_range_limit, paginate: productSuite.point_range_paginate === true},
            );
        }
    } catch (err) {
        console.warn(`[NMAP] Failed to fetch point range for "${src.id}":`, err.message);
        return;
    }
    const rangeRequestFinished = performance.now();

    // Response metadata is authoritative. Catalog policy is used to calculate
    // the initial range before that response is available.
    const responsePolicy = normalizePointPolicy({
        ...src.entry,
        ...(rangeResult.meta || {}),
    });
    if (rangeResult.meta?.possibly_truncated === 'true') {
        console.warn(
            `[NMAP] Point range for "${src.id}" reached the API row limit; ` +
            'some loop frames may be incomplete.'
        );
    }

    if (productSuite.renderer === 'temporal-scatterometer') {
        const layerBuildStarted = performance.now();
        const progressive = buildTemporalScatterometerLayers(
            productSuite,
            rangeResult.obs_json,
            frameSpecs,
            responsePolicy,
            namespace,
        );
        for (const layer of progressive.layers) {
            try { _mountSourceLayer(layer, src); }
            catch (err) { console.error(`[NMAP] FAILED to add layer "${layer.id}":`, err); }
        }
        _activeMultiLayers.push(...progressive.layers);
        _layerControllers.push(progressive.controller);
        if (progressive.colorbars?.length) _activeColorbars.push(...progressive.colorbars);
        onFirstFrame?.();
        onProgress?.(totalFrames, totalFrames);
        console.info(`[NMAP timing] Temporal point loop ${src.id}/${productId} prepared`, {
            matchingMs: +(matchingFinished - matchingStarted).toFixed(1),
            requestAndDecodeMs: +(rangeRequestFinished - rangeRequestStarted).toFixed(1),
            layerBuildMs: +(performance.now() - layerBuildStarted).toFixed(1),
            observations: rangeResult.obs_json.length,
            framesPrepared: totalFrames,
            gpuUploadsPerFrameStep: 0,
            sourceTotalMs: +(performance.now() - sourceStarted).toFixed(1),
        });
        _sourceUpdateState.push({
            srcId: src.id,
            addFrame: progressive.addFrame,
            removeFrame: progressive.removeFrame,
            controller: progressive.controller,
            isPointObs: true,
            isForecast: false,
            dataKeys,
            productSuite,
            cycleTime: null,
            queryParams,
            pointPolicy: responsePolicy,
        });
        return;
    }

    const reconstructionStarted = performance.now();
    const dataByFrame = workerFrameResults ? null : buildPointFrames(rangeResult.obs_json, frameSpecs, responsePolicy);
    const frameResults = workerFrameResults || frameSpecs.map(({ frameKey }) => ({frameKey, data: dataByFrame.get(frameKey)}));
    const reconstructionFinished = performance.now();

    // Find a non-empty frame to bootstrap the progressive layer build.
    let firstIndex = frameResults.findIndex(result => result.data?.obs_json?.length || result.data?.lightning_columns?.ages?.length);
    if (firstIndex < 0) firstIndex = frameResults.findIndex(result => result.data);
    const firstResult = firstIndex >= 0 ? frameResults[firstIndex] : null;

    if (!firstResult) {
        console.warn(`[NMAP] No data loaded for "${src.id}" — skipping layer build`);
        return;
    }

    // Build progressive layers (null grid: point products build their own
    // UnstructuredGrid inside make_layers from the obs coords)
    console.info(
        `[NMAP] First point frame "${firstResult.frameKey}" — building layers (namespace="${namespace}")`
    );
    const frameBuildDurations = [];
    let frameBuildStarted = performance.now();
    const progressive = await buildProgressiveMultiLayers(
        productSuite, firstResult.frameKey, firstResult.data, null, namespace
    );
    frameBuildDurations.push({ key: firstResult.frameKey, ms: performance.now() - frameBuildStarted });

    for (const ml of progressive.layers) {
        try { _mountSourceLayer(ml, src); }
        catch (err) { console.error(`[NMAP] FAILED to add layer "${ml.id}":`, err); }
    }
    _activeMultiLayers.push(...progressive.layers);
    _layerControllers.push(progressive.controller);
    if (progressive.colorbars?.length) _activeColorbars.push(...progressive.colorbars);
    if (progressive.sampler) _activeSampler = progressive.sampler;
    onFirstFrame?.();
    let loaded = 1;
    onProgress?.(loaded, totalFrames);

    // All remaining frames are local views over the same decoded pool.
    const remaining = [
        ...frameResults.slice(0, firstIndex),
        ...frameResults.slice(firstIndex + 1),
    ];
    await runRollingFramePipeline(
        remaining,
        result => Promise.resolve(result),
        async ({ frameKey, data }) => {
            if (data) {
                frameBuildStarted = performance.now();
                await progressive.addFrame(frameKey, data);
                frameBuildDurations.push({ key: frameKey, ms: performance.now() - frameBuildStarted });
                loaded++;
            }
            onProgress?.(loaded, totalFrames);
        },
        // Point frames are already local, so there is no benefit to multiple
        // fetch slots; the pipeline is used here for its between-frame yield.
        { networkConcurrency: 1, maxBufferedItems: 1 },
    );

    console.info(`[NMAP] Loaded ${loaded}/${totalFrames} point frames for "${src.id}/${productId}"`);
    const frameBuildTotal = frameBuildDurations.reduce((sum, item) => sum + item.ms, 0);
    const slowestFrame = frameBuildDurations.reduce(
        (slowest, item) => (!slowest || item.ms > slowest.ms) ? item : slowest,
        null,
    );
    console.info(`[NMAP timing] Point loop ${src.id}/${productId} prepared`, {
        matchingMs: +(matchingFinished - matchingStarted).toFixed(1),
        requestAndDecodeMs: +(rangeRequestFinished - rangeRequestStarted).toFixed(1),
        frameReconstructionMs: +(reconstructionFinished - reconstructionStarted).toFixed(1),
        frameLayerBuildTotalMs: +frameBuildTotal.toFixed(1),
        averageFrameLayerBuildMs: +(frameBuildTotal / frameBuildDurations.length).toFixed(1),
        slowestFrame: slowestFrame && { key: slowestFrame.key, ms: +slowestFrame.ms.toFixed(1) },
        observations: rangeResult.timing?.points ?? rangeResult.obs_json.length,
        framesPrepared: frameBuildDurations.length,
        sourceTotalMs: +(performance.now() - sourceStarted).toFixed(1),
    });
    _sourceUpdateState.push({
        srcId: src.id, addFrame: progressive.addFrame, removeFrame: progressive.removeFrame,
        controller: progressive.controller, isPointObs: true, isForecast: false, dataKeys,
        productSuite, cycleTime: null,
        queryParams,
        pointPolicy: responsePolicy,
    });
}


// ═════════════════════════════════════════════════════════════════════════════
// PROFILE OBSERVATION LOADING PIPELINE
// ═════════════════════════════════════════════════════════════════════════════

/**
 * Load profile observation data (endpoint_type === 'profile_obs') across all
 * frame times, then build MultiPlotLayers for looping.
 *
 * Uses the same progressive layer path as point_obs but fetches from
 * /api/v1/db-profiles/{sourceId} and forwards normalized obs_json payloads to
 * profile products.
 *
 * @param {object} src        - { uid, id, name, color, entry, cycleTime }
 * @param {Date[]} frameTimes - sorted oldest → newest
 */
async function _loadProfileObsSource(src, frameTimes, { onFirstFrame, onProgress } = {}) {
    const productId = src.productKey || _pickDefaultProduct(src.id);
    if (!productId) {
        console.warn(`[NMAP] No products available for profile source "${src.id}" — skipping`);
        return;
    }

    const productSuite = PRODUCT_SUITES[productId];
    const queryParams = _getSourceQueryParams(src, productSuite);

    console.info(`[NMAP] Profile source "${src.id}" → product "${productId}"`);

    const isDominant = src.id === (_currentLoadConfig?.dominantId);
    const frameValidTimes = new Map();
    const frameToKey = isDominant
        ? await _matchAnalysisFrames(src, frameTimes, queryParams, frameValidTimes)
        : await _matchFramesViaApi(src, frameTimes, queryParams, frameValidTimes);
    if (!frameToKey.size) {
        console.warn(`[NMAP] No matching times found for profile source "${src.id}" — skipping`);
        return;
    }

    const namespace = src.uid || src.id;
    const frameEntries = [...frameToKey.entries()];
    const totalFrames = frameEntries.length;
    const frameApiKeys = new Map(frameEntries.map(([frameMs, apiKey]) => [
        _dateToKey(new Date(frameMs)), apiKey,
    ]));

    const fetchOneFrame = async ([frameMs, apiKey]) => {
        const frameKey = _dateToKey(new Date(frameMs));
        try {
            const { obs_json } = await DataClient.fetchDbProfiles(src.id, apiKey, {
                queryParams,
            });
            return { frameKey, data: { obs_json } };
        } catch (err) {
            console.warn(`[NMAP] Failed to fetch profile frame ${frameKey} for "${src.id}":`, err.message);
            return { frameKey, data: null };
        }
    };

    let firstResult = null;
    let firstIndex = 0;
    for (let i = 0; i < frameEntries.length; i++) {
        const r = await fetchOneFrame(frameEntries[i]);
        if (r.data) {
            firstResult = r;
            firstIndex = i;
            break;
        }
    }

    if (!firstResult) {
        console.warn(`[NMAP] No profile data loaded for "${src.id}" — skipping layer build`);
        return;
    }

    console.info(`[NMAP] First profile frame "${firstResult.frameKey}" — building layers (namespace="${namespace}")`);
    const progressive = await buildProgressiveMultiLayers(
        productSuite, firstResult.frameKey, firstResult.data, null, namespace
    );

    for (const ml of progressive.layers) {
        try { _mountSourceLayer(ml, src); }
        catch (err) { console.error(`[NMAP] FAILED to add layer "${ml.id}":`, err); }
    }
    _activeMultiLayers.push(...progressive.layers);
    _layerControllers.push(progressive.controller);
    if (progressive.colorbars?.length) _activeColorbars.push(...progressive.colorbars);
    if (progressive.sampler) _activeSampler = progressive.sampler;
    onFirstFrame?.();

    let loaded = 1;
    onProgress?.(loaded, totalFrames);

    const remaining = [
        ...frameEntries.slice(0, firstIndex),
        ...frameEntries.slice(firstIndex + 1),
    ];
    await runRollingFramePipeline(
        remaining,
        fetchOneFrame,
        async ({ frameKey, data }) => {
            if (data) {
                await progressive.addFrame(frameKey, data);
                loaded++;
            }
            onProgress?.(loaded, totalFrames);
        },
    );

    console.info(`[NMAP] Loaded ${loaded}/${totalFrames} profile frames for "${src.id}/${productId}"`);
    _sourceUpdateState.push({
        srcId: src.id, addFrame: progressive.addFrame, removeFrame: progressive.removeFrame,
        controller: progressive.controller, isPointObs: true, isProfileObs: true, isForecast: false, dataKeys: [],
        productSuite, cycleTime: null,
        queryParams,
        frameApiKeys, frameValidTimes,
    });
}


// ═════════════════════════════════════════════════════════════════════════════
// TIME MATCHING
// ═════════════════════════════════════════════════════════════════════════════
//
// The challenge: the LayerManager gives us frame times as Date objects,
// but the API expects specific key strings (like "20260227_0000" or
// "2025030218_f006").  Different sources have different key formats.
//
// Our approach:
//   1. Fetch the available times catalog for the source (with full metadata)
//   2. Parse the valid_time strings into Date objects
//   3. Use TimeMatcher to find the nearest available time for each frame
//   4. Return the matched API key string

/**
 * Match frame times to an analysis/observation source's available times.
 *
 * @param {object} src - Source config from LayerManager
 * @param {Date[]} frameTimes - Frame times to match
 * @returns {Promise<Map<number, string>>} Map from frame ms → API key string
 */
/**
 * Match frame times to a secondary source using the server-side build_map
 * endpoint.  This enforces the same 1-hour window as the timematch API so
 * secondary sources never show stale data when the dominant source advances
 * beyond the secondary archive.
 *
 * Falls back to client-side _matchAnalysisFrames if the API call fails.
 *
 * @param {object} src        - Source config from LayerManager
 * @param {Date[]} frameTimes - Frame times (dominant valid times) to match
 * @returns {Promise<Map<number, string>>} Map from frame ms → matched API key string
 */
async function _matchFramesViaApi(src, frameTimes, queryParams, frameValidTimes = new Map()) {
    const dominantId = _currentLoadConfig?.dominantId;
    if (!dominantId || !frameTimes.length) {
        return _matchAnalysisFrames(src, frameTimes, queryParams, frameValidTimes);
    }

    const frameKeys = frameTimes.map(_dateToKey);
    try {
        const tmResult = await CatalogClient.buildTimemap(
            dominantId,
            [src.id],
            frameKeys,
            1.0,   // 1-hour window — matches the server-side default
        );
        const timemap = tmResult.map ?? {};
        const result  = new Map();
        for (const frameTime of frameTimes) {
            const frameKey    = _dateToKey(frameTime);
            const matchedKey  = timemap[frameKey]?.[src.id] ?? null;
            if (matchedKey) {
                result.set(frameTime.getTime(), matchedKey);
                const matchedTime = tmResult.matched_times?.[frameKey]?.[src.id];
                const sourceTime = matchedTime ? new Date(matchedTime) : frameKeyValidTime(matchedKey);
                if (sourceTime) frameValidTimes.set(frameKey, sourceTime);
            }
        }
        console.info(
            `[NMAP] _matchFramesViaApi("${src.id}"): ${result.size}/${frameTimes.length} frames matched via build_map`
        );
        return result;
    } catch (err) {
        console.warn(
            `[NMAP] build_map failed for "${src.id}", falling back to client matching:`, err.message
        );
        return _matchAnalysisFrames(src, frameTimes, queryParams, frameValidTimes);
    }
}

async function _matchAnalysisFrames(src, frameTimes, queryParams, frameValidTimes = new Map()) {
    const result = new Map();
    if (!frameTimes.length) return result;

    // Fetch available times with full metadata from the API
    const toleranceMs = 60 * 60 * 1000;
    const timeObjects = await CatalogClient.listTimesInRange(src.id, {
        after: new Date(Math.min(...frameTimes.map(t => t.getTime())) - toleranceMs).toISOString(),
        before: new Date(Math.max(...frameTimes.map(t => t.getTime())) + toleranceMs).toISOString(),
        queryParams,
    });
    console.warn(`[NMAP] _matchAnalysisFrames("${src.id}"): got ${timeObjects.length} time objects from API`);
    if (timeObjects.length) {
        console.warn(`[NMAP]   first time:`, timeObjects[0]);
        console.warn(`[NMAP]   last time:`, timeObjects[timeObjects.length - 1]);
    }
    if (!timeObjects.length) {
        console.warn(`[NMAP] No available times for source "${src.id}"`);
        return result;
    }

    // Build a lookup table: millisecond timestamp → time object
    // (Like a Python dict: { date.timestamp() * 1000: time_obj })
    const timeByMs = new Map();
    const candidateDates = [];
    for (const t of timeObjects) {
        const date = new Date(t.valid_time);
        if (Number.isFinite(date.getTime())) {
            timeByMs.set(date.getTime(), t);
            candidateDates.push(date);
        }
    }

    // Use TimeMatcher to find the nearest available time for each frame.
    // Keep fallback matching consistent with the server's one-hour window.
    const TOLERANCE_MS = toleranceMs;

    for (const frameTime of frameTimes) {
        const match = window.TimeMatcher.findNearest(frameTime, candidateDates, {
            mode: 'nearest',
            toleranceMs: TOLERANCE_MS,
        });
        if (match.matched && match.matchedTime) {
            const timeObj = timeByMs.get(match.matchedTime.getTime());
            if (timeObj) {
                result.set(frameTime.getTime(), timeObj.key);
                frameValidTimes.set(_dateToKey(frameTime), new Date(timeObj.valid_time));
            }
        }
    }

    return result;
}

/**
 * Match frame times to a forecast source's cycle/fhr combinations.
 *
 * For forecast data, each frame's valid time = cycleTime + fhr * 3600000.
 * We fetch available forecast hours for the cycle and match accordingly.
 *
 * @param {object} src - Source config (must have src.cycleTime as Date)
 * @param {Date[]} frameTimes - Frame times to match
 * @returns {Promise<Map<number, string>>} Map from frame ms → API key string
 */
async function _matchForecastFrames(src, frameTimes, queryParams, frameValidTimes = new Map()) {
    const result = new Map();
    const cycleStr = _dateToCycleStr(src.cycleTime);

    try {
        // Fetch available forecast hours: { fhrs: [0,1,2,...], keys: [...] }
        const fhrData = await CatalogClient.listFhrs(src.id, cycleStr, {
            queryParams,
        });

        // Build a map: validTime (ms) → API key
        const validTimeToKey = new Map();
        for (let i = 0; i < fhrData.fhrs.length; i++) {
            const validMs = src.cycleTime.getTime() + fhrData.fhrs[i] * 3_600_000;
            validTimeToKey.set(validMs, fhrData.keys[i]);
        }

        if (src.entry?.forecast_inventory) {
            for (const frameTime of frameTimes) {
                const key = validTimeToKey.get(frameTime.getTime());
                if (key) {
                    result.set(frameTime.getTime(), key);
                    frameValidTimes.set(_dateToKey(frameTime), new Date(frameTime));
                }
            }
            return result;
        }

        // Time-match with 1.5-hour tolerance for forecast data
        const candidateDates = [...validTimeToKey.keys()].map(ms => new Date(ms));
        const TOLERANCE_MS = 1.5 * 60 * 60 * 1000;

        for (const frameTime of frameTimes) {
            const match = window.TimeMatcher.findNearest(frameTime, candidateDates, {
                mode: 'nearest',
                toleranceMs: TOLERANCE_MS,
            });
            if (match.matched && match.matchedTime) {
                const key = validTimeToKey.get(match.matchedTime.getTime());
                if (key) {
                    result.set(frameTime.getTime(), key);
                    frameValidTimes.set(_dateToKey(frameTime), match.matchedTime);
                }
            }
        }
    } catch (err) {
        console.warn(
            `[NMAP] Failed to fetch fhrs for "${src.id}" cycle ${cycleStr}:`,
            err.message
        );
    }

    return result;
}


// ═════════════════════════════════════════════════════════════════════════════
// FRAME MANAGEMENT — stepping through timeline frames
// ═════════════════════════════════════════════════════════════════════════════

/**
 * Set the current frame index and update everything.
 *
 * This is the function that makes looping work:
 *   1. Updates _currentFrameIdx
 *   2. Calls setKey() on every MultiPlotLayer controller
 *   3. autumnplot-gl swaps the GPU texture (no flicker!)
 *   4. Updates the frame time display
 *
 * @param {number} idx - Frame index (0 = oldest, length-1 = newest)
 */
function _setFrame(idx) {
    if (!_frameTimes.length) {
        _currentFrameIdx = -1;
        _updateFrameDisplay();
        return;
    }

    // Clamp to valid range
    _currentFrameIdx = Math.max(0, Math.min(_frameTimes.length - 1, idx));

    // Tell each source's MultiPlotLayer controller to switch to this frame
    const key = _frameKeys[_currentFrameIdx];
    const renderStarted = performance.now();
    const loadingControllers = new Set(_loadingSourceContext
        ? _layerControllers.slice(_loadingSourceContext.controllerStart) : []);
    _activeSampler = null;
    for (const ctrl of _layerControllers) {
        if (ctrl.sourceVisible === false) {ctrl.hide?.(); continue;}
        ctrl.setPreloadEnabled?.(document.visibilityState !== 'hidden' && !_sourceConfigurationLoading && _playbackMode !== 'pause');
        if (loadingControllers.has(ctrl)
            && !_activeMultiLayers.slice(_loadingSourceContext.layerStart).some(layer => layer.fields?.has(key))) {
            ctrl.hide?.();
            continue;
        }
        // Only set the key if this controller has data for that frame.
        // (Some sources might be missing certain frames due to time matching.)
        if (ctrl.keys.includes(key)) {
            ctrl.setKey(key);
            // Swap the active sampler to whichever frame is now displayed.
            // Geometry products (alerts) return a per-frame sampler closure.
            const s = ctrl.getSampler?.();
            if (s) _activeSampler = s;
        } else {
            // No data for this frame — hide the layer so the previous frame
            // doesn't linger on screen.  MultiPlotLayer.render() is a no-op
            // when field_key is null.
            ctrl.hide?.();
        }
    }

    _updateFrameDisplay();
    _updateMapTitle(_frameTimes[_currentFrameIdx]);

    // MapLibre's render event marks completion of the next map render pass.
    // This measures UI-visible frame-switch latency (not a GPU timer query).
    _map.once('render', () => {
        const elapsed = performance.now() - renderStarted;
        if (!_loopRenderTiming || _loopRenderTiming.seen.has(key)) return;
        _loopRenderTiming.seen.add(key);
        _loopRenderTiming.samples.push(elapsed);
        if (_loopRenderTiming.seen.size === _frameKeys.length) {
            const samples = _loopRenderTiming.samples;
            const total = samples.reduce((sum, value) => sum + value, 0);
            console.info('[NMAP timing] Full playback loop render summary', {
                frames: samples.length,
                elapsedWallMs: +(performance.now() - _loopRenderTiming.started).toFixed(1),
                renderLatencyTotalMs: +total.toFixed(1),
                averageRenderLatencyMs: +(total / samples.length).toFixed(1),
                minRenderLatencyMs: +Math.min(...samples).toFixed(1),
                maxRenderLatencyMs: +Math.max(...samples).toFixed(1),
            });
            _loopRenderTiming = null;
        }
    });
}

/**
 * Step forward or backward by `delta` frames, wrapping around at the ends.
 */
function _stepFrame(delta) {
    if (!_frameTimes.length) return;
    let next = _currentFrameIdx + delta;
    if (next < 0) next = _frameTimes.length - 1;         // wrap to end
    if (next >= _frameTimes.length) next = 0;             // wrap to start
    _setFrame(next);
}

/**
 * Update the frame time display in the toolbar.
 * Shows: "DD Mon YYYY HH:MM UTC [N/Total]"
 */
function _updateFrameDisplay() {
    const box = document.getElementById('frame-time-box');
    if (box) {
        box.classList.toggle('is-loading', !!_frameLoadProgress);
        box.setAttribute('aria-busy', String(!!_frameLoadProgress));
        const percent = _frameLoadProgress?.total
            ? Math.min(100, Math.round(100 * _frameLoadProgress.complete / _frameLoadProgress.total)) : 0;
        box.style.setProperty('--frame-load-progress', `${percent}%`);
        const status = box.querySelector('#frame-load-status');
        if (status) status.textContent = _frameLoadProgress ? `${_frameLoadProgress.label} ${percent}%` : '';
    }
    if (!_frameTimeEl) return;
    const cur = (_currentFrameIdx >= 0 && _currentFrameIdx < _frameTimes.length)
        ? _frameTimes[_currentFrameIdx]
        : null;

    if (!cur) {
        _frameTimeEl.textContent = '--';
        return;
    }

    const pad = n => String(n).padStart(2, '0');
    const months = ['Jan','Feb','Mar','Apr','May','Jun',
                    'Jul','Aug','Sep','Oct','Nov','Dec'];
    _frameTimeEl.textContent =
        `${pad(cur.getUTCDate())} ${months[cur.getUTCMonth()]} ${cur.getUTCFullYear()} ` +
        `${pad(cur.getUTCHours())}:${pad(cur.getUTCMinutes())} UTC ` +
        `[${_currentFrameIdx + 1}/${_frameTimes.length}]`;
}

/** Set the frame display to arbitrary text (e.g. "Loading...") */
function _setFrameDisplayText(text) {
    if (_frameTimeEl) _frameTimeEl.textContent = text;
}


// ─── Playback (looping) ──────────────────────────────────────────────────────

const _timelinePlayback = createTimelinePlayback({
    getKeys: () => _frameKeys,
    getIndex: () => _currentFrameIdx,
    dwellMs: () => PLAY_INTERVAL_MS,
    endPauseMs: () => END_OF_LOOP_PAUSE_MS,
    visible: () => document.visibilityState !== 'hidden',
    async prepare(idx, direction) {
        const key = _frameKeys[idx];
        _layerControllers.forEach(ctrl => ctrl.setPlaybackPolicy?.({dwellMs: PLAY_INTERVAL_MS, direction}));
        const ready = await Promise.all(_layerControllers.filter(ctrl => ctrl.sourceVisible !== false).map(ctrl =>
            ctrl.keys.includes(key) ? (ctrl.prepareKey?.(key) ?? true) : true));
        return ready.every(Boolean);
    },
    show: idx => _setFrame(idx),
    onMode(mode) {
        _playbackMode = mode;
        _layerControllers.forEach(ctrl => {
            if (mode === 'pause') ctrl.cancelPreparation?.();
            ctrl.setPreloadEnabled?.(mode !== 'pause' && document.visibilityState !== 'hidden' && !_sourceConfigurationLoading);
        });
        _loopRenderTiming = mode === 'pause' ? null : {started: performance.now(), seen: new Set(), samples: []};
    },
    onError(error) {recordDiagnostic('playback-frame-error', {message: String(error)});},
});

function _stopPlayback() {_timelinePlayback.stop();}
function _togglePlayback(mode) {_timelinePlayback.toggle(mode);}


// ═════════════════════════════════════════════════════════════════════════════
// MAP LAYER MANAGEMENT
// ═════════════════════════════════════════════════════════════════════════════

/** Remove all active layers from the map and reset tracking state. */
function _clearActiveLayers() {
    _stopPlayback();
    _layerControllers.forEach(controller => controller.dispose?.());

    // Remove each MultiPlotLayer from MapLibre
    for (const ml of _activeMultiLayers) {
        try {
            if (_map.getLayer(ml.id)) _map.removeLayer(ml.id);
        } catch (e) { /* best-effort cleanup */ }
    }

    _retainedSources.clear();
    _sourceUpdateState = [];
    _activeMultiLayers = [];
    _layerControllers  = [];
    _activeColorbars   = [];
    _activeSampler     = null;
    if (_samplerPopupEl) _samplerPopupEl.classList.add('hidden');
    _frameTimes        = [];
    _frameKeys         = [];
    _currentFrameIdx   = -1;
    _loopRenderTiming  = null;

    // Hide the title panel (keep it in the DOM for reuse on next load)
    if (_titleEl) {
        _titleEl.style.display = 'none';
        _titleEl.innerHTML = '';
    }

    _updateFrameDisplay();
}

/** Render colorbar SVGs in the bottom panel. */
function _renderColorbars() {
    if (!_colorbarContainer || !_colorbarPanel) return;
    _colorbarContainer.innerHTML = '';

    if (_activeColorbars.length) {
        _activeColorbars.forEach(cb => _colorbarContainer.appendChild(cb));
        _colorbarPanel.classList.remove('hidden');
    } else {
        _colorbarPanel.classList.add('hidden');
    }
}

/**
 * Ensure the map-title panel element exists inside the map container.
 *
 * Uses CSS `position: absolute` relative to `#map` so the panel is always
 * locked to the bottom-center of the visible map viewport.  It does NOT
 * move when the user pans or zooms — unlike a MapLibre Marker.
 *
 * Called once when the first frame of a new load session is ready.
 */
function _createTitleEl() {
    if (_titleEl) {
        // Already attached from a previous load — just make sure it's visible.
        return;
    }
    const el = document.createElement('div');
    el.id = 'map-title-panel';
    el.style.display = 'none';
    el.addEventListener('click', event => {
        const button = event.target.closest('button[data-source-slot]');
        if (!button) return;
        event.stopPropagation();
        const group = _retainedSources.get(button.dataset.sourceSlot);
        if (group) _setSourceVisibility(group.slot, !group.visible);
    });
    // Append inside the MapLibre container so it is clipped by the map bounds
    // and sits at `position: absolute` bottom-center via CSS.
    _map.getContainer().appendChild(el);
    _titleEl = el;
}

/**
 * Rebuild the stacked title lines for the given valid time and push them
 * into the title marker element.
 *
 * One title line is produced per active source (in load order).  Products
 * without a `title` template fall back to an auto-generated line using the
 * product's `label` plus the appropriate time prefix.
 *
 * @param {Date|undefined} validTime - The current frame's valid time.
 */
function _updateMapTitle(validTime) {
    if (!_titleEl) return;

    if (!validTime || !Number.isFinite(validTime?.getTime())) {
        _titleEl.style.display = 'none';
        return;
    }

    const lines = [];
    for (const state of _sourceUpdateState) {
        const suite = state.productSuite;
        if (!suite) continue;
        const sourceTime = sourceFrameValidTime(state, validTime, _frameKeys[_currentFrameIdx]);
        if (!sourceTime) continue;

        // Resolve template: explicit > auto-generate from label
        let template = suite.title ?? null;
        if (!template) {
            const label = suite.label ?? '';
            if (state.isForecast && state.cycleTime) {
                template = `{cycle_YYYY}-{cycle_MM}-{cycle_DD}  {cycle_HH}z  {source}  F{fhr3}  ${label}`;
            } else {
                template = `{valid_YYYY}-{valid_MM}-{valid_DD}  {valid_HH}{valid_mm} UTC  {source}  ${label}`;
            }
        }

        // Compute forecast hour from valid–cycle delta (rounded to nearest hour)
        let fhr = null;
        if (state.isForecast && state.cycleTime) {
            fhr = ((sourceTime.getTime() - state.cycleTime.getTime()) / 3_600_000);
        }

        const line = resolveTitle(template, {
            validTime: sourceTime,
            cycleTime: state.cycleTime ?? null,
            fhr,
            sourceId: state.srcId,
        });

        if (line) lines.push({text: line, slot: state.sourceSlotId, visible: state.sourceVisible !== false});
    }

    if (lines.length === 0) {
        _titleEl.style.display = 'none';
    } else {
        _titleEl.style.display = '';
        const focusedSlot = document.activeElement?.closest?.('button[data-source-slot]')?.dataset.sourceSlot;
        _titleEl.innerHTML = lines
            .map(line => `<button type="button" class="map-title-line${line.visible ? '' : ' is-source-hidden'}" ` +
                `data-source-slot="${_escHtml(String(line.slot ?? ''))}" aria-pressed="${line.visible}" ` +
                `title="${line.visible ? 'Hide' : 'Show'} this product">${_escHtml(line.text)}</button>`)
            .join('');
        if (focusedSlot) [..._titleEl.querySelectorAll('button')].find(button => button.dataset.sourceSlot === focusedSlot)?.focus({preventScroll: true});
    }
}

/** Set up mouse-move readout showing lat/lon + sampled data values. */
function _setupReadout() {
    if (_mousemoveHandler) {
        _map.off('mousemove', _mousemoveHandler);
        _mousemoveHandler = null;
    }
    if (_mousemoveRaf !== null) {
        cancelAnimationFrame(_mousemoveRaf);
        _mousemoveRaf = null;
    }
    _pendingMouseEvent = null;

    const sampleMouseEvent = (ev) => {
        const coord = ev.lngLat.wrap();
        const lat = coord.lat.toFixed(2);
        const lon = coord.lng.toFixed(2);
        let text = `${lat}°N ${lon}°E`;

        // Collect results from every active controller that has a sampler for
        // the current key.  Also fall back to the legacy _activeSampler for
        // products that don't yet expose getSampler().
        /** @type {Array<{key: string, val: *}>} */
        const hits = [];

        for (const ctrl of _layerControllers) {
            if (ctrl.sourceVisible === false) continue;
            const sampler = ctrl.getSampler?.();
            if (!sampler) continue;
            try {
                const result = sampler(coord.lng, coord.lat, { zoom: _map.getZoom() });
                if (result) {
                    for (const [k, v] of Object.entries(result)) hits.push({ key: k, val: v });
                }
            } catch (_) { /* can fail at map edges */ }
        }

        // Legacy fallback — samplers from non-progressive paths
        if (hits.length === 0 && _activeSampler) {
            try {
                const result = _activeSampler(coord.lng, coord.lat, { zoom: _map.getZoom() });
                if (result) {
                    for (const [k, v] of Object.entries(result)) hits.push({ key: k, val: v });
                }
            } catch (_) { /* ignore */ }
        }

        if (hits.length) {
            const parts = hits.map(({ key, val }) =>
                Array.isArray(val)
                    ? `${key}: ${val[0].toFixed(0)}/${val[1].toFixed(0)}`
                    : typeof val === 'string'
                        ? `${key}: ${val}`
                        : `${key}: ${val.toFixed(1)}`
            );
            text += ` | ${parts.join(', ')}`;
        }

        // ── Cursor popup ─────────────────────────────────────────────────────
        if (_samplerEnabled && _samplerPopupEl) {
            const coordinateRow = `<div class="sp-row sp-coordinate"><span class="sp-key">Location:</span><span class="sp-val">${text.split(' | ')[0]}</span></div>`;
            const valueRows = hits.map(({ key, val }) => {
                    let display;
                    if (Array.isArray(val)) {
                        display = `${val[0].toFixed(0)} / ${val[1].toFixed(0)}`;
                    } else if (typeof val === 'string') {
                        display = val;
                    } else {
                        display = val.toFixed(1);
                    }
                    return `<div class="sp-row"><span class="sp-key">${key}:</span><span class="sp-val">${display}</span></div>`;
                }).join('');
            _samplerPopupEl.innerHTML = coordinateRow + valueRows;

            // Position the popup at the raw pixel position of the mouse.
            const px = ev.originalEvent;
            _samplerPopupEl.style.left = `${px.clientX}px`;
            _samplerPopupEl.style.top  = `${px.clientY}px`;
            _samplerPopupEl.classList.remove('hidden');
        }
    };

    _mousemoveHandler = (ev) => {
        // MapLibre may emit several mousemove events within one display frame.
        // Retain only the newest cursor position so gridded and polygon
        // samplers run no more than once per animation frame.
        _pendingMouseEvent = ev;
        if (_mousemoveRaf !== null) return;
        _mousemoveRaf = requestAnimationFrame(() => {
            _mousemoveRaf = null;
            const pending = _pendingMouseEvent;
            _pendingMouseEvent = null;
            if (pending) sampleMouseEvent(pending);
        });
    };

    // Hide popup when mouse leaves the map
    _map.on('mouseout', () => {
        _pendingMouseEvent = null;
        if (_samplerPopupEl) _samplerPopupEl.classList.add('hidden');
    });

    _map.on('mousemove', _mousemoveHandler);
}

/**
 * Start listening for SSE new-data events and wire them to frame appending.
 *
 * Connects to /api/v1/events/data (EventSource, text/event-stream).
 * When a "new_data" event arrives for the dominant source we fetch the new
 * frame, time-match secondaries via the build_map API, append all frames,
 * then drop the oldest to keep the frame count constant.
 */
function _startAutoUpdate() {
    _autoUpdateActive = true;
    if (_autoUpdateSse) return;  // already running

    const es = new EventSource('/api/v1/events/data');
    _autoUpdateSse = es;

    es.addEventListener('connected', () => {
        console.warn('[NMAP] Auto-update SSE connected');
    });

    es.addEventListener('new_data', (ev) => {
        let payload;
        try { payload = JSON.parse(ev.data); } catch (err) { console.warn('[NMAP] SSE parse error:', err); return; }
        console.warn('[NMAP] SSE new_data received:', payload);
        recordDiagnostic('auto-update-event', {
            source: payload?.source_id, key: payload?.key,
            message: payload?.valid_time,
        });
        _handleNewDataEvent(payload);
    });

    es.addEventListener('message', (ev) => {
        // Fallback: some proxies strip the event: line, routing named events as 'message'
        console.warn('[NMAP] SSE message (unnamed event):', ev.data);
    });

    es.addEventListener('heartbeat', () => {
        console.warn('[NMAP] SSE heartbeat');
    });

    es.onerror = (err) => {
        console.warn('[NMAP] Auto-update SSE error — will reconnect automatically', err);
        // EventSource reconnects automatically; no manual action needed
    };

    console.info('[NMAP] Auto-update started (SSE)');
}

function _setAutoUpdateEnabled(enabled) {
    if (enabled) _startAutoUpdate();
    else _stopAutoUpdate();
    const button = document.querySelector('#btn-autoupdate');
    if (button) {
        button.classList.toggle('active', Boolean(enabled));
        button.title = enabled ? 'Auto-Update (on)' : 'Auto-Update (off)';
    }
}

function _getFrameDiagnostics() {
    const memoryContext = {};
    const layers = _activeMultiLayers.map(layer => layer.getFrameDiagnostics?.(memoryContext)).filter(Boolean);
    const frameCaches = _layerControllers.map(controller => controller.getFrameCacheDiagnostics?.(memoryContext)).filter(Boolean);
    const localFrameCacheCpuBytes = frameCaches.reduce((sum, cache) => sum + cache.cpuBytes, 0);
    const cpuBytes = layers.reduce((sum, item) => sum + item.cpuBytes, 0) + localFrameCacheCpuBytes;
    const gpuResources = layers.reduce((sum, item) => sum + item.gpuResources, 0);
    const gpuBytes = layers.reduce((sum, item) => sum + (item.gpuBytes || 0), 0);
    const cpuReleasedBytes = layers.reduce((sum, item) => sum + (item.cpuReleasedBytes || 0), 0);
    const geometry = _layerControllers.reduce((totals, controller) => {
        const item = controller.getGeometryDiagnostics?.();
        if (!item) return totals;
        totals.frameCount += item.frameCount || 0;
        totals.featureCount += item.featureCount || 0;
        totals.coordinateCount += item.coordinateCount || 0;
        totals.logicalBytes += item.logicalBytes || 0;
        totals.sharedBytes += item.sharedBytes || 0;
        totals.retainedBytes += item.retainedBytes || 0;
        return totals;
    }, {frameCount: 0, featureCount: 0, coordinateCount: 0, logicalBytes: 0, sharedBytes: 0, retainedBytes: 0});
    const caches = DataClient.getAllCacheStats();
    return {
        timelineFrames: _frameKeys.length,
        layerFrames: layers.reduce((sum, item) => sum + item.frameCount, 0),
        stagedLayerFrames: layers.reduce((sum, item) => sum + (item.stagedFrameCount || 0), 0),
        localFrameCache: {frameCount: frameCaches.reduce((sum, cache) => sum + cache.frameCount, 0),
            additionalCpuBytes: localFrameCacheCpuBytes, caches: frameCaches},
        pageVisibility: document.visibilityState,
        deferredLiveUpdates: _liveUpdates.size,
        cpuTypedArrayBytes: cpuBytes,
        gpuResourceCount: gpuResources,
        gpuResourceBytes: gpuBytes,
        unmeasuredGpuResources: layers.reduce((sum, item) => sum + (item.unmeasuredGpuResources || 0), 0),
        cpuReleasedAfterUploadBytes: cpuReleasedBytes,
        geometry,
        caches,
        totalCacheBytes: Object.values(caches).reduce((sum, cache) => sum + (cache.bytes || 0), 0),
        browserMemory: performance.memory ? {
            usedJSHeapSize: performance.memory.usedJSHeapSize,
            totalJSHeapSize: performance.memory.totalJSHeapSize,
        } : null,
        layers,
    };
}

/** Stop the SSE connection and disable auto-update. */
function _stopAutoUpdate() {
    _autoUpdateActive = false;
    _liveUpdates.clear();
    if (_autoUpdateSse) {
        _autoUpdateSse.close();
        _autoUpdateSse = null;
    }
    console.info('[NMAP] Auto-update stopped');
}

/**
 * Called for every SSE "new_data" event.
 * Only acts when the event is for the currently dominant source.
 */
function _handleNewDataEvent(payload) {
    console.warn('[NMAP] SSE _handleNewDataEvent: active=', _autoUpdateActive,
        '| configDominant=', _currentLoadConfig?.dominantId,
        '| payloadSource=', payload?.source_id,
        '| stateEntries=', _sourceUpdateState.length);
    if (!_currentLoadConfig) { console.warn('[NMAP] Auto-update blocked: no load config'); return; }
    if (payload.source_id !== _currentLoadConfig.dominantId) {
        console.warn(`[NMAP] Auto-update blocked: source_id mismatch — got "${payload.source_id}", dominant is "${_currentLoadConfig.dominantId}"`);
        return;
    }
    if (!_autoUpdateActive) { console.warn('[NMAP] Auto-update blocked: not active'); return; }

    _liveUpdates.push(payload);
}

async function _fetchLivePointUpdate(secState, key, newDate) {
    const pointFetchStarted = performance.now();
    const liveFrame = await fetchLivePointFrame({
        sourceId: secState.srcId,
        frameKey: key,
        centerTime: newDate,
        dataKeys: secState.dataKeys,
        pointPolicy: secState.pointPolicy,
        productSuite: secState.productSuite,
        queryParams: secState.queryParams,
        fetchRange: DataClient.fetchDbPointRange,
    });
    recordDiagnostic('auto-update-point-fetch', {
        source: secState.srcId, key,
        bytes: estimateValueBytes(liveFrame.data),
        durationMs: performance.now() - pointFetchStarted,
        workerMs: liveFrame.timing?.workerMs,
        workerNetworkMs: liveFrame.timing?.networkMs,
        workerDecodeMs: liveFrame.timing?.decodeMs,
        workerPrepareMs: liveFrame.timing?.prepareMs,
        payloadBytes: liveFrame.timing?.payloadBytes,
        message: `${liveFrame.timing?.points ?? liveFrame.data?.obs_json?.length ?? 0} point(s)${liveFrame.timing ? ` · worker decode ${liveFrame.timing.decodeMs.toFixed(0)} ms` : ''}${secState.productSuite.cache_live_point_ranges === false ? ' · uncached live range' : ''}`,
    });
    return liveFrame;
}

/**
 * Fetch and append a new dominant-source frame (plus time-matched secondary frames),
 * then drop the oldest frame to keep the total frame count constant.
 *
 * @param {{ source_id: string, key: string, valid_time: string }} payload  SSE event data
 */
async function _applyNewDominantFrame({ source_id, key, valid_time }) {
    if (!_autoUpdateActive || _currentLoadConfig?.dominantId !== source_id) return;
    const updateStarted = performance.now();
    // ── Guard: dedup in-flight requests for the same key ──
    if (_autoUpdatePending.has(key)) return;

    // ── Guard: parse the new valid time ──
    const newDate = new Date(valid_time);
    if (!Number.isFinite(newDate.getTime())) {
        console.warn('[NMAP] Auto-update: invalid valid_time in SSE payload', valid_time);
        return;
    }

    // ── Guard: we need a dominant progressive state to append to ──
    const dominantState = _sourceUpdateState.find(
        s => s.srcId === source_id && !s.isForecast
    );
    if (!dominantState) return;

    const revision = analysisRevisionFrame(source_id, _frameTimes, _frameKeys,
        dominantState.frameApiKeys, key, newDate);
    if (revision.skip) return;
    if (revision.index < 0 && !await shouldAppendLiveFrame({
        event: {source_id, key, valid_time}, frames: _frameTimes,
        frameSkip: _currentLoadConfig.frameSkip,
        intervalMinutes: _currentLoadConfig.frameSpacing?.intervalMinutes,
        queryParams: dominantState.queryParams,
        listTimes: CatalogClient.listTimesInRange,
    })) {
        recordDiagnostic('auto-update-skipped', {source: source_id, key, message: 'Outside the selected frame spacing'});
        return;
    }
    const selectedTime = _frameTimes[_currentFrameIdx]?.getTime();

    // ── Guard: don't add a key we already display ──
    if (_frameKeys.includes(key)) return;

    _autoUpdatePending.add(key);
    recordDiagnostic('auto-update-start', {source: source_id, key, message: valid_time});
    console.info(`[NMAP] Auto-update: ingesting new dominant frame ${key} (${source_id})`);

    try {
        const secondaryStates = _sourceUpdateState.filter(s => s.srcId !== source_id);
        const matchingStates = secondaryStates.filter(
            state => state.productSuite?.auto_update_skip_timematch !== true
        );
        const parallelPrefetch = secondaryStates.some(
            state => state.productSuite?.auto_update_prefetch === true
        );
        const pointPrefetches = new Map();

        const startTimemap = () => matchingStates.length
            ? CatalogClient.buildTimemap(
                source_id, matchingStates.map(state => state.srcId), [key], 3
            ).then(value => ({value}), error => ({error}))
            : Promise.resolve({value: null});

        // Only explicitly opted-in products begin work before the dominant
        // frame is ready. Settled wrappers prevent a secondary failure from
        // becoming an unhandled rejection or cancelling the dominant update.
        let timemapTask = parallelPrefetch ? startTimemap() : null;
        if (parallelPrefetch) {
            for (const state of secondaryStates) {
                if (state.productSuite?.auto_update_prefetch !== true) continue;
                if (!state.isPointObs || state.isProfileObs) continue;
                pointPrefetches.set(
                    state,
                    _fetchLivePointUpdate(state, key, newDate)
                        .then(value => ({value}), error => ({error})),
                );
            }
        }

        // ── 1. Fetch the new dominant-source frame ──
        let dominantFields;
        const dominantFetchStarted = performance.now();
        try {
            const result = await fetchAnalysisFieldsAuto(
                source_id, dominantState.dataKeys, key,
                dominantState.gridInfo, dominantState.srcEntry,
                { queryParams: dominantState.queryParams }
            );
            dominantFields = result.fields;
            recordDiagnostic('auto-update-fetch', {
                source: source_id, key,
                bytes: estimateValueBytes(dominantFields),
                durationMs: performance.now() - dominantFetchStarted,
                message: dominantState.dataKeys.join(', '),
            });
        } catch (err) {
            console.warn(`[NMAP] Auto-update: failed to fetch ${source_id} key=${key}:`, err.message);
            return;
        }
        const dominantFetchedBytes = estimateValueBytes(dominantFields);

        // ── 2. Time-match secondary sources via the build_map API ──
        let timemap = null;
        let matchedTimes = null;
        timemapTask ||= startTimemap();
        const timemapResult = await timemapTask;
        if (timemapResult.error) {
            console.warn('[NMAP] Auto-update: build_map failed:', timemapResult.error.message);
        } else {
            timemap = timemapResult.value?.map ?? null;
            matchedTimes = timemapResult.value?.matched_times ?? null;
        }

        // ── 3. Stage every source before mutating any live map layer ──
        // Keeping the fetched payloads on the CPU until all sources are ready
        // prevents a newly uploaded raster texture from sitting alongside the
        // displaced texture while a slower point/profile request finishes.
        const stagedFrames = [{
            state: dominantState,
            data: dominantFields,
            apiKey: key,
            validTime: newDate,
        }];
        const stagingStarted = performance.now();

        for (const secState of secondaryStates) {
            // Skip if this canonical key is already registered in the secondary controller
            if (secState.controller.keys.includes(key)) continue;

            // Geometry sources (alerts, watches, etc.) are fetched directly at the
            // dominant frame's valid time — they don't go through the gridded endpoint.
            if (secState.isGeometry) {
                try {
                    const frameMode = secState.productSuite?.frame_mode || 'valid_time';
                    const data = {};
                    await Promise.all(secState.dataKeys.map(async slug => {
                        const phen = slug === '_all' ? undefined : slug;
                        const fetchOpts = {
                            phen,
                            queryParams: secState.queryParams,
                        };
                        if (secState.trackSource) {
                            const trackRequest = cycloneFrameRequest(frameMode, newDate, secState.cycleTime, 'valid_time');
                            if (!trackRequest) {
                                data[slug] = {type: 'FeatureCollection', features: []};
                                return;
                            }
                            Object.assign(fetchOpts, trackRequest);
                        } else if (frameMode === 'cycle') {
                            fetchOpts.cycle = _dateToCycleStr(newDate);
                        } else if (frameMode === 'fhr' && secState.cycleTime instanceof Date) {
                            fetchOpts.cycle = _dateToCycleStr(secState.cycleTime);
                            fetchOpts.fhr = Math.max(0, ((newDate.getTime() - secState.cycleTime.getTime()) / 3_600_000));
                        }
                        data[slug] = await DataClient.fetchGeometryFeatures(secState.srcId, key, fetchOpts);
                    }));
                    const sharedData = shareAdjacentGeometryData(secState.lastGeometryData, data);
                    _recordGeometryFrameDiagnostic(secState.srcId, key, sharedData);
                    if (_geometryDataHasFeatures(data)) {
                        stagedFrames.push({
                            state: secState,
                            data: sharedData,
                            setLastNonEmptyData: true,
                            setLastGeometryData: true,
                        });
                    } else if (
                        secState.srcId === 'FAA_ASDI' &&
                        secState.lastNonEmptyData
                    ) {
                        console.warn(
                            `[NMAP] FAA_ASDI returned no tracks for ${key}; ` +
                            'carrying forward the last valid frame'
                        );
                        stagedFrames.push({state: secState, data: secState.lastNonEmptyData});
                    } else {
                        stagedFrames.push({
                            state: secState,
                            data: sharedData,
                            setLastGeometryData: true,
                        });
                    }
                } catch (err) {
                    console.warn(
                        `[NMAP] Auto-update: failed to fetch geometry ${secState.srcId} key=${key}:`,
                        err.message
                    );
                    if (
                        secState.srcId === 'FAA_ASDI' &&
                        secState.lastNonEmptyData
                    ) {
                        console.warn(
                            `[NMAP] Carrying forward the last FAA_ASDI frame for ${key}`
                        );
                        stagedFrames.push({state: secState, data: secState.lastNonEmptyData});
                    }
                }
                continue;
            }


            // Point products use an exact frame-centered raw range, just like
            // initial bulk loop construction. In particular, dense lightning
            // windows must paginate or the newest-first row limit removes the
            // oldest (dark-red) strikes from newly appended frames.
            if (secState.isPointObs && !secState.isProfileObs) {
                try {
                    const prefetched = pointPrefetches.get(secState);
                    const pointResult = prefetched
                        ? await prefetched
                        : await _fetchLivePointUpdate(secState, key, newDate)
                            .then(value => ({value}), error => ({error}));
                    if (pointResult.error) throw pointResult.error;
                    const liveFrame = pointResult.value;
                    if (liveFrame.meta?.possibly_truncated === 'true') {
                        console.warn(`[NMAP] Live point frame ${secState.srcId}/${key} may be truncated`);
                    }
                    stagedFrames.push({
                        state: secState,
                        data: liveFrame.data || {obs_json: []},
                    });
                } catch (err) {
                    console.warn(
                        `[NMAP] Auto-update: failed to reconstruct point frame ${secState.srcId} key=${key}:`,
                        err.message
                    );
                }
                continue;
            }

            const matchedApiKey = timemap?.[key]?.[secState.srcId];
            if (!matchedApiKey) {
                console.warn(
                    `[NMAP] Auto-update: no time match for secondary ${secState.srcId} ` +
                    `at dominant key=${key}`
                );
                continue;
            }

            try {
                // An unchanged hourly analysis needs another display key, not
                // another download, smoothing pass or contour allocation.
                const sharedKey = secState.addFrameAlias && [...(secState.frameApiKeys || [])]
                    .find(([frameKey, apiKey]) => apiKey === matchedApiKey && secState.controller.keys.includes(frameKey))?.[0];
                if (sharedKey && await secState.controller.prepareKey(sharedKey)) {
                    stagedFrames.push({state: secState, aliasOf: sharedKey, apiKey: matchedApiKey,
                        validTime: secState.frameValidTimes?.get(sharedKey) ?? frameKeyValidTime(matchedApiKey)});
                    continue;
                }
                // Profile sources are also observation sources, but they use a
                // different endpoint and request signature than ordinary
                // point observations. Test the more specific type first.
                if (secState.isProfileObs) {
                    const { obs_json } = await DataClient.fetchDbProfiles(
                        secState.srcId, matchedApiKey,
                        { queryParams: secState.queryParams }
                    );
                    stagedFrames.push({
                        state: secState,
                        data: {obs_json},
                        apiKey: matchedApiKey,
                        validTime: matchedTimes?.[key]?.[secState.srcId]
                            ? new Date(matchedTimes[key][secState.srcId]) : frameKeyValidTime(matchedApiKey),
                    });
                } else {
                    const secResult = await fetchAnalysisFieldsAuto(
                        secState.srcId, secState.dataKeys, matchedApiKey,
                        secState.gridInfo, secState.srcEntry,
                        { queryParams: secState.queryParams }
                    );
                    stagedFrames.push({
                        state: secState,
                        data: secResult.fields,
                        apiKey: matchedApiKey,
                        validTime: matchedTimes?.[key]?.[secState.srcId]
                            ? new Date(matchedTimes[key][secState.srcId]) : frameKeyValidTime(matchedApiKey),
                    });
                }
            } catch (err) {
                console.warn(
                    `[NMAP] Auto-update: failed to fetch secondary ${secState.srcId} key=${matchedApiKey}:`,
                    err.message
                );
            }
        }

        const stagedBytes = stagedFrames.reduce(
            (total, frame) => total + estimateValueBytes(frame.data),
            0,
        );
        recordDiagnostic('auto-update-staged', {
            source: source_id, key,
            bytes: stagedBytes,
            durationMs: performance.now() - stagingStarted,
            message: `${stagedFrames.length}/${_sourceUpdateState.length} source frame(s) ready`,
        });

        // ── 4. Commit with playback suspended until all sources agree ──
        // addFrame may upload GPU resources, so no network request is allowed
        // between the first add and the purge below.
        const resumePlayback = _timelinePlayback.suspend();
        try {
            _layerControllers.forEach(ctrl => ctrl.cancelPreparation?.());
            const selectedTime = _frameTimes[_currentFrameIdx]?.getTime();
            const selectedKey = _frameKeys[_currentFrameIdx];
            const followNewest = !_timelinePlayback.active && _currentFrameIdx === _frameKeys.length - 1;
            const commitStarted = performance.now();
            const committedFrames = [];
            try {
                for (const frame of stagedFrames) {
                    if (frame.aliasOf) await frame.state.addFrameAlias(key, frame.aliasOf);
                    else await frame.state.addFrame(key, frame.data);
                    committedFrames.push(frame);
                }
            } catch (err) {
                // Restore the pre-commit map if any layer construction/upload fails.
                // The old timeline frame has not been purged yet, so rollback only
                // needs to remove resources created for the staged key.
                for (const frame of committedFrames.reverse()) {
                    await frame.state.removeFrame?.(key);
                }
                recordDiagnostic('auto-update-commit-error', {
                    source: source_id, key,
                    bytes: stagedBytes,
                    durationMs: performance.now() - commitStarted,
                    message: err.message,
                });
                throw err;
            }
            for (const frame of stagedFrames) {
                if (frame.apiKey) frame.state.frameApiKeys?.set(key, frame.apiKey);
                if (frame.validTime) frame.state.frameValidTimes?.set(key, frame.validTime);
                if (frame.setLastNonEmptyData) frame.state.lastNonEmptyData = frame.data;
                if (frame.setLastGeometryData) frame.state.lastGeometryData = frame.data;
            }

            // A final SPC analysis replaces the displayed first guess at the same hour.
            // Commit the new resources before removing the previous revision.
            if (revision.index >= 0) {
                const oldKey = _frameKeys[revision.index];
                for (const state of _sourceUpdateState) {
                    const oldApiKey = state.frameApiKeys?.get(oldKey);
                    await state.removeFrame?.(oldKey);
                    state.frameApiKeys?.delete(oldKey);
                    state.frameValidTimes?.delete(oldKey);
                    if (oldApiKey && ![...(state.frameApiKeys?.values() || [])].includes(oldApiKey)) {
                        DataClient.evictSourceFrameCache(state.srcId, oldApiKey);
                    }
                }
                _frameKeys.splice(revision.index, 1);
                _frameTimes.splice(revision.index, 1);
                if (_currentFrameIdx >= revision.index) _currentFrameIdx--;
            }

            // ── 5. Maintain frame count — drop the oldest frame and free its memory ──
            const targetCount = _currentLoadConfig.numFrames;
            while (_frameTimes.length >= targetCount) {
                const oldestKey = _frameKeys.shift();
                _frameTimes.shift();

                // Free the field data held inside every MultiPlotLayer for this key
                for (const state of _sourceUpdateState) {
                    const apiKey = state.frameApiKeys?.get(oldestKey);
                    await state.removeFrame?.(oldestKey);
                    state.frameApiKeys?.delete(oldestKey);
                    state.frameValidTimes?.delete(oldestKey);
                    if (apiKey && ![...(state.frameApiKeys?.values() || [])].includes(apiKey)) {
                        const reclaimed = DataClient.evictSourceFrameCache(state.srcId, apiKey);
                        recordDiagnostic('cache-frame-evicted', {
                            source: state.srcId, key: apiKey,
                            reclaimedBytes: reclaimed.totalBytes,
                            message: `display frame ${oldestKey} no longer references this source key`,
                        });
                    }
                }

                // Adjust current frame index to account for the removed oldest frame
                if (_currentFrameIdx > 0) _currentFrameIdx--;
            }
            recordDiagnostic('auto-update-commit', {
                source: source_id, key,
                bytes: stagedBytes,
                durationMs: performance.now() - commitStarted,
                message: `${stagedFrames.length} source frame(s) committed and displaced frame purged`,
            });

            // ── 6. Insert new frame at the correct chronological position ──
            // Sorted insertion (oldest → newest) guards against out-of-order SSE
            // completions when multiple async fetches race in parallel.
            let insertIdx = _frameTimes.length; // default: append at end
            for (let i = 0; i < _frameTimes.length; i++) {
                if (newDate < _frameTimes[i]) {
                    insertIdx = i;
                    break;
                }
            }

            _frameTimes.splice(insertIdx, 0, newDate);
            _frameKeys.splice(insertIdx, 0, key);

            // If we inserted before (or at) the current frame, shift the index
            // so the same frame stays displayed rather than jumping to the wrong one.
            if (insertIdx <= _currentFrameIdx) {
                _currentFrameIdx++;
            }

            if (revision.index >= 0 && selectedTime !== undefined) {
                _currentFrameIdx = _frameTimes.findIndex(time => time.getTime() === selectedTime);
            }

            // Rebase by identity after the complete edit. Indices captured before
            // an await can refer to another time after a purge or sorted insertion.
            const retainedIndex = _frameKeys.indexOf(selectedKey);
            if (revision.index < 0 && retainedIndex >= 0) _currentFrameIdx = retainedIndex;
            if (followNewest && insertIdx === _frameTimes.length - 1) {
                _currentFrameIdx = _frameTimes.length - 1;
            }
            // Refresh every layer, including warning samplers, if its active frame
            // was purged. Updating only the toolbar leaves controllers out of sync.
            _setFrame(_currentFrameIdx);

            console.info(
                `[NMAP] Auto-update complete: loop now ${_frameTimes.length} frames, ` +
                `newest=${key}`
            );
            console.info('[NMAP memory] Rolling-frame diagnostics', _getFrameDiagnostics());
            recordDiagnostic('auto-update-complete', {
                source: source_id, key,
                bytes: dominantFetchedBytes,
                durationMs: performance.now() - updateStarted,
                message: `${_frameTimes.length} retained timeline frame(s)`,
            });
        } finally {resumePlayback();}

    } finally {
        _autoUpdatePending.delete(key);
    }
}


// ═════════════════════════════════════════════════════════════════════════════
// HELPERS
// ═════════════════════════════════════════════════════════════════════════════

/**
 * Build a mapping: sourceId → { groupName → [product, ...] }
 *
 * Python equivalent:
 *     from collections import defaultdict
 *     result = defaultdict(lambda: defaultdict(list))
 *     for prod_id, prod in PRODUCT_SUITES.items():
 *         for src_id in prod['available_for']:
 *             result[src_id][prod['group']].append(prod)
 */
function _buildGroupedProducts(sources) {
    const result = {};
    for (const src of sources) {
        result[src.source_id] = {};
    }
    for (const [prodId, prod] of Object.entries(PRODUCT_SUITES)) {
        if (!Array.isArray(prod.available_for)) continue;
        for (const srcId of prod.available_for) {
            if (!result[srcId] || !productAvailableForSource(prod, sources.find(source => source.source_id === srcId))) continue;
            const group = prod.group || 'misc';
            if (!result[srcId][group]) result[srcId][group] = [];
            result[srcId][group].push({ id: prodId, label: prod.label, group, ...prod });
        }
    }
    return result;
}

/**
 * Pick a default product for a source.
 *
 * Preference: basic group → raster group → any group.
 * Returns the product ID string, or null if nothing is available.
 *
 * TODO: Replace this with a product picker UI in the LayerManager dialog
 * so the user can choose which product to display for each source.
 */
function _pickDefaultProduct(sourceId) {
    const grouped = getState().grouped_products;
    if (!grouped?.[sourceId]) return null;
    const groups = grouped[sourceId];

    if (groups.basic?.length)  return groups.basic[0].id;
    if (groups.raster?.length) return groups.raster[0].id;

    for (const prods of Object.values(groups)) {
        if (prods.length) return prods[0].id;
    }
    return null;
}

function _getSourceQueryParams(src, productSuite) {
    const productDefaults =
        productSuite?.default_query_params &&
        typeof productSuite.default_query_params === 'object' &&
        !Array.isArray(productSuite.default_query_params)
            ? productSuite.default_query_params
            : null;

    const sourceParams =
        src?.queryParams &&
        typeof src.queryParams === 'object' &&
        !Array.isArray(src.queryParams)
            ? src.queryParams
            : null;

    const merged = {
        ...(productDefaults || {}),
        ...(sourceParams || {}),
    };

    if (src?.entry?.forecast_inventory && productSuite?.data_keys?.length) {
        merged.variables = productSuite.data_keys.join(',');
    }
    return Object.keys(merged).length ? merged : undefined;
}

/**
 * Convert a Date to a minute or second-resolution frame key.
 *
 * This matches the backend's _parse_key() which handles both
 * minute and second-resolution analysis formats.
 */
function _dateToKey(dt) {
    return dateToFrameKey(dt);
}

/**
 * Convert a Date to cycle string format: "YYYYMMDDHH"
 */
function _dateToCycleStr(dt) {
    const p = (n, w = 2) => String(n).padStart(w, '0');
    return (
        `${dt.getUTCFullYear()}${p(dt.getUTCMonth() + 1)}${p(dt.getUTCDate())}` +
        `${p(dt.getUTCHours())}`
    );
}


// ═════════════════════════════════════════════════════════════════════════════
// DEBUGGING — expose frame state on window for console access
// ═════════════════════════════════════════════════════════════════════════════

window.NmapFrameState = {
    getTimes:        () => _frameTimes.slice(),
    getCurrentIndex: () => _currentFrameIdx,
    getCurrentTime:  () => {
        return (_currentFrameIdx >= 0 && _currentFrameIdx < _frameTimes.length)
            ? new Date(_frameTimes[_currentFrameIdx].getTime())
            : null;
    },
    setCurrentIndex: (idx) => _setFrame(+idx || 0),
    getDiagnostics:  () => _getFrameDiagnostics(),
};
