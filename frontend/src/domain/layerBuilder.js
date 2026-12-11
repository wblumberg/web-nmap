/**
 * LayerBuilder.js  (updated for multi-slot support)
 *
 * All functions now accept an optional `namespace` string (the slotId).
 * When provided, every PlotLayer / MultiPlotLayer ID is prefixed:
 *   'mrms_cref' in slot 'radar'  →  'radar/mrms_cref'
 *
 * This prevents ID collisions when multiple slots contribute layers to
 * the same MapLibre map instance.
 * 
 * 
 */

// ── Explicit import replaces the implicit `window.apgl` global ───────────────
import { PlotLayer } from 'autumnplot-gl';
import {
    MultiPlotLayer,
    ScatterometerTimeSeriesLayer,
    TemporalScatterometerLayer,
} from 'autumnplot-gl-extensions';
import { pointWindow } from './pointFrames.js';
import { GEOMETRY_DIAGNOSTICS } from './geometryFrames.js';
import { estimateValueBytes, recordDiagnostic } from '../services/mapDiagnostics.js';
import {measureFrameMemory} from 'autumnplot-gl-extensions/src/FrameMemory.js';
import {fieldTimingContext, withFieldTimingContext} from '../services/fieldTimingContext.js';
import {captureProductPreview} from '../services/productPreviewStore.js';
import {createFrameRestoreScheduler} from '../services/frameRestoreScheduler.js';

function makeLayersWithTiming(product, data, grid, slot, key, component = null) {
    const input = Object.values(data ?? {}).find(value => value?.data);
    const frameKey = key ?? fieldTimingContext(input).frameKey ?? null;
    const result = withFieldTimingContext(data, {frameKey, slot, product: product.id ?? product.label ?? null,
        ...(component ? {component: component.id} : {})},
    () => component ? component.make_layers(data) : product.make_layers(data, grid));
    // Optional selector metadata must never interrupt a real map load.
    try {captureProductPreview(product, result, component?.id);} catch (_) { /* keep the plot usable */ }
    return result;
}

// ─── ID namespacing ───────────────────────────────────────────────────────────
function nsId(id, namespace) {
    return namespace ? `${namespace}/${id}` : id;
}

/**
 * Report variables requested by a product but absent from a decoded frame.
 *
 * This is deliberately diagnostic-only: some products can still render a
 * useful primary layer when an optional overlay is unavailable.  The product's
 * make_layers implementation remains responsible for deciding whether a
 * missing key is fatal or whether it should omit only that overlay.
 */
function diagnoseMissingDataKeys(productSuite, data, { namespace = '', key = '' } = {}) {
    const requested = Array.isArray(productSuite?.data_keys)
        ? productSuite.data_keys.filter(item => item && item !== '_all')
        : [];
    // Point/profile products carry requested variables inside each obs_json
    // record rather than as top-level frame fields. Treat a variable as
    // available when at least one observation supplies it; an empty frame has
    // no evidence that the source schema is incomplete.
    const observations = Array.isArray(data?.obs_json) ? data.obs_json : null;
    const nestedKeys = observations?.length
        ? new Set(observations.flatMap(obs => Object.keys(obs?.data ?? {})))
        : null;
    // Products can identify requested inputs represented by derived frame data.
    const derivedKeys = new Set(productSuite?.diagnostic_data_keys?.(data) ?? []);
    const missing = requested.filter(item => {
        if (Object.prototype.hasOwnProperty.call(data ?? {}, item) && data[item] != null) return false;
        if (derivedKeys.has(item)) return false;
        if (observations) return nestedKeys === null ? false : !nestedKeys.has(item);
        return true;
    });
    if (!missing.length) return missing;

    const available = nestedKeys ? [...nestedKeys] : Object.keys(data ?? {});
    const message = `Missing requested data key(s): ${missing.join(', ')}`;
    console.warn(`[LayerBuilder] ${message}`, {
        product: productSuite?.label,
        source: namespace,
        key,
        requested,
        available,
    });
    recordDiagnostic('data-keys-missing', {
        source: namespace,
        key,
        product: productSuite?.label ?? '',
        missingDataKeys: missing,
        requestedDataKeys: requested,
        availableDataKeys: available,
        message,
    });
    return missing;
}

// ─── Static build ─────────────────────────────────────────────────────────────
// This function builds the PlotLayers needed to display a single time
// 
// Using the arguments:
//   productSuite:  the product suite object (e.g., MRMS, GFS, etc.)
//   data:          the data object for the single time
//   grid:          the grid object for the product suite
//   namespace:     an optional string to namespace the layer IDs
//
// Returns an object with:
//   layers:     an array of PlotLayer objects
//   colorbars:  an array of Colorbar objects (or empty array)
//   sampler:    a Sampler object (or null)
//   controller: null (no controller for static layers)
function buildStaticLayers(productSuite, data, grid, namespace = '', prepared = false) {
    if (productSuite.prepare_data && !prepared) {
        return Promise.resolve(productSuite.prepare_data(data, grid)).then(next => buildStaticLayers(productSuite, next, grid, namespace, true));
    }
    diagnoseMissingDataKeys(productSuite, data, { namespace });
    console.warn('[LayerBuilder] buildStaticLayers: calling make_layers()', { data, grid });
    const result = makeLayersWithTiming(productSuite, data, grid, namespace);
    console.warn('[LayerBuilder] make_layers returned:', {
        layerCount: result.layers?.length ?? 0,
        colorbarCount: result.colorbar?.length ?? 0,
        hasSampler: !!result.sampler,
        layerIds: result.layers?.map(l => l.id),
    });

    // Re-namespace the layer IDs
    const layers = result.layers.map(plotLayer => {
        // PlotLayer doesn't expose a setter for `id`, so we wrap it in a Proxy
        // that overrides just the id property. This avoids re-constructing
        // the entire PlotLayer (which would lose the already-initialized GL state).
        return _namespaceLayer(plotLayer, namespace);
    });

    return {
        layers,
        colorbars:  result.colorbar ?? [],
        sampler:    result.sampler  ?? null,
        controller: null,
    };
}

