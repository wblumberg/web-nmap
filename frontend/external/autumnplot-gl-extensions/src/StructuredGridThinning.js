/** Structured grids use a nested power-of-two lattice for zoom-dependent density. */
function normalizeThinFactor(value) {
    if (!Number.isFinite(value) || value <= 0 || value > Number.MAX_SAFE_INTEGER) {
        throw new RangeError('Structured-grid thin_fac must be positive, finite and at most Number.MAX_SAFE_INTEGER');
    }
    // Round up so an arbitrary product setting cannot accidentally increase density.
    return 2 ** Math.max(0, Math.ceil(Math.log2(value)));
}

function axisMinZoom(length, spacing) {
    const zooms = new Uint8Array(length);
    for (let index = 0; index < length; index++) {
        let zoom = 1;
        // Always stop at unit spacing. Upstream continues into subnormal numbers
        // for non-power-of-two factors (and never terminates for NaN/zero).
        for (let step = spacing; step > 1 && index % step !== 0; step /= 2) zoom++;
        zooms[index] = zoom;
    }
    return zooms;
}

/** Correctness fixes for autumnplot-gl 4.1.1, independent of optional resource sharing.
 * Patch the common base so plain Barbs, shared Barbs and structured StationPlots
 * all use the same lattice for geometry, visibility and sampled wind textures.
 * Unstructured observation grids keep their upstream thinning semantics.
 */
export function installStructuredGridThinning(StructuredGrid) {
    const prototype = StructuredGrid.prototype;
    const originalThin = prototype.xyThinFromMaxZoom;
    const originalZoom = prototype.getMinVisibleZoom;

    function xyThinFromMaxZoom(thin_fac, map_max_zoom) {
        if (!Number.isFinite(map_max_zoom)) throw new RangeError('Map maximum zoom must be finite');
        const tiers = Math.log2(normalizeThinFactor(thin_fac));
        // Visibility levels are integers even when the map's zoom limit is fractional.
        const stride = 2 ** Math.max(tiers + 1 - Math.floor(map_max_zoom), 0);
        return [stride, stride];
    }

    function getMinVisibleZoom(thin_fac) {
        const spacing = Math.max(1, normalizeThinFactor(thin_fac) / Math.max(this.thin_x, this.thin_y));
        const xZoom = axisMinZoom(this.ni, spacing), yZoom = axisMinZoom(this.nj, spacing);
        const zooms = new Uint8Array(this.ni * this.nj);
        // Iterate the retained grid, not ni*thin_x by nj*thin_y. Upstream's
        // expanded loops both waste work and overwrite the following rows.
        for (let j = 0; j < this.nj; j++) {
            for (let i = 0; i < this.ni; i++) zooms[j * this.ni + i] = Math.max(xZoom[i], yZoom[j]);
        }
        return zooms;
    }

    prototype.xyThinFromMaxZoom = xyThinFromMaxZoom;
    prototype.getMinVisibleZoom = getMinVisibleZoom;
    return () => {
        if (prototype.xyThinFromMaxZoom === xyThinFromMaxZoom) prototype.xyThinFromMaxZoom = originalThin;
        if (prototype.getMinVisibleZoom === getMinVisibleZoom) prototype.getMinVisibleZoom = originalZoom;
    };
}
