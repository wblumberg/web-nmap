import {normalizeZarrTransportOrigin} from './zarrTransportOrigin.js';

/** Independent of renderer settings so the A/B test changes only delivery. */
export function forecastFrameBundleOptions(sourceId, productId, storage, frontendOrigin) {
    const eligible = ['DYNAMICAL_RRFS', 'DYNAMICAL_RRFS84'].includes(sourceId) &&
        productId === 'dynamical_suite_upper_air_500hpa_grid';
    const options = {frameBundles: eligible && storage?.getItem('webnmap.zarrFrameBundles') !== 'off'};
    const directOrigin = eligible
        ? normalizeZarrTransportOrigin(storage?.getItem('webnmap.zarrDirectOrigin'), frontendOrigin) : null;
    if (directOrigin) options.zarrTransportOrigin = directOrigin;
    return options;
}