// ─── Multi-time build ─────────────────────────────────────────────────────────
//  This function builds the MultiPlotLayers needed to step through time 
//  and update the map to show the next set of products for each time.
//  
//  Using the arguments:
//    productSuite:  the product suite object (e.g., MRMS, GFS, etc.)
//    dataByKey:     an object mapping each key (time) to its data object
//    gridOrGridFactory: either a grid object or a function that returns a grid
//    orderedKeys:   an array of keys (times) in the order they should be displayed
//    namespace:     an optional string to namespace the layer IDs
//
//  Returns an object with:
//    layers:     an array of MultiPlotLayer objects
//    colorbars:  an array of Colorbar objects (or empty array)
//    sampler:    a Sampler object (or null)
//    controller: an object with methods to step through the keys (times)
function buildMultiLayers(productSuite, dataByKey, gridOrGridFactory, orderedKeys, namespace = '', prepared = false) {
    // Get the grid or build the grid using gridOrGridFactory()
    const grid = (typeof gridOrGridFactory === 'function')
        ? gridOrGridFactory()
        : gridOrGridFactory;
    if (productSuite.prepare_data && !prepared) {
        return (async () => {
            const next = {};
            for (const key of orderedKeys) next[key] = await productSuite.prepare_data(dataByKey[key], grid);
            return buildMultiLayers(productSuite, next, grid, orderedKeys, namespace, true);
        })();
    }

    // Build the template result using the first key's data
    const firstKey       = orderedKeys[0];

    diagnoseMissingDataKeys(productSuite, dataByKey[firstKey], { namespace, key: firstKey });

    // Build the template result using the first key's data
    console.warn('[LayerBuilder] buildMultiLayers: calling make_layers for template key:', firstKey, 'data:', dataByKey[firstKey]);
    const templateResult = makeLayersWithTiming(productSuite, dataByKey[firstKey], grid, namespace, firstKey);
    console.warn('[LayerBuilder] buildMultiLayers: template make_layers() returned:', {
        layerCount: templateResult.layers?.length ?? 0,
        layerIds: templateResult.layers?.map(l => l.id),
        colorbarCount: templateResult.colorbar?.length ?? 0,
        hasSampler: !!templateResult.sampler,
    });
    if (!templateResult.layers?.length) {
        console.error('[LayerBuilder] WARNING: make_layers() returned 0 layers!');
    }

    // Create one MultiPlotLayer per PlotLayer in the template, namespaced
    const multiLayers = templateResult.layers.map(plotLayer =>
        new MultiPlotLayer(nsId(plotLayer.id, namespace))
    );

    // Populate each MultiPlotLayer with one PlotLayer per key (key being the time)
    orderedKeys.forEach((key, keyIdx) => {
        console.warn(`[LayerBuilder] Populating key "${key}" (${keyIdx+1}/${orderedKeys.length})`);
        let result;
        try {
            if (key !== firstKey) {
                diagnoseMissingDataKeys(productSuite, dataByKey[key], { namespace, key });
            }
            result = key === firstKey ? templateResult : makeLayersWithTiming(productSuite, dataByKey[key], grid, namespace, key);
        } catch (err) {
            console.error(`[LayerBuilder] make_layers THREW for key "${key}":`, err);
            return;
        }
        if (!result.layers?.length) {
            console.warn(`[LayerBuilder] make_layers returned 0 layers for key "${key}"`);
        }
        result.layers.forEach((plotLayer, layerIndex) => {
            try {
                multiLayers[layerIndex].addField(
                    _namespaceLayer(plotLayer, namespace),
                    key
                );
            } catch (err) {
                console.error(`[LayerBuilder] addField THREW for layer[${layerIndex}] key "${key}":`, err);
            }
        });
    });

    // Set the active key to be firstKey for each of the layers
    multiLayers.forEach(ml => ml.setActiveKey(firstKey));

    // Save the currentKey used to move through the MultiPlotLayer
    let currentKey = firstKey;

    // set up a controller object to manage moving through each key -> that is time.
    const controller = {
        keys: orderedKeys,

        // Return the current key (time) being displayed
        getKey()      { return currentKey; },

        // Set the active key for each of the MultiPlotLayers
        setKey(key) {
            if (!orderedKeys.includes(key)) {
                console.warn(`LayerBuilder: key "${key}" not in available keys`);
                return;
            }
            currentKey = key;
            multiLayers.forEach(ml => ml.setActiveKey(key));
        },

        // Move to the next key (time) if available
        stepForward() {
            const idx = orderedKeys.indexOf(currentKey);
            if (idx < orderedKeys.length - 1) this.setKey(orderedKeys[idx + 1]);
        },

        // Move to the previous key (time) if available
        stepBackward() {
            const idx = orderedKeys.indexOf(currentKey);
            if (idx > 0) this.setKey(orderedKeys[idx - 1]);
        },

        // Return true if there is a next key or previous key (time) available
        hasNext() { return orderedKeys.indexOf(currentKey) < orderedKeys.length - 1; },
        hasPrev() { return orderedKeys.indexOf(currentKey) > 0; },

        // Hide all layers (render nothing) by clearing the active key.
        // MultiPlotLayer.render() short-circuits when field_key is null.
        hide() {
            currentKey = null;
            multiLayers.forEach(ml => ml.setActiveKey(null));
        },
    };

    // After building all of the mulitlayers, return them, along with the colorbars, sampler, and controller
    return {
        layers:     multiLayers,
        colorbars:  templateResult.colorbar ?? [],
        sampler:    templateResult.sampler  ?? null,
        controller,
    };
}

