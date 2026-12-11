/** Restrict processed model products to fields actually in the manifest. */
export function productAvailableForSource(product, source) {
    if (!source || !product.available_for?.includes(source.source_id)) return false;
    if (product.cozoc_diagnostic) return (product.data_keys || []).every(key => Object.hasOwn(source.variable_map || {}, key));
    if (product.transport === 'stored_contours') return Boolean(source.contour_products?.[product.contour_product]);
    if (!source.source_id.startsWith('DYNAMICAL_') && source.source_id !== 'SPC_REFS' && source.product_suite !== 'guidance-v1') return true;
    if (['requested-v1','model-v1'].includes(source.product_suite) && product.legacy_dynamical) return false;
    const fields = source.variable_map || {};
    return (product.data_keys || []).every(key => Object.hasOwn(fields, key));
}

/** GOES channels are separate sources; editing one keeps its sector's siblings. */
export function productSourceScope(sourceId, sources) {
    const selected = sources.find(source => source.source_id === sourceId);
    if (!selected?.source_group?.startsWith('GOES-')) return [sourceId];
    return sources.filter(source => source.source_group === selected.source_group
        && (selected.regions?.length ? source.regions?.some(region => selected.regions.includes(region))
            : source.source_id === sourceId)).map(source => source.source_id);
}
