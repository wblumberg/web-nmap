import {withConsolidatedMetadata} from 'zarrita';

/** Open a native store's index once, before opening its requested arrays.
 *
 * The proxy exposes v2-compatible metadata, including for native v3 stores.
 * Forecast-hour URLs are virtual views whose shapes/filters differ from the
 * native store; their existing metadata path must remain authoritative.
 */
export async function openZarrMetadataStore(store, baseUrl) {
    if (/\/fhr\/[^/]+\/?$/.test(new URL(baseUrl).pathname)) {
        return {store, metadataMode: 'individual-virtual', metadataLoadMs: 0};
    }
    const started = performance.now();
    try {
        const consolidated = await withConsolidatedMetadata(store, {format: 'v2'});
        return {store: consolidated, metadataMode: 'consolidated', metadataLoadMs: performance.now() - started};
    } catch (error) {
        // Consolidation is optional for old stores and rolling deployments.
        // A failed index is not retained; subsequent loads can retry it. Array
        // metadata and chunk failures still surface through the ordinary reader.
        return {store, metadataMode: 'individual-fallback', metadataLoadMs: performance.now() - started,
            metadataFallback: String(error.message ?? error).slice(0, 240)};
    }
}
