/** Enable only the two native 500-mb recipes; the existing path is the control. */
export function componentPipelineOptions(sourceId, productId, storage) {
    const eligible = (['DYNAMICAL_RRFS', 'DYNAMICAL_RRFS84'].includes(sourceId) &&
        productId === 'dynamical_suite_upper_air_500hpa_grid') ||
        (sourceId === 'SPC_REFS' && productId === 'spc_refs_upper_air_500hpa_grid');
    return {enabled: eligible && storage?.getItem('webnmap.componentPipeline') === 'on',
        maxFrames: 3, fetchConcurrency: 2};
}

/**
 * Field fetches and component preparation have independent completion queues.
 * A slow component never holds a fetch slot or prevents ready work in another
 * admitted frame. Only publication is ordered. The frame window includes all
 * fetched, preparing, ready and currently publishing frames.
 * On failure/cancellation, stop admitting work and drain every active callback.
 */
export function runComponentFramePipeline({frames, components, fetchField, prepareComponent,
    publishFrame, maxFrames = 3, fetchConcurrency = 2, isCancelled = () => false,
    onEvent = () => {}}) {
    if (!Number.isInteger(maxFrames) || maxFrames < 1 || maxFrames > 4 ||
        !Number.isInteger(fetchConcurrency) || fetchConcurrency < 1 || fetchConcurrency > 4) {
        throw Error('Invalid component pipeline limits');
    }
    const componentIds = new Set(components.map(component => component.id));
    const variables = [...new Set(components.flatMap(component => component.dataKeys))];
    if (!components.length || componentIds.size !== components.length ||
        components.some(component => !component.dataKeys?.length)) throw Error('Invalid component dependencies');
    return new Promise((resolve, reject) => {
        const states = new Map(), fetchQueue = [];
        let nextFrame = 0, nextPublish = 0, fetching = 0, running = 0;
        let publishing = false, failure = null;
        const fail = error => {failure ??= error; fetchQueue.length = 0;};
        const start = operation => {
            running++;
            Promise.resolve().then(operation).catch(fail).finally(() => {running--; pump();});
        };
        const prepareReady = state => {
            for (const component of components) {
                if (failure || state.started.has(component.id) ||
                    !component.dataKeys.every(name => Object.hasOwn(state.fields, name))) continue;
                state.started.add(component.id);
                start(async () => {
                    if (isCancelled()) throw Error('Component pipeline cancelled');
                    const started = performance.now();
                    onEvent('component-start', {frame: state.frame, component: component.id});
                    await prepareComponent(state.frame, component, state.fields);
                    state.ready.add(component.id);
                    onEvent('component-ready', {frame: state.frame, component: component.id,
                        durationMs: performance.now() - started});
                });
            }
        };
        function pump() {
            if (isCancelled()) fail(Error('Component pipeline cancelled'));
            if (failure) {
                if (!running) reject(failure);
                return;
            }
            while (nextFrame < frames.length && states.size < maxFrames) {
                const index = nextFrame++, frame = frames[index];
                const state = {frame, index, fields: {}, started: new Set(), ready: new Set(), admittedAt: performance.now()};
                states.set(index, state);
                for (const name of variables) fetchQueue.push({state, name});
            }
            while (fetching < fetchConcurrency && fetchQueue.length) {
                const {state, name} = fetchQueue.shift();
                fetching++;
                start(async () => {
                    try {
                        if (failure || isCancelled()) throw failure ?? Error('Component pipeline cancelled');
                        const started = performance.now();
                        const field = await fetchField(state.frame, name);
                        if (failure || isCancelled()) throw failure ?? Error('Component pipeline cancelled');
                        if (field == null) throw Error(`Missing component field: ${name}`);
                        state.fields[name] = field;
                        onEvent('component-field-ready', {frame: state.frame, variable: name,
                            durationMs: performance.now() - started});
                        prepareReady(state);
                    } finally {fetching--;}
                });
            }
            const head = states.get(nextPublish);
            if (!publishing && head?.ready.size === components.length) {
                publishing = true;
                start(async () => {
                    if (failure || isCancelled()) throw failure ?? Error('Component pipeline cancelled');
                    await publishFrame(head.frame, head.fields);
                    onEvent('component-frame-published', {frame: head.frame,
                        durationMs: performance.now() - head.admittedAt});
                    states.delete(nextPublish++);
                    publishing = false;
                });
            }
            if (nextPublish === frames.length && !running) resolve();
        }
        pump();
    });
}
