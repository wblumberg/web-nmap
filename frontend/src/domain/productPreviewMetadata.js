/** Metadata only: no DOM, field evaluation, network requests, or GPU setup. */
export function previewColor(value) {
    const color = value?.toRGBAHex?.() ?? value?.toRGBHex?.() ?? value;
    return typeof color === 'string' && /^(#[\da-f]{3,8}|[a-z]+|rgba?\([\d.,%\s]+\))$/i.test(color) ? color : null;
}

export function previewPalette(cmap) {
    if (!cmap) return null;
    const colors = Array.from(cmap.getColors?.() ?? cmap.colors ?? []).map(previewColor);
    const opacities = Array.from(cmap.getOpacities?.() ?? colors.map(() => 1));
    const levels = Array.from(cmap.levels ?? []);
    if (!colors.length || colors.some(color => !color)) return null;
    if (opacities.every((alpha, i) => alpha === 0 || /00$/i.test(colors[i]) && colors[i].length === 9)) return null;
    return {colors, opacities, levels: levels.length === colors.length + 1 && levels.every(Number.isFinite) ? levels : [],
        underflow: previewColor(cmap.underflow_color), overflow: previewColor(cmap.overflow_color)};
}

/** Adapters describe actual components or the build-time metadata shims. */
export function extractProductPreview(result, describe = component => ({kind: component.previewKind, opts: component.opts})) {
    const bands = [], seen = new Map(), usedMaps = new Set();
    const legends = (result?.colorbar ?? []).map(bar => bar?.previewLegend).filter(Boolean);
    const add = band => {
        if (!band || !band.colors?.length) return;
        const key = JSON.stringify([band.kind, band.colors, band.opacities, band.levels, band.dash]);
        if (!seen.has(key)) {seen.set(key, band); bands.push(band);}
        else {
            const previous = seen.get(key);
            if (!previous.names && band.names) previous.names = band.names;
            if (!previous.label && band.label) previous.label = band.label;
        }
    };
    for (const layer of result?.layers ?? []) {
        const component = layer.field ?? layer.plot ?? layer;
        const {kind, opts = {}} = describe(component) ?? {};
        if (!kind || kind === 'labels') continue;
        const maps = Array.isArray(opts.cmap) ? opts.cmap : [opts.cmap];
        let mapped = false;
        for (const cmap of maps) {
            const palette = previewPalette(cmap);
            if (!palette) continue;
            const legend = legends.find(item => item.cmap === cmap);
            add({...palette, kind, label: legend?.label ?? '', ticks: legend?.ticks ?? [], dash: typeof opts.line_style === 'string' ? opts.line_style : '-'});
            usedMaps.add(cmap);
            mapped = true;
        }
        if (mapped) continue;
        if (opts.colors?.length) {
            add({kind:'categorical', colors:opts.colors.map(previewColor).filter(Boolean), levels:[], label:''});
        } else if (kind === 'line' || kind === 'symbols') {
            const levels = opts.levels ?? [];
            const colors = typeof opts.color === 'function'
                ? [...new Set(levels.slice(0, 64).map(level => previewColor(opts.color(level))).filter(Boolean))]
                : [previewColor(opts.color)].filter(Boolean);
            add({kind, colors, levels:[], label:'', dash: typeof opts.line_style === 'string' ? opts.line_style : '-'});
        }
        if (opts.patterns?.length) add({kind:'pattern', colors:opts.patterns.map(pattern => previewColor(pattern.color)).filter(Boolean), levels:[], label:'Hatching'});
        if (opts.config) {
            const fixed = [];
            for (const spec of Object.values(opts.config)) {
                const palette = previewPalette(spec.cmap);
                if (palette) {
                    const legend = legends.find(item => item.cmap === spec.cmap);
                    add({...palette,kind:'symbols',label:legend?.label ?? 'Station symbols',ticks:legend?.ticks ?? []});
                    usedMaps.add(spec.cmap);
                } else if (previewColor(spec.color)) fixed.push(previewColor(spec.color));
            }
            if (fixed.length) add({kind:'categorical',colors:[...new Set(fixed)],levels:[],label:'Station symbols'});
        }
    }
    // Paintball keys and compound legends may be the only color description.
    for (const legend of legends) {
        if (legend.colors) add({kind:'categorical', colors:legend.colors.map(previewColor).filter(Boolean), levels:[], label:legend.label ?? '', names:legend.names});
        if (legend.cmap && !usedMaps.has(legend.cmap)) {
            const palette = previewPalette(legend.cmap);
            if (palette) add({...palette,kind:'fill',label:legend.label ?? '',ticks:legend.ticks ?? []});
        }
    }
    return bands;
}

export function previewGradient(band) {
    const {colors, opacities = [], levels = []} = band;
    const min = levels[0], span = levels.at(-1) - min;
    // A thumbnail has fewer pixels than some satellite palettes have bins.
    // Bound CSS gradient complexity; thousands of stops can exhaust browser
    // graphics resources when the GOES channel list is expanded.
    const count = Math.min(colors.length, 64);
    const indices = Array.from({length:count}, (_, i) => count === 1 ? 0 : Math.round(i * (colors.length - 1) / (count - 1)));
    return `linear-gradient(to right, ${indices.flatMap((index, segment) => {
        const color = colors[index], next = indices[segment + 1] ?? colors.length;
        const start = span > 0 ? 100 * (levels[index] - min) / span : 100 * index / colors.length;
        const end = span > 0 ? 100 * (levels[next] - min) / span : 100 * next / colors.length;
        // Hex alpha is already part of the color; an explicit zero opacity
        // from a ColorMap still needs to remain transparent in a swatch.
        const alpha = opacities[index];
        const paint = alpha === 0 ? 'transparent' : /^#[\da-f]{6}$/i.test(color) && alpha < 1
            ? color + Math.round(alpha * 255).toString(16).padStart(2,'0') : color;
        return [`${paint} ${start}%`, `${paint} ${end}%`];
    }).join(', ')})`;
}
