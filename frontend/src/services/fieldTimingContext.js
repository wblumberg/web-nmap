// Weak ownership keeps diagnostics from retaining grids after frame eviction.
const contexts = new WeakMap();
let active = {};

export function fieldTimingContext(value) {
    return {...active, ...(value && contexts.get(value)), ...(value?.data && contexts.get(value.data))};
}

export function tagFieldTiming(value, context) {
    if (!value || typeof value !== 'object') return value;
    const details = {...contexts.get(value), ...context};
    contexts.set(value, details);
    if (value.data && typeof value.data === 'object') contexts.set(value.data, details);
    return value;
}

/** Scope only synchronous product construction; asynchronous frames must never
 * share a mutable current-frame context. Workers receive captured plain data.
 */
export function withFieldTimingContext(data, context, build) {
    const previous = active;
    active = {...context};
    for (const [field, value] of Object.entries(data ?? {})) {
        if (value?.data) tagFieldTiming(value, {...fieldTimingContext(value), ...context, field});
    }
    try {
        const result = build();
        for (const layer of result.layers ?? result) {
            const seen = new Set();
            const visit = value => {
                if (!value || typeof value !== 'object' || seen.has(value)) return;
                seen.add(value);
                if (value.data && value.grid) {
                    const known = fieldTimingContext(value);
                    tagFieldTiming(value, {...context, ...known,
                        field: known.field ?? layer.id, fieldKind: known.fieldKind ?? (known.field ? 'source' : 'derived-layer')});
                }
                visit(value.field);
                visit(value.contours);
            };
            visit(layer.field);
        }
        return result;
    } finally {
        active = previous;
    }
}
