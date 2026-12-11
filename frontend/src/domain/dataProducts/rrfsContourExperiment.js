import * as apgl from 'autumnplot-gl';
import {resolveSmoothingOptions} from '../smoothingOptions.js';
import {recordDiagnostic} from '../../services/mapDiagnostics.js';

/** Scope to the selected RRFS product; HRRR uses the same base recipe. */
export function configureRrfsContourExperiment(product, sourceId, productId, storage) {
    if (!['DYNAMICAL_RRFS', 'DYNAMICAL_RRFS84'].includes(sourceId) || productId !== 'dynamical_suite_upper_air_500hpa_grid') return product;
    const raw = storage?.getItem('webnmap.rrfs500ContourFwhmKm');
    const requested = raw === 'off' ? 0 : raw == null || raw === '' ? 12 : Number(raw);
    const fwhmKm = Number.isFinite(requested) && requested >= 0 && requested <= 30 ? requested : 12;
    const enabled = fwhmKm > 0 && storage?.getItem('webnmap.packedContours') !== 'off';
    recordDiagnostic('contour-smoothing-config', {source: sourceId, product: productId,
        enabled, fwhmKm, method: 'binomial', backend: 'wasm', fields: ['geopotential_height_500hpa','temperature_500hpa'],
        ...(!enabled && fwhmKm > 0 ? {message: 'Requires packed contour path; experiment disabled'} : {})});
    if (!enabled) return product;
    const smoothLayers = (layers, grid) => {
        const settings = resolveSmoothingOptions({method: 'binomial', fwhmKm, grid});
        for (const layer of layers) {
            const fieldName = layer.id.endsWith('_height_contours') ? 'geopotential_height_500hpa'
                : layer.id.endsWith('_temperature_contours') ? 'temperature_500hpa' : null;
            if (!fieldName) continue;
            // Share the original input buffer; the worker message copies it.
            // Only this contour field carries the preprocessing instruction.
            const original = layer.field.field;
            const field = new apgl.RawScalarField(grid, original.data);
            field.contourSmoothing = {method: 'binomial', fwhmKm, ...settings, field: fieldName};
            layer.field.field = field;
        }
        // Labels reference the same Contour objects, so line/label caches
        // share one smoothing call. The original sampler is unchanged.
        return layers;
    };
    return {...product, title: `${product.title} · contour smoothing ${fwhmKm} km FWHM`,
        ...(product.make_components ? {make_components(grid) {
            const plan = product.make_components.call(product, grid);
            return {...plan, components: plan.components.map(component => ({...component,
                make_layers(data) {return smoothLayers(component.make_layers(data), grid);},
            }))};
        }} : {}),
        make_layers(data, grid) {
            const output = product.make_layers.call(product, data, grid);
            smoothLayers(output.layers, grid);
            return output;
        },
    };
}
