/** Definitions follow the owning counters, including their scope and limits. */
export const DIAGNOSTIC_HELP = {
    timelineFrames: 'Times selectable in the current map loop. Each time is one timeline frame, regardless of how many products or overlays are loaded.',
    layerFrames: 'Frame entries currently held by all rendered map layers, added together. One timeline time can need several layer entries. GPU caching can also keep fewer frames resident than the timeline contains; these counts need not match.',
    cpuArrays: 'Estimated memory in retained typed arrays for map data, including decoded frames cached locally for GPU restoration. This is part of browser memory, not an additional amount to add to the JS heap.',
    localFrames: 'Decoded frames kept in browser memory so evicted GPU frames can be restored without downloading them again. Their array bytes are already included in retained typed arrays. A frame may be counted for more than one source.',
    gpuMemory: 'Estimated GPU buffer and texture memory, with shared resources counted once. The number in parentheses counts GPU resources, not frames. Shader and graphics-driver overhead are excluded; some allocations may have no size estimate.',
    cpuReleased: 'CPU array bytes reported released after upload to the GPU. This describes renderer-reported savings, not current GPU usage or proof that the browser has returned memory to the operating system.',
    fieldCache: 'Decoded gridded fields cached from protobuf or JSON responses. Parentheses show cache entries; the large value shows estimated bytes. Zero is normal for products that use Zarr instead.',
    zarrCache: 'Decoded Zarr fields retained in browser memory. Parentheses show cache entries. Some imagery disables this cache after GPU upload, so zero does not mean the product failed to load. Compressed IndexedDB chunks are separate.',
    pointCache: 'Cached point and profile observation responses in browser memory. Parentheses show response entries, not individual stations, strikes, or soundings.',
    transportCaches: 'Combined bytes in the protobuf field, decoded Zarr, and point/profile caches. This is not total browser memory and excludes compressed IndexedDB storage. Do not add it to other estimates as though all categories were independent.',
    geometry: 'Estimated JavaScript object memory for retained geometry frames, such as warning polygons and tracks, after sharing unchanged features. The feature count is across frame entries and can include the same feature at several times.',
    geometrySavings: 'Estimated duplicate geometry bytes avoided by sharing unchanged features between adjacent frames. This is memory saved, not memory currently allocated.',
    heap: 'Browser-reported JavaScript heap in use, including more than map data. Available only in browsers that expose this measurement. n/a means unavailable, not zero memory use.',
    layer: 'Renderer layer identifier, including its source slot and segment when present. A single product can create several renderer layers.',
    frameAdded: 'A newly prepared frame entry was published to a renderer layer. This can happen during initial loading, autoupdate, or GPU-cache restoration; it does not always mean a new observation arrived.',
    framePurged: 'A renderer released a resident frame entry and its owned resources. This can be GPU-cache eviction or removal of an old timeline frame. Evicted frames can be restored while they remain on the timeline.',
    autoUpdate: 'A new live frame was committed and the retained timeline window was updated. Correlate these markers with preparation, purge, and restoration events when investigating a loop stall.',
    layerFrameCount: 'Frame entries currently resident in this renderer layer. Evicted GPU frames may remain selectable on the timeline and be restored when needed.',
    gpuResources: 'Count of GPU resources such as buffers and textures. A frame can use several resources, and frames may share them. Count alone does not indicate memory size.',
    averageLatency: 'Mean server request duration across each observed process’s recent request window, weighted by request count. Each process retains up to 500 finished or terminated request records. It excludes browser/network transfer and rendering time.',
    p95Latency: 'Server request duration at the 95th percentile: about 95% of requests in that process’s recent window were this fast or faster. With multiple processes, this displays the largest process p95, not a pooled percentile.',
    activeRequests: 'Requests in progress in the latest sample from each observed backend process, added together. Includes other API users and diagnostic polling; samples from different processes are not simultaneous.',
    windowErrors: 'Requests with HTTP status 400 or higher, or an incomplete response, in each observed process’s recent window of up to 500 requests. Windows are based on request count, not a fixed number of minutes, and include other API users. Old errors disappear as requests leave the window.',
    backendProcesses: 'Distinct API process instances observed by this browser’s diagnostics polling within the last 10 minutes. A multi-worker server may answer from different processes. This is not a count of requests or a guaranteed census of every running worker.',
    eventLoopDelay: 'Largest scheduling delay in each process’s rolling event-loop samples, taking the largest across observed processes. The monitor normally wakes every 250 ms and retains up to 500 samples. Large delays can indicate blocking work; this is not request duration.',
    inventoryScan: 'Longest duration among the retained recent inventory scans, across observed processes. Scans discover available files or frames. A large value can help explain slow catalog responses; it is not the latest scan or a process-lifetime maximum.',
    inventoryReuse: 'Left: inventory lookups served from a reusable snapshot. Right: full inventory scans. These counters are summed across observed processes and sources; they are not two values that should match.',
    incrementalInventory: 'Ready-store events applied incrementally to inventory snapshots, summed across observed processes and sources. Incremental updates avoid a full directory scan; this is not the number of browser autoupdates.',
    gcPause: 'Longest measured Python garbage-collection pause since monitoring started in a process, taking the largest across observed processes. Garbage collection reclaims unused objects and can delay other Python work. This maximum can stay high long after the pause ended; it is not the browser’s GC or a current pause.',
    metadataCache: 'Server grid-description cache hits versus misses, summed across observed processes. A hit reuses a grid description; a miss requires resolving it. These counters are separate from field-data caching and reset with their owning processes.',
    gridCache: 'Estimated bytes of gridded field data cached by the server, summed across observed processes. Parentheses show cache entries. This is separate from browser and Cloudflare caches.',
    gridHitRate: 'Server grid-cache hits divided by hits plus misses across observed processes. Higher reuse can reduce repeated field loading. n/a means no hits or misses have been reported, not a cache failure.',
    stallStacks: 'Captured Python thread call stacks during suspected event-loop stalls. They can show which code was running, but do not prove causation. Native code holding Python’s GIL can delay sampling, so an empty list does not rule out a stall.',
    gcDetails: 'Recent Python garbage collections lasting at least 10 ms, with generation, thread, process, and inventory operation when known. Only a bounded recent list is retained; the summary maximum covers the process lifetime since monitor startup.',
    ttfbP95: '95th-percentile server time to sending response headers in the recent request window. With multiple processes, this is the largest reported process p95. It excludes the browser’s network trip and differs from Delivery’s request-to-first-byte timing.',
    requestTime: 'Time the backend recorded this request finishing, displayed in your local timezone.',
    process: 'Identifier of the API process that handled this request. Use it to distinguish workers and correlate requests with stalls or GC records.',
    requestId: 'Identifier for correlating a browser request with backend diagnostics. IDs and server timings replayed from a cached response describe the original request, not a fresh backend call.',
    endpoint: 'API route and method recorded by the backend. Slow or failed rows can identify which operation needs investigation.',
    source: 'Weather data source associated with this request, when the backend can identify it.',
    status: 'HTTP response status: 2xx means success, 4xx indicates a request/client-side problem, and 5xx indicates a server failure. Incomplete responses can also count as window errors.',
    backendTtfb: 'Server elapsed time from receiving the request to starting response headers. It excludes network time to the browser and can be shorter than total time for a streamed response.',
    backendTotal: 'Server elapsed time through completion or termination of the response. It includes server-side streaming but excludes browser decoding and map rendering.',
    backendBytes: 'Response-body bytes counted by the backend. This is not total network traffic, browser memory, or necessarily the compressed size seen on the wire.',
    processFilter: 'Filter only the recent request table by API process. Summary cards and charts continue to combine all observed processes.',
    cloudflare: 'Recorded Zarr observations with a nonzero browser-measured network transfer and Cloudflare HIT, STALE, or UPDATING status. These indicate CDN reuse; the count is observations, not unique files or backend calls.',
    browserCache: 'Recorded Zarr observations identified as browser HTTP-cache reuse by resource timing. Cloudflare headers can survive in that cached response and describe its earlier delivery.',
    metadataMemory: 'Recorded Zarr metadata observations served from the application’s in-memory metadata cache. These reuse grid/array descriptions without another HTTP fetch.',
    indexeddb: 'Recorded compressed Zarr chunk observations served from persistent browser IndexedDB storage. This avoids re-downloading the chunk; decoding and GPU upload can still be needed.',
    otherHttp: 'Recorded Zarr observations with a measured network transfer that were not classified as Cloudflare cache reuse. These can include origin responses, validation, or another proxy; they do not prove a fresh backend field computation.',
    unconfirmed: 'Recorded observations whose delivery source cannot be established from available timing or cache markers. Missing or restricted browser timing is common. Unconfirmed does not mean the request failed or bypassed every cache.',
    deliveryObject: 'Requested Zarr object path. Hover a row path to see its full origin and path; several objects may be needed for one field or frame.',
    deliveryKind: 'Chunk: a piece of array data. Metadata: array/store descriptions used to interpret chunks. Bundle: several frame fields packaged into one response. Counts of these objects are not frame counts.',
    deliveredFrom: 'Best-supported delivery source using IndexedDB and metadata-cache markers, then browser resource timing and Cloudflare headers. Cache headers alone cannot reliably identify where this browser received the response.',
    cfStatus: 'Cloudflare’s cache-status header, when exposed. HIT indicates cache reuse; MISS needs an upstream response; STALE or UPDATING can serve cached data; BYPASS or DYNAMIC is not a cache hit. Local caches may replay this header. It does not report Tiered Cache participation.',
    age: 'Age header in seconds: how old a cached HTTP response was when its headers were supplied. A locally cached copy may retain that old value. This is not the age of the weather observation or time spent downloading.',
    frameField: 'Frame key and weather field associated with this object. One frame can require many chunks or fields, while metadata may be reused across frames.',
    connection: 'Browser resource-timing interval from connection start to connection end, including TLS when needed. Reusing a connection can make this zero. A dash means detailed timing was unavailable.',
    deliveryTtfb: 'Browser time from sending the HTTP request to receiving its first response byte, including network travel and any upstream wait. It is not a pure backend-processing measurement. A dash means detailed timing was unavailable.',
    download: 'Browser time from the first response byte to the last. It excludes field decoding, contour preparation, and GPU upload. A dash means detailed timing was unavailable.',
    deliveryBytes: 'Recorded response-body size, generally the compressed Zarr payload before decoding. This is not decoded array/GPU memory or total wire traffic including headers. Zero may mean the size was not recorded.',
    deliveryTotal: 'Observed object-fetch time through body reading when measured; otherwise time to response headers. Local-cache reads can also have timing. This excludes later field decoding and rendering.',
    deliveryMetadata: 'How the latest recorded Zarr frame obtained metadata: consolidated index combines descriptions; individual mode fetches them separately; frame bundles include their own metadata. Setup is metadata-loading time, not total frame time.',
    deliveryHistory: 'Counts are recorded Zarr delivery observations from retained diagnostic events, including repeated playback restores. They are not unique object counts. The table shows the latest 100; this view does not cover every API request.',
    memoryChart: 'Browser memory estimates over the rolling history. The categories overlap: typed arrays and geometry are part of browser memory, while GPU memory is estimated separately. Growth alone does not prove a leak.',
    framesChart: 'Compare selectable timeline times with resident layer frame entries and GPU resource counts. These measure different things and are not expected to be equal.',
    cacheChart: 'Decoded field and observation cache bytes in the browser over time. Empty caches can be normal for products that release decoded data after GPU upload.',
    latencyChart: 'Recorded timed operations and frame lifecycle markers over the browser history. Different event types measure different work; overlapping operations should not be added as sequential elapsed time.',
    backendLatencyChart: 'Server request latency across recent per-process request windows. Average is weighted by request count; p95 and TTFB p95 are the largest reported process percentiles. Polls normally arrive every 10 seconds while this panel is open.',
    activityChart: 'Latest active-request counts and recent-window errors across observed API processes. An error can remain in the window after a problem is resolved.',
    history: 'Browser samples are collected during idle time, approximately once per second, and retained for 10 minutes. Busy or backgrounded tabs can have sampling gaps.',
    eventTime: 'Time this browser recorded the event, displayed in your local timezone. Browser and backend timestamps use different clocks.',
    eventType: 'Operation or lifecycle event recorded by the app, such as a frame being prepared, restored, purged, or committed by autoupdate.',
    eventContext: 'Source, product, frame, field, level group, and message when available. These identify which operation and data were involved.',
    eventSize: 'Bytes reported for this event. Depending on the event, this can describe retained input, payload, or reclaimed memory; it is not always a network transfer size.',
    eventDuration: 'Elapsed time for the operation named by this row. Different operations can overlap, so durations are not generally additive.',
    eventStages: 'Timing breakdown when instrumented. Queue is waiting for work to start; compute is processing; copy, dispatch, return, and unpack describe data movement. A dash means no stage measurement was supplied.',
    pause: 'Pause or resume updates to the displayed panel. Diagnostics collection and backend polling continue; playback and ingest are unaffected.',
    clear: 'Clear this browser’s recorded events, samples, and backend history. This does not purge weather-data caches or reset counters inside backend processes.',
    exportJson: 'Download recorded samples, events, backend requests, and delivery details as JSON for troubleshooting, including measurements not visible in the current tab.',
    exportCsv: 'Download browser timeline samples as CSV for plotting. Use JSON when reporting event details, delivery observations, or backend behavior.',
};