// ─── Layer ID namespacing via Proxy ───────────────────────────────────────────
//
// MapLibre reads layer.id when addLayer() is called and when removeLayer() is
// called. We use a Proxy to intercept the `id` property read without
// re-constructing the PlotLayer (which would lose initialized GPU state).
//
function _namespaceLayer(layer, namespace) {
    if (!namespace) return layer;
    return new Proxy(layer, {
        get(target, prop) {
            if (prop === 'id') return nsId(target.id, namespace);
            const val = target[prop];
            return typeof val === 'function' ? val.bind(target) : val;
        }
    });
}

// ─── Progressive multi-time build ────────────────────────────────────────────
//
//  Creates MultiPlotLayers from a first frame and returns an `addFrame()`
//  function so additional frames can be added incrementally AFTER the layers
//  are already on the map.  This lets the first frame appear immediately
//  while remaining frames stream in.
//
//  Usage:
//    const prog = buildProgressiveMultiLayers(suite, firstKey, firstData, grid, ns);
//    map.addLayer(prog.layers[0], anchor);   // visible instantly
//    // … later, as more data arrives …
//    prog.addFrame('20260328_0600', newData); // appears without rebuilding
//
function buildProgressiveMultiLayers(productSuite, firstKey, firstData, grid, namespace = '', prepared = false, componentPlan = null) {
    if (productSuite.prepare_data && !prepared) {
        return Promise.resolve(productSuite.prepare_data(firstData, grid)).then(next =>
            buildProgressiveMultiLayers(productSuite, firstKey, next, grid, namespace, true));
    }
    const progressiveStarted = performance.now();
    if (productSuite.renderer === 'scatterometer') {
        const layer = new ScatterometerTimeSeriesLayer(
            nsId(productSuite.layer_id ?? 'scatterometer-winds', namespace),
            productSuite.scatterometer_options ?? {},
        );
        const loadedKeys = [];
        let currentKey = firstKey;
        const addFrame = (key, data) => {
            layer.addFrame(key, data?.obs_json ?? []);
            if (!loadedKeys.includes(key)) loadedKeys.push(key);
        };
        const removeFrame = key => {
            layer.removeFrame(key);
            const index = loadedKeys.indexOf(key);
            if (index >= 0) loadedKeys.splice(index, 1);
        };
        addFrame(firstKey, firstData);
        layer.setActiveKey(firstKey);

        const controller = {
            get keys() { return loadedKeys; },
            getKey() { return currentKey; },
            setKey(key) {
                if (!loadedKeys.includes(key)) return;
                currentKey = key;
                layer.setActiveKey(key);
            },
            getSampler() { return null; },
            hide() { layer.setActiveKey(null); },
        };
        return {
            layers: [layer],
            colorbars: productSuite.make_colorbars?.() ?? [],
            sampler: null,
            controller,
            addFrame,
            removeFrame,
        };
    }

    // Identify incomplete server/decoder responses before product code tries
    // to dereference a missing field.
    if (!componentPlan) diagnoseMissingDataKeys(productSuite, firstData, { namespace, key: firstKey });

    // Build the template from the first frame's data
    const templateResult = componentPlan
        ? {layers: componentPlan.layerIds.map(id => ({id})), colorbar: componentPlan.colorbar}
        : makeLayersWithTiming(productSuite, firstData, grid, namespace, firstKey);
    if (!templateResult.layers?.length) {
        console.error('[LayerBuilder] WARNING: make_layers() returned 0 layers for progressive build!');
    }

    // Create one MultiPlotLayer per PlotLayer in the template
    const multiLayers = templateResult.layers.map(plotLayer =>
        new MultiPlotLayer(nsId(plotLayer.id, namespace))
    );

    // Add the first frame
    if (!componentPlan) templateResult.layers.forEach((plotLayer, i) => {
        multiLayers[i].addField(_namespaceLayer(plotLayer, namespace), firstKey);
    });
    multiLayers.forEach(ml => ml.setActiveKey(firstKey));
    if (!componentPlan) recordDiagnostic('frame-added', {
        source: namespace, key: firstKey, bytes: estimateValueBytes(firstData),
        durationMs: performance.now() - progressiveStarted,
        message: `${templateResult.layers.length} layer(s) (initial)`,
    });

    // Mutable ordered list of loaded keys
    const loadedKeys = componentPlan ? [] : [firstKey];
    const retainedBytesByKey = new Map(componentPlan ? [] : [[firstKey, estimateValueBytes(firstData)]]);
    const geometryDiagnosticsByKey = new Map();
    if (firstData?.[GEOMETRY_DIAGNOSTICS]) {
        geometryDiagnosticsByKey.set(firstKey, firstData[GEOMETRY_DIAGNOSTICS]);
    }
    let currentKey = firstKey;
    let ringPolicy = null;
    let preloadEnabled = true;
    let virtualKeys = loadedKeys;
    const residentRecency = new Map(componentPlan ? [] : [[firstKey, performance.now()]]);
    const pendingLoads = new Map();
    const localFrames = new Map();
    const sharedFrameKeys = new Map();
    let disposed = false;
    let measuredReloadMs = 100;
    let localEvictedFrames = 0;
    let restoreTarget = firstKey;
    let preparingTarget = null, preparationRevision = 0;
    const restoreScheduler = createFrameRestoreScheduler({restore: restoreFrame});

    function cacheLocalFrame(key, data) {
        localFrames.delete(key);
        localFrames.set(key, data);
        while (localFrames.size && measureFrameMemory(localFrames.values()).cpuBytes > ringPolicy.maxLocalBytes) {
            localFrames.delete(localFrames.keys().next().value);
            localEvictedFrames++;
        }
    }

    function releaseBootstrapReferences() {
        firstData = null;
        // The template describes layer identities after mounting. Keeping its
        // original PlotLayers would pin the first frame even after eviction.
        templateResult.layers = templateResult.layers.map(({id}) => ({id}));
        templateResult.sampler = null;
    }

    // Transfer accounting ownership when the original display key ages out.
    function releaseSharedKey(key) {
        const group = sharedFrameKeys.get(key);
        if (!group) return false;
        group.delete(key);
        sharedFrameKeys.delete(key);
        if (!group.size) return false;
        const next = group.values().next().value;
        retainedBytesByKey.set(next, (retainedBytesByKey.get(next) || 0) + (retainedBytesByKey.get(key) || 0));
        return true;
    }

    function residentGpuBytes() {
        const memoryContext = {};
        return multiLayers.reduce((sum, layer) => sum + (layer.getFrameDiagnostics?.(memoryContext).gpuBytes || 0), 0);
    }

    async function enforceGpuBudget(protectedKeys = []) {
        if (!ringPolicy) return;
        const protectedSet = new Set([currentKey, ...multiLayers.map(layer => layer.activeKey), ...pendingLoads.keys(), ...protectedKeys]);
        // A loop has a known next-use order. LRU evicts the next older hour
        // just before playback reaches it, missing on every frame whenever the
        // loop is larger than the cache. Keep nearby future frames instead.
        const predictive = preloadEnabled && ringPolicy.playing;
        const center = virtualKeys.indexOf(restoreTarget);
        if (predictive) protectedSet.add(restoreTarget);
        const distance = key => ((virtualKeys.indexOf(key) - center) * ringPolicy.direction
            + virtualKeys.length) % virtualKeys.length;
        while ((residentGpuBytes() > ringPolicy.gpuBytes || loadedKeys.length > ringPolicy.maxFrames) && loadedKeys.some(key => !protectedSet.has(key))) {
            const victim = [...residentRecency.entries()]
                .filter(([key]) => loadedKeys.includes(key) && !protectedSet.has(key))
                .sort((a, b) => (predictive && center >= 0 ? distance(b[0]) - distance(a[0]) : 0)
                    || a[1] - b[1])[0]?.[0];
            if (!victim) break;
            const before = residentGpuBytes(), started = performance.now();
            await removeResidentFrame(victim);
            residentRecency.delete(victim);
            recordDiagnostic('gpu-frame-evicted', {source: namespace, key: victim,
                durationMs: performance.now() - started, gpuBytesBefore: before,
                gpuBytesAfter: residentGpuBytes(), residentFrames: loadedKeys.length});
        }
    }

    async function ensureResident(key) {
        if (disposed || multiLayers.some(layer => layer.removed)) return false;
        if (!virtualKeys.includes(key)) return false;
        if (loadedKeys.includes(key)) {
            residentRecency.set(key, performance.now());
            return true;
        }
        if (!ringPolicy) return false;
        if (!pendingLoads.has(key)) {
            const promise = restoreScheduler.request(key).finally(() => {
                if (pendingLoads.get(key) === promise) pendingLoads.delete(key);
            });
            pendingLoads.set(key, promise);
        }
        return pendingLoads.get(key);
    }

    async function restoreFrame(key, relevant) {
        if (!relevant() || !virtualKeys.includes(key)) return false;
        const reloadStarted = performance.now();
        const local = localFrames.has(key);
        const data = local ? localFrames.get(key) : await ringPolicy.loadFrame?.(key);
        if (local) {localFrames.delete(key); localFrames.set(key, data);}
        if (!data || !relevant() || disposed || !virtualKeys.includes(key) || multiLayers.some(layer => layer.removed)) return false;
        try {await addFrame(key, data);} catch (error) {
            if (disposed || multiLayers.some(layer => layer.removed)) return false;
            throw error;
        }
        const elapsed = performance.now() - reloadStarted;
        measuredReloadMs = measuredReloadMs * 0.75 + elapsed * 0.25;
        recordDiagnostic('gpu-frame-restored', {source: namespace, key,
            durationMs: elapsed, local, residentFrames: loadedKeys.length});
        return true;
    }

    function restorationWindow(key) {
        if (!ringPolicy || !preloadEnabled) return [key];
        const center = virtualKeys.indexOf(key);
        if (center < 0) return [];
        const frameBytes = measureFrameMemory(multiLayers.map(layer =>
            (layer.fields?.get(key) ?? layer.fields?.get(layer.activeKey))?.field));
        const byteLimitedAhead = frameBytes.gpuBytes > 0 ? Math.max(0, Math.floor(ringPolicy.gpuBytes / frameBytes.gpuBytes) - 1) : Infinity;
        const aheadCount = Math.min(
            6,
            virtualKeys.length - 1,
            Math.max(0, ringPolicy.maxFrames - 2),
            byteLimitedAhead,
            Math.max(ringPolicy.uploadAhead, Math.ceil(measuredReloadMs / ringPolicy.dwellMs) + 2),
        );
        const ahead = [key];
        for (let offset = 1; offset <= aheadCount; offset++) {
            const index = (center + offset * ringPolicy.direction + virtualKeys.length) % virtualKeys.length;
            ahead.push(virtualKeys[index]);
        }
        return ahead;
    }

    function requestWindow(key) {
        restoreTarget = key;
        const keys = restorationWindow(key);
        restoreScheduler.setWindow(keys);
        return keys;
    }

    function scheduleUploadAhead(key) {
        if (!ringPolicy || !preloadEnabled) return;
        if (preparingTarget !== null && preparingTarget !== key) return;
        const keys = requestWindow(key);
        const missing = keys.filter(nextKey => !loadedKeys.includes(nextKey));
        if (!missing.length) return;
        void Promise.all(missing.map(nextKey => ensureResident(nextKey))).then(async () => {
            await enforceGpuBudget();
        }).catch(error => {
            if (!disposed) recordDiagnostic('gpu-frame-restore-error', {source: namespace, key, message: String(error)});
        });
    }

    // Track per-key samplers so the active sampler can be swapped when the
    // displayed frame changes (important for geometry / alert products).
    const samplerByKey = new Map();
    if (templateResult.sampler) samplerByKey.set(firstKey, templateResult.sampler);

    /**
     * Add a new frame to all MultiPlotLayers.
     * Can be called after the layers are already on the map.
     */
    let publicationTail = Promise.resolve();
    let preparationError = null;
    let activePreparations = 0;
    const componentFrames = new Map();

    function discardComponentFrame(key) {
        const state = componentFrames.get(key);
        if (!state) return;
        state.cancelled = true;
        state.staged.forEach((entry, i) => {if (entry) multiLayers[i].discardStaged(entry);});
        componentFrames.delete(key);
    }

    async function stageComponent(key, component, data) {
        if (!componentPlan || disposed || multiLayers.some(layer => layer.removed)) throw Error('Component preparation cancelled');
        if (!componentPlan.components.includes(component)) throw Error('Unknown product component');
        let state = componentFrames.get(key);
        if (!state) {
            state = {staged: [], results: [], started: new Set(), ready: new Set(), cancelled: false};
            componentFrames.set(key, state);
        }
        if (state.started.has(component.id)) throw Error('Component already started');
        state.started.add(component.id);
        try {
            const layers = makeLayersWithTiming(productSuite, data, grid, namespace, key, component);
            if (layers.length !== component.layerIds.length ||
                layers.some((layer, i) => layer.id !== component.layerIds[i])) throw Error('Component layer layout changed');
            const outcomes = await Promise.allSettled(layers.map(async layer => {
                const index = componentPlan.layerIds.indexOf(layer.id);
                if (index < 0) throw Error('Unknown component layer');
                const started = performance.now();
                const entry = await multiLayers[index].stageField(_namespaceLayer(layer, namespace));
                if (disposed || state.cancelled) {
                    multiLayers[index].discardStaged(entry);
                    throw Error('Component preparation cancelled');
                }
                state.staged[index] = entry;
                state.results[index] = {id: layer.id, ms: performance.now() - started};
            }));
            const failed = outcomes.find(outcome => outcome.status === 'rejected');
            if (failed) throw failed.reason;
            if (disposed || state.cancelled) throw Error('Component preparation cancelled');
            state.ready.add(component.id);
        } catch (error) {discardComponentFrame(key); throw error;}
    }

    async function commitComponentFrame(key, data) {
        const state = componentFrames.get(key);
        if (!state || state.cancelled || state.ready.size !== componentPlan.components.length) {
            throw Error('Component frame is incomplete');
        }
        try {
            const sampler = componentPlan.make_sampler(data);
            // addFrame takes ownership of every staged resource, including on error.
            componentFrames.delete(key);
            await addFrame(key, data, {staged: state.staged, setupResults: state.results,
                result: {layers: templateResult.layers, sampler}});
        } catch (error) {discardComponentFrame(key); throw error;}
    }

    async function addFrame(key, data, componentPreparation = null) {
        if (!activePreparations) preparationError = null;
        activePreparations++;
        const beforePublication = publicationTail;
        let releasePublication;
        publicationTail = new Promise(resolve => {releasePublication = resolve;});
        const started = performance.now();
        let staged = componentPreparation?.staged ?? [];
        try {
            if (disposed) throw Error('Frame preparation cancelled: controller disposed');
            if (multiLayers.some(layer => layer.removed)) throw new Error('Frame preparation cancelled: layer removed');
            const makeLayersStarted = performance.now();
            if (!componentPreparation && productSuite.prepare_data) data = await productSuite.prepare_data(data, grid);
            diagnoseMissingDataKeys(productSuite, data, {namespace, key});
            const result = componentPreparation?.result ?? makeLayersWithTiming(productSuite, data, grid, namespace, key);
            if (result.layers.length !== multiLayers.length) throw new Error('Frame layer count changed');
            const makeLayersMs = performance.now() - makeLayersStarted;
            const layerSetupStarted = performance.now();
            const canStage = multiLayers.every(layer => layer.stageField && layer.map && layer.gl);
            if (componentPreparation && !canStage) throw Error('Component publication cancelled: layer unmounted');
            if (!canStage) {
                await beforePublication;
                if (multiLayers.some(layer => layer.removed)) throw new Error('Frame preparation cancelled: layer removed');
            }
            const setupResults = componentPreparation?.setupResults ?? await Promise.all(result.layers.map(async (plotLayer, i) => {
                const setupStarted = performance.now();
                try {
                    if (canStage) {
                        const entry = await multiLayers[i].stageField(_namespaceLayer(plotLayer, namespace));
                        staged[i] = entry;
                    } else {
                        // Existing unmounted/test paths retain their original setup.
                        await multiLayers[i].addField(_namespaceLayer(plotLayer, namespace), key);
                    }
                    return {id: plotLayer.id, ms: performance.now() - setupStarted};
                } catch (error) {return {id: plotLayer.id, ms: performance.now() - setupStarted, failed: true, error};}
            }));
            const failed = setupResults.find(item => item.failed);
            if (failed) throw failed.error;
            const layerSetupMs = performance.now() - layerSetupStarted;
            const publicationStarted = performance.now();
            // Fields, samplers and timeline keys publish in invocation order,
            // regardless of the order in which async preparation finishes.
            await beforePublication;
            if (disposed) throw Error('Frame publication cancelled: controller disposed');
            if (preparationError) throw preparationError;
            if (canStage) await Promise.all(staged.map((entry, i) => multiLayers[i].commitStaged(key, entry)));
            staged = [];
            releaseSharedKey(key);
            if (result.sampler) samplerByKey.set(key, result.sampler);
            if (currentKey === null) {
                currentKey = key;
                multiLayers.forEach(layer => layer.setActiveKey(key));
            }
            if (!loadedKeys.includes(key)) loadedKeys.push(key);
            if (!virtualKeys.includes(key)) virtualKeys.push(key);
            residentRecency.set(key, performance.now());
            retainedBytesByKey.set(key, estimateValueBytes(data));
            if (data?.[GEOMETRY_DIAGNOSTICS]) geometryDiagnosticsByKey.set(key, data[GEOMETRY_DIAGNOSTICS]);
            if (ringPolicy?.retainLocalFrames) cacheLocalFrame(key, data);
            recordDiagnostic('frame-added', {
                source: namespace, key, bytes: retainedBytesByKey.get(key),
                durationMs: performance.now() - started, makeLayersMs, layerSetupMs,
                publicationWaitMs: performance.now() - publicationStarted,
                ...(componentPreparation ? {componentPipeline: true} : {}),
                stagedPreparation: canStage, layers: setupResults,
                message: `${setupResults.length} layer(s)`,
            });
            console.info('[NMAP layer timing] Progressive frame prepared', {
                key, makeLayersMs, layerSetupMs, totalMs: performance.now() - started,
                layers: setupResults,
            });
            await enforceGpuBudget();
        } catch (error) {
            preparationError ??= error;
            staged.forEach((entry, i) => {if (entry) multiLayers[i].discardStaged(entry);});
            recordDiagnostic('frame-prepare-error', {source: namespace, key, message: error.message});
            throw error;
        } finally {activePreparations--; releasePublication();}
    }

    /** Register another loop time against the same analysis and GPU resources. */
    async function addFrameAlias(key, sourceKey) {
        if (key === sourceKey) return;
        if (disposed || !loadedKeys.includes(sourceKey) || loadedKeys.includes(key)) {
            throw new Error('Shared frame requires a loaded source and a new display key');
        }
        const started = performance.now();
        try {
            await Promise.all(multiLayers.map(layer => layer.addAlias(key, sourceKey)));
            if (disposed) throw new Error('Shared frame publication cancelled');
        } catch (error) {
            await Promise.all(multiLayers.map(layer => layer.removeField(key)));
            throw error;
        }
        let group = sharedFrameKeys.get(sourceKey);
        if (!group) {
            group = new Set([sourceKey]);
            sharedFrameKeys.set(sourceKey, group);
        }
        group.add(key);
        sharedFrameKeys.set(key, group);
        loadedKeys.push(key);
        if (!virtualKeys.includes(key)) virtualKeys.push(key);
        residentRecency.set(key, performance.now());
        retainedBytesByKey.set(key, 0);
        if (samplerByKey.has(sourceKey)) samplerByKey.set(key, samplerByKey.get(sourceKey));
        if (geometryDiagnosticsByKey.has(sourceKey)) geometryDiagnosticsByKey.set(key, geometryDiagnosticsByKey.get(sourceKey));
        if (localFrames.has(sourceKey)) localFrames.set(key, localFrames.get(sourceKey));
        recordDiagnostic('frame-shared', {source: namespace, key, sharedWith: sourceKey,
            bytes: 0, durationMs: performance.now() - started,
            message: `${multiLayers.length} layer(s) reused`});
        await enforceGpuBudget([key, sourceKey]);
    }

    /**
     * Remove a frame from all MultiPlotLayers, freeing the CPU-side field data.
     * If the key is currently displayed, the next frame is activated automatically.
     */
    async function removeResidentFrame(key) {
        const idx = loadedKeys.indexOf(key);
        if (idx === -1) return;

        // If we're about to remove the active frame, advance to the next one first
        if (currentKey === key) {
            const nextKey = loadedKeys[idx + 1] ?? loadedKeys[idx - 1] ?? null;
            if (nextKey) {
                currentKey = nextKey;
                multiLayers.forEach(ml => ml.setActiveKey(nextKey));
            }
        }

        await Promise.all(multiLayers.map(ml => ml.removeField(key)));
        samplerByKey.delete(key);
        const reclaimedBytes = releaseSharedKey(key) ? 0 : retainedBytesByKey.get(key) || 0;
        retainedBytesByKey.delete(key);
        geometryDiagnosticsByKey.delete(key);
        const remainingIndex = loadedKeys.indexOf(key);
        if (remainingIndex >= 0) loadedKeys.splice(remainingIndex, 1);
        recordDiagnostic('frame-purged', {
            source: namespace, key, reclaimedBytes: localFrames.has(key) ? 0 : reclaimedBytes,
            retainedLocally: localFrames.has(key), logicalFrameBytes: reclaimedBytes,
            message: `${multiLayers.length} layer(s) released`,
        });
    }

    /** Permanently remove a timeline key, as opposed to a GPU-ring eviction. */
    async function removeFrame(key) {
        // Stop queued restorations before waiting for an upload already in
        // progress. Otherwise an aging frame can reappear after its eviction.
        const pendingIndex = virtualKeys.indexOf(key);
        if (ringPolicy && pendingIndex >= 0) virtualKeys.splice(pendingIndex, 1);
        await pendingLoads.get(key)?.catch(() => {});
        await removeResidentFrame(key);
        const virtualIndex = virtualKeys.indexOf(key);
        if (virtualIndex >= 0) virtualKeys.splice(virtualIndex, 1);
        residentRecency.delete(key);
        localFrames.delete(key);
    }

    const controller = {
        // Expose loadedKeys as a live reference so callers always see the latest set
        get keys() { return virtualKeys; },

        getKey()      { return currentKey; },

        setKey(key) {
            currentKey = key;
            if (preparingTarget === null || preparingTarget === key) requestWindow(key);
            if (loadedKeys.includes(key)) {
                residentRecency.set(key, performance.now());
                multiLayers.forEach(ml => ml.setActiveKey(key));
                scheduleUploadAhead(key);
                return;
            }
            // Keep the last complete frame visible while restoration occurs.
            // Clearing the active key here caused a black flash at high speed.
            void ensureResident(key).then(async ready => {
                if (!ready || currentKey !== key) return;
                multiLayers.forEach(ml => ml.setActiveKey(key));
                scheduleUploadAhead(key);
                await enforceGpuBudget();
            }).catch(error => {
                if (!disposed) recordDiagnostic('gpu-frame-restore-error', {source: namespace, key, message: String(error)});
            });
        },

        configureFrameRing({keys, loadFrame, gpuBytes, uploadAhead = 4, maxFrames = Infinity, retainLocalFrames = false, maxLocalBytes = Infinity}) {
            if (!Number.isFinite(gpuBytes) || gpuBytes <= 0 || !(maxFrames === Infinity || Number.isInteger(maxFrames) && maxFrames >= 2)) throw Error('Invalid GPU frame cache limits');
            if (!(maxLocalBytes === Infinity || Number.isFinite(maxLocalBytes) && maxLocalBytes >= 0)) throw Error('Invalid local frame cache limit');
            if (retainLocalFrames && Number.isFinite(maxLocalBytes) && typeof loadFrame !== 'function') throw Error('A bounded local frame cache requires a reload function');
            virtualKeys = [...keys];
            ringPolicy = {loadFrame, gpuBytes, maxFrames, retainLocalFrames, maxLocalBytes, uploadAhead, dwellMs: 100, direction: 1};
            requestWindow(currentKey ?? firstKey);
            if (retainLocalFrames && firstKey !== null && firstData != null) cacheLocalFrame(firstKey, firstData);
            releaseBootstrapReferences();
            recordDiagnostic('gpu-frame-cache-config', {source: namespace, gpuBytes,
                maxLocalBytes: Number.isFinite(maxLocalBytes) ? maxLocalBytes : null,
                maxFrames: Number.isFinite(maxFrames) ? maxFrames : null, retainLocalFrames, uploadAhead});
            void enforceGpuBudget();
        },

        setPreloadEnabled(enabled) {
            preloadEnabled = enabled;
            requestWindow(preparingTarget ?? restoreTarget);
        },

        getFrameCacheDiagnostics(context = {}) {
            return {frameCount: localFrames.size, cpuBytes: measureFrameMemory(localFrames.values(), context).cpuBytes,
                residentFrames: loadedKeys.length, pendingRestores: pendingLoads.size,
                ...restoreScheduler.snapshot(),
                gpuBytesLimit: ringPolicy?.gpuBytes ?? null,
                cpuBytesLimit: Number.isFinite(ringPolicy?.maxLocalBytes) ? ringPolicy.maxLocalBytes : null,
                localEvictedFrames,
                frameLimit: Number.isFinite(ringPolicy?.maxFrames) ? ringPolicy.maxFrames : null};
        },

        dispose() {
            disposed = true;
            restoreScheduler.dispose();
            localFrames.clear();
            releaseBootstrapReferences();
            samplerByKey.clear();
            retainedBytesByKey.clear();
            geometryDiagnosticsByKey.clear();
            residentRecency.clear();
            sharedFrameKeys.clear();
            for (const key of componentFrames.keys()) discardComponentFrame(key);
        },
        get disposed() {return disposed;},

        prepareKey(key) {
            const revision = ++preparationRevision;
            preparingTarget = key;
            requestWindow(key);
            return ensureResident(key).finally(() => {
                if (preparationRevision === revision) preparingTarget = null;
            });
        },
        cancelPreparation() {
            preparationRevision++;preparingTarget = null;
            restoreScheduler.setWindow([]);
        },

        setPlaybackPolicy({dwellMs, direction = 1}) {
            if (ringPolicy && Number.isFinite(dwellMs)) {
                ringPolicy.dwellMs = Math.max(10, dwellMs);
                ringPolicy.direction = direction < 0 ? -1 : 1;
                ringPolicy.playing = true;
            }
        },

        /**
         * Return the sampler for the currently-displayed key, or null if
         * this product has no sampler.  appController calls this after
         * setKey() so _activeSampler always matches the visible frame.
         */
        getSampler() {
            return samplerByKey.get(currentKey) ?? null;
        },

        getGeometryDiagnostics() {
            if (!geometryDiagnosticsByKey.size) return null;
            const totals = {
                frameCount: geometryDiagnosticsByKey.size,
                featureCount: 0,
                coordinateCount: 0,
                logicalBytes: 0,
                sharedBytes: 0,
                retainedBytes: 0,
            };
            for (const item of geometryDiagnosticsByKey.values()) {
                totals.featureCount += item.featureCount || 0;
                totals.coordinateCount += item.coordinateCount || 0;
                totals.logicalBytes += item.logicalBytes || 0;
                totals.sharedBytes += item.sharedBytes || 0;
                totals.retainedBytes += item.retainedBytes || 0;
            }
            return totals;
        },

        stepForward() {
            const idx = virtualKeys.indexOf(currentKey);
            if (idx < virtualKeys.length - 1) this.setKey(virtualKeys[idx + 1]);
        },
        stepBackward() {
            const idx = virtualKeys.indexOf(currentKey);
            if (idx > 0) this.setKey(virtualKeys[idx - 1]);
        },
        hasNext() { return virtualKeys.indexOf(currentKey) < virtualKeys.length - 1; },
        hasPrev() { return virtualKeys.indexOf(currentKey) > 0; },

        // Hide all layers (render nothing) by clearing the active key.
        // MultiPlotLayer.render() short-circuits when field_key is null.
        hide() {
            currentKey = null;
            restoreScheduler.setWindow([]);
            multiLayers.forEach(ml => ml.setActiveKey(null));
        },
    };

    return {
        layers:     multiLayers,
        colorbars:  templateResult.colorbar ?? [],
        get sampler() {return samplerByKey.get(currentKey) ?? null;},
        controller,
        addFrame,
        addFrameAlias,
        componentPlan,
        stageComponent,
        commitComponentFrame,
        discardComponentFrames() {for (const key of componentFrames.keys()) discardComponentFrame(key);},
        removeFrame,
        ready: () => Promise.all(multiLayers.map(layer => layer.whenReady?.(componentPlan ? loadedKeys[0] : firstKey))),
    };
}

