import * as apgl from 'autumnplot-gl';

export const ISOBARIC_COLORS = Object.freeze({
    height: '#FFFBB9',
    wind: '#929292',
    belowFreezing: '#60A5FA',
    freezing: '#7B219F',
    aboveFreezing: '#F87171',
});

let temperatureColors;

/** Match the reference 141×71 GEFS map's density, on the renderer's power-of-two lattice. */
export function isobaricBarbThinFactor(grid) {
    const width = grid?.ni ?? 1, height = grid?.nj ?? 1;
    if (![width, height].every(value => Number.isInteger(value) && value > 0)) {
        throw new RangeError('Isobaric barbs require positive integer grid dimensions');
    }
    const desired = 32 * Math.max(width, height) / 141;
    return 2 ** Math.max(0, Math.round(Math.log2(desired)));
}

/** One contour geometry calculation; the narrow central bin isolates 0°C. */
export function makeIsobaricTemperatureContour(field, options) {
    temperatureColors ??= new apgl.ColorMap([-0.001, 0.001], [ISOBARIC_COLORS.freezing], {
        underflow_color: ISOBARIC_COLORS.belowFreezing,
        overflow_color: ISOBARIC_COLORS.aboveFreezing,
    });
    return new apgl.Contour(field, {...options, interval: 2, color: ISOBARIC_COLORS.aboveFreezing, cmap: temperatureColors});
}

/** Color labels by their level while sharing the original contour geometry.
 * Keep one plot component/layer so existing frame staging and stacking stay stable.
 */
export function makeIsobaricTemperatureLabels(contour, options) {
    const labels = new apgl.ContourLabels(contour, {...options, text_color: ISOBARIC_COLORS.aboveFreezing});
    labels.colorGroups = [
        [ISOBARIC_COLORS.belowFreezing, level => level < 0],
        [ISOBARIC_COLORS.freezing, level => level === 0],
        [ISOBARIC_COLORS.aboveFreezing, level => level > 0],
    ].map(([color, accepts]) => new apgl.ContourLabels({
        async getContours() {
            const geometry = await contour.getContours();
            return Object.fromEntries(Object.entries(geometry).filter(([level]) => accepts(Number(level))));
        },
    }, {...options, text_color: color}));
    labels.onAdd = async (map, gl) => {
        labels.gl_elems = {map, gl};
        await Promise.all(labels.colorGroups.map(group => group.onAdd(map, gl)));
    };
    labels.updateField = async () => {
        await Promise.all(labels.colorGroups.map(group => group.updateField()));
    };
    labels.render = (gl, arg) => labels.colorGroups.forEach(group => group.render(gl, arg));
    labels.dispose = gl => {
        labels.colorGroups.forEach(group => group.dispose?.(gl));
        labels.gl_elems = null;
    };
    return labels;
}