export const helpAttributes = key => {
    if (!DIAGNOSTIC_HELP[key]) throw Error(`Unknown diagnostic help: ${key}`);
    return `data-md-help="${key}" tabindex="0"`;
};

/** Delegate events so refreshed metric cards keep their hover explanations. */
export function installDiagnosticHelp(panel) {
    const tooltip = document.createElement('div');
    tooltip.id = 'md-help-tooltip';
    tooltip.className = 'md-help-tooltip';
    tooltip.setAttribute('role', 'tooltip');
    tooltip.hidden = true;
    document.body.appendChild(tooltip);
    let anchor = null, currentKey = null, dismissedKey = null;
    const hide = () => {
        anchor?.removeAttribute('aria-describedby');
        anchor = null; currentKey = null; tooltip.hidden = true;
    };
    const show = target => {
        const next = target?.closest?.('[data-md-help]');
        if (!next || !panel.contains(next)) {dismissedKey = null; hide(); return;}
        const key = next.dataset.mdHelp;
        if (dismissedKey === key) return;
        dismissedKey = null;
        if (anchor !== next) anchor?.removeAttribute('aria-describedby');
        anchor = next;
        if (key !== currentKey) tooltip.textContent = DIAGNOSTIC_HELP[key];
        currentKey = key;
        next.setAttribute('aria-describedby', tooltip.id);
        tooltip.hidden = false;
        const rect = next.getBoundingClientRect(), box = tooltip.getBoundingClientRect();
        tooltip.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - box.width - 8))}px`;
        tooltip.style.top = `${Math.max(8, rect.bottom + box.height + 8 < window.innerHeight
            ? rect.bottom + 6 : rect.top - box.height - 6)}px`;
    };
    const move = event => show(event.target);
    const leave = () => {dismissedKey = null; hide();};
    const focusOut = event => {if (!panel.contains(event.relatedTarget)) leave(); else show(event.relatedTarget);};
    const keydown = event => {if (event.key === 'Escape') {dismissedKey = currentKey; hide();}};
    panel.addEventListener('pointermove', move);
    panel.addEventListener('pointerover', move);
    panel.addEventListener('pointerleave', leave);
    panel.addEventListener('focusin', move);
    panel.addEventListener('focusout', focusOut);
    document.addEventListener('keydown', keydown);
    window.addEventListener('resize', leave);
    panel.addEventListener('scroll', leave, true);
    return {
        hide: leave,
        destroy() {
            leave(); tooltip.remove();
            panel.removeEventListener('pointermove', move);
            panel.removeEventListener('pointerover', move);
            panel.removeEventListener('pointerleave', leave);
            panel.removeEventListener('focusin', move);
            panel.removeEventListener('focusout', focusOut);
            document.removeEventListener('keydown', keydown);
            window.removeEventListener('resize', leave);
            panel.removeEventListener('scroll', leave, true);
        },
    };
}