/** Mount stable empty layers before any field arrives; publish complete frames later. */
function buildProgressiveComponentLayers(productSuite, grid, namespace = '') {
    const plan = productSuite.make_components(grid);
    const ids = plan.components.flatMap(component => component.layerIds);
    if (productSuite.prepare_data || !plan.layerIds.length || new Set(ids).size !== ids.length ||
        new Set(plan.layerIds).size !== plan.layerIds.length ||
        ids.length !== plan.layerIds.length || plan.layerIds.some(id => !ids.includes(id))) {
        throw Error('Invalid component layer plan');
    }
    return buildProgressiveMultiLayers(productSuite, null, null, grid, namespace, true, plan);
}

function buildTemporalScatterometerLayers(
    productSuite,
    observations,
    frameSpecs,
    pointPolicy,
    namespace = '',
) {
    const frameWindows = frameSpecs.map(({frameKey, centerMs}) => {
        const window = pointWindow(centerMs, pointPolicy);
        return [frameKey, {
            startMinute: Math.floor(window.startMs / 60000),
            endMinute: Math.floor(window.endMs / 60000),
        }];
    });
    const layer = new TemporalScatterometerLayer(
        nsId(productSuite.layer_id ?? 'scatterometer-winds', namespace),
        observations,
        frameWindows,
        productSuite.scatterometer_options ?? {},
    );
    let currentKey = frameSpecs[0]?.frameKey ?? null;
    layer.setActiveKey(currentKey);
    const keys = frameSpecs.map(frame => frame.frameKey);
    return {
        layers: [layer],
        colorbars: productSuite.make_colorbars?.() ?? [],
        sampler: null,
        controller: {
            keys,
            getKey() { return currentKey; },
            setKey(key) {
                if (!keys.includes(key)) return;
                currentKey = key;
                layer.setActiveKey(key);
            },
            getSampler() { return null; },
            hide() { layer.setActiveKey(null); },
        },
        addFrame() {},
        removeFrame() {},
    };
}

export {
    buildStaticLayers,
    buildMultiLayers,
    buildProgressiveMultiLayers,
    buildProgressiveComponentLayers,
    buildTemporalScatterometerLayers,
};
