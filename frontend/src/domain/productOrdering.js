import {getProductPresentation} from './ensembleProductPresentation.js';

const collator = new Intl.Collator('en', {numeric: true, sensitivity: 'base'});

function compareKeys(left, right) {
    for (let i = 0; i < Math.max(left.length, right.length); i++) {
        const a = left[i] ?? '', b = right[i] ?? '';
        const result = typeof a === 'number' && typeof b === 'number' ? a - b : collator.compare(String(a), String(b));
        if (result) return result;
    }
    return 0;
}

/** Stable category order, then explicit product metadata or natural label order. */
export function groupOrderedProducts(entries, groupLabels) {
    const groups = new Map();
    for (const entry of entries) {
        const group = entry[1].group || 'misc';
        if (!groups.has(group)) groups.set(group, []);
        groups.get(group).push(entry);
    }
    const ranks = new Map(Object.keys(groupLabels).map((group, index) => [group, index]));
    return [...groups].sort(([a], [b]) =>
        (ranks.get(a) ?? Infinity) - (ranks.get(b) ?? Infinity) || collator.compare(a, b))
        .map(([group, products]) => [group, products.sort(([aKey, a], [bKey, b]) => {
            const aLabel = getProductPresentation(a, aKey).label;
            const bLabel = getProductPresentation(b, bKey).label;
            return compareKeys(a.sort_key ?? [aLabel], b.sort_key ?? [bLabel])
                || collator.compare(aLabel, bLabel) || collator.compare(aKey, bKey);
        })]);
}
