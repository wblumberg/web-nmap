/** Canonical model identities and human-readable native forecast inventories. */
import aliases from '../config/modelSources.generated.json';

export function canonicalSourceId(id, sources) {
    if (sources.some(source=>source.source_id===id)) return id;
    const canonical = aliases[id] || sources.find(source=>source.aliases?.includes(id))?.source_id;
    return canonical && sources.some(source=>source.source_id===canonical) ? canonical : id;
}

export function forecastHorizonLabel(hours) {
    if (!hours?.length) return 'no forecast steps';
    const ordered=[...new Set(hours)].sort((a,b)=>a-b);
    const deltas=ordered.slice(1).map((value,i)=>value-ordered[i]);
    const cadence=deltas.length && deltas.every(value=>value===deltas[0])
        ? deltas[0]===1 ? 'hourly' : `${deltas[0]*60}-min steps`
        : deltas.length ? 'mixed cadence' : 'one step';
    return `${ordered[0]}–${ordered.at(-1)} h · ${cadence}`;
}
