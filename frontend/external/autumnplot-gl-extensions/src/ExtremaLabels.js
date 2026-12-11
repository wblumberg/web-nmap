import {GeometryComponent} from './Geometry.js';
import {findGridExtrema} from './GridExtrema.js';

/** Reusable labels for structured scalar fields; evaluates the field once. */
export class ExtremaLabels extends GeometryComponent {
    constructor(field, options = {}) {
        const raw = field.renderCPU(), grid = raw.grid;
        const extrema = options.extrema ?? findGridExtrema(raw.data, grid.ni, grid.nj, options);
        const {x, y} = grid.getGridCoords();
        const features = [];
        const format = options.formatValue ?? (value => String(Math.round(value)));
        for (const [kind, points] of Object.entries(extrema)) for (const point of points) {
            // Project only the retained centers, never the entire model grid.
            const coordinates = grid.transform(x[point.i], y[point.j], {inverse: true});
            if (!coordinates.every(Number.isFinite)) continue;
            const color = kind === 'maxima' ? options.highColor ?? '#72aaff' : options.lowColor ?? '#ff7777';
            const style = {text_color: color, text_halo: options.halo ?? true, text_halo_color: '#000000'};
            features.push({geometry: {type: 'Point', coordinates}, text: kind === 'maxima' ? options.highLabel ?? 'H' : options.lowLabel ?? 'L',
                style: {...style, text_font_size: options.fontSize ?? 24}});
            features.push({geometry: {type: 'Point', coordinates}, text: format(point.value),
                // TextCollection uses positive screen offsets toward the top.
                style: {...style, text_font_size: options.valueFontSize ?? 14, text_offset_y: options.valueOffsetY ?? -22}});
        }
        super(features, {font_url_template: options.font_url_template ?? '/static/font/{fontstack}/{range}.pbf'});
        this.extrema = extrema;
    }
}
