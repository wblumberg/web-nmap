import * as apgl from 'autumnplot-gl';
import {extractProductPreview, previewColor} from '../domain/productPreviewMetadata.js';

const ids = new WeakMap();
const captured = new Set(), runtime = new Map();
let manifest, loading;

export function loadProductPreviews() {
    loading ??= import('../config/productPreviews.generated.json').then(module => {
        manifest = module.default;
        if (typeof document !== 'undefined') document.dispatchEvent(new CustomEvent('product-previews-loaded'));
    }).catch(() => {loading = null;});
    return loading;
}

export function registerProductPreviewRegistry(registry) {
    for (const [id, product] of Object.entries(registry)) ids.set(product, id);
}

export function getProductPreview(id) {
    return runtime.get(id) ?? (manifest?.products[id] ?? []).map(band => ({...manifest.palettes[band.palette], ...band}));
}

// A few feature products describe their scale only in their already-built SVG
// legend. Read those existing nodes rather than running their plotting code.
export function extractLegendPreview(svg) {
    if (!svg?.querySelectorAll) return null;
    const cells = [...svg.querySelectorAll('rect[fill]')];
    const colors = cells.map(cell => previewColor(cell.getAttribute('fill')));
    if (!colors.length || colors.some(color => !color)) return null;
    const text = [...svg.querySelectorAll('text')].map(node => node.textContent);
    const ticks = text.map(Number).filter(Number.isFinite);
    return {kind:ticks.length ? 'fill' : 'categorical', colors,
        opacities:cells.map(cell => Number(cell.getAttribute('opacity') ?? 1)),
        levels:[], ticks, label:ticks.length ? text.at(-1) : '',
        ...(ticks.length ? {} : {names:text})};
}

/** Called only as part of a real product build; never builds a layer for the selector. */
export function captureProductPreview(product, result, componentId = '') {
    const id = ids.get(product);
    if (!id || captured.has(`${id}/${componentId}`)) return;
    captured.add(`${id}/${componentId}`);
    const bands = extractProductPreview(Array.isArray(result) ? {layers:result} : result, component => {
        const instance = name => typeof apgl[name] === 'function' && component instanceof apgl[name];
        const opts = component.opts ?? {};
        if (instance('ContourLabels') || component.contours && component.components) return null;
        return {kind: instance('Contour') ? 'line' : instance('Paintball') ? 'categorical'
            : instance('Barbs') || instance('StationPlot') ? 'symbols' : opts.cmap ? 'fill' : null, opts};
    });
    if (!bands.length) bands.push(...(result?.colorbar ?? []).map(extractLegendPreview).filter(Boolean));
    if (!bands.length) return;
    const authored = getProductPreview(id);
    bands.forEach((band, index) => {
        if (authored[index]?.kind !== band.kind) return;
        band.label ||= authored[index].label ?? '';
        if (!band.ticks?.length) band.ticks = authored[index].ticks ?? [];
    });
    runtime.set(id, [...(runtime.get(id) ?? []), ...bands]);
    if (typeof document !== 'undefined') document.dispatchEvent(new CustomEvent('product-preview-updated', {detail: {id}}));
}
