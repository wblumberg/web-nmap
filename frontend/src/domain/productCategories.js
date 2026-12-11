export const STORM_ATTRIBUTE_SUBGROUPS = {
    reflectivity: 'Reflectivity',
    updraft_helicity: 'Updraft Helicity',
    updraft_speed: 'Updraft Speed',
    downdraft_speed: 'Downdraft Speed',
    surface_winds: 'Surface Winds',
    hail: 'Hail',
    probabilistic_guidance: 'Probabilistic Guidance',
    other: 'Other Storm Attributes',
};

/** Preserve the existing product order within each storm attribute type. */
export function groupProductSubcategories(group, entries) {
    if (group !== 'storm_attributes' || !entries.some(([, product]) => product.subgroup)) {
        return [[null, entries]];
    }
    const groups = new Map();
    for (const entry of entries) {
        const subgroup = Object.hasOwn(STORM_ATTRIBUTE_SUBGROUPS, entry[1].subgroup) ? entry[1].subgroup : 'other';
        if (!groups.has(subgroup)) groups.set(subgroup, []);
        groups.get(subgroup).push(entry);
    }
    return Object.keys(STORM_ATTRIBUTE_SUBGROUPS).filter(key => groups.has(key))
        .map(key => [key, groups.get(key)]);
}

export function productCategoryPath(product) {
    if (!product) return [];
    const group = product.group || 'misc';
    return group === 'storm_attributes'
        ? [group, `${group}/${Object.hasOwn(STORM_ATTRIBUTE_SUBGROUPS, product.subgroup) ? product.subgroup : 'other'}`]
        : [group];
}
