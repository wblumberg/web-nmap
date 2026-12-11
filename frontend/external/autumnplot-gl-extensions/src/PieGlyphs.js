import {GlyphCollection} from './GlyphCollection.js';
import {positive, rgba, triangle} from './GlyphGeometry.js';

export function pieFractions(values, mode = 'amounts') {
    if (!['amounts', 'fractions'].includes(mode)) throw new Error('Pie mode must be amounts or fractions');
    if (!values?.length || !Array.from(values).every(v => Number.isFinite(v) && v >= 0)) throw new Error('Pie contributions must be finite and nonnegative');
    const max = Math.max(...values);
    if (!max) return null;
    // Scale before summing, so even very large valid amounts cannot overflow.
    const scaled = Array.from(values, v => v / max), sum = scaled.reduce((a, b) => a + b, 0);
    if (mode === 'fractions' && Math.abs(max * sum - 1) > 1e-6) throw new Error('Pie fractions must sum to one');
    return scaled.map(v => v / sum);
}

export class PieGlyphs extends GlyphCollection {
    constructor(records, options = {}) {
        const started = performance.now();
        const diameter = options.diameter_px ?? 70;
        positive(diameter, 'diameter_px');
        const o = {...options, width_px: diameter, height_px: diameter, mode: options.mode ?? 'amounts'};
        if (!['amounts', 'fractions'].includes(o.mode)) throw new Error('Pie mode must be amounts or fractions');
        const colors = options.colors ?? ['#ff806d', '#56dfbc', '#8bbdff', '#dfb4ff'];
        if (!colors.length) throw new Error('Pie colors must not be empty');
        const palette = colors.map(rgba), vertices = [], filtered = [];
        records.forEach(record => {
            const fractions = pieFractions(record.values, o.mode);
            if (!fractions) return;
            const id = filtered.length; filtered.push(record);
            let angle = -Math.PI / 2;
            fractions.forEach((fraction, index) => {
                const count = Math.ceil(fraction * 96);
                for (let step = 0; step < count; step++) {
                    const start = angle + step / count * fraction * 2 * Math.PI;
                    const end = angle + (step + 1) / count * fraction * 2 * Math.PI;
                    const point = theta => [diameter / 2 + Math.cos(theta) * (diameter / 2 - 1), diameter / 2 + Math.sin(theta) * (diameter / 2 - 1)];
                    triangle(vertices, [diameter / 2, diameter / 2], point(start), point(end), palette[index % palette.length], id);
                }
                angle += fraction * 2 * Math.PI;
            });
        });
        super(filtered, o, [], vertices, 'pie-empty');
        this.diagnostics.geometryMs = performance.now() - started;
    }

    queryPoint(point) {
        return super.queryPoint(point).filter(record => this.layout.some(item => item.record === record
            && Math.hypot(point.x - item.x - this.options.width_px / 2, point.y - item.y - this.options.height_px / 2) <= this.options.width_px / 2));
    }
}
