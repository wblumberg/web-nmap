/** Glyph-local geometry. Coordinates are CSS pixels, origin at top left. */
export function positive(value, name) {
    if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be positive and finite`);
    return value;
}

export function increasingRange(range, name) {
    if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isFinite) || range[1] <= range[0]) {
        throw new Error(`${name} must contain two increasing finite numbers`);
    }
    return range;
}

export function pressureRange(range) {
    if (!Array.isArray(range) || range.length !== 2 || !range.every(p => Number.isFinite(p) && p > 0)
        || range[0] <= range[1]) throw new Error('pressure_range_hpa must be [bottom, top], bottom > top > 0');
    return range;
}

export function pressureY(pressure, range, height) {
    return height * Math.log(range[0] / pressure) / Math.log(range[0] / range[1]);
}

/** Liang–Barsky clipping, including segments with both endpoints outside. */
export function clipSegment(a, b, width, height) {
    if (![...a, ...b].every(Number.isFinite)) return null;
    const dx = b[0] - a[0], dy = b[1] - a[1];
    let lo = 0, hi = 1;
    for (const [p, q] of [[-dx, a[0]], [dx, width - a[0]], [-dy, a[1]], [dy, height - a[1]]]) {
        if (p === 0) {if (q < 0) return null; continue;}
        const r = q / p;
        if (p < 0) lo = Math.max(lo, r); else hi = Math.min(hi, r);
        if (lo > hi) return null;
    }
    return [[a[0] + lo * dx, a[1] + lo * dy], [a[0] + hi * dx, a[1] + hi * dy]];
}

export function rgba(hex) {
    if (!/^#[\da-f]{6}([\da-f]{2})?$/i.test(hex)) throw new Error('Glyph colors must be #rrggbb or #rrggbbaa');
    return [1, 3, 5, 7].map((start, i) => i === 3 && hex.length === 7 ? 1 : parseInt(hex.slice(start, start + 2), 16) / 255);
}

// Interleaved [local x,y, r,g,b,a, record index]; one material for every chart.
export function triangle(out, a, b, c, color, id = 0) {
    for (const point of [a, b, c]) out.push(...point, ...color, id);
}

export function rectangle(out, x, y, width, height, color, id = 0) {
    triangle(out, [x, y], [x + width, y], [x + width, y + height], color, id);
    triangle(out, [x, y], [x + width, y + height], [x, y + height], color, id);
}

export function line(out, a, b, color, id = 0, thickness = 1, bounds = null) {
    if (bounds) {
        const clipped = clipSegment(a, b, ...bounds);
        if (!clipped) return;
        [a, b] = clipped;
    }
    const distance = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!distance) return;
    const dx = -(b[1] - a[1]) / distance * thickness / 2;
    const dy = (b[0] - a[0]) / distance * thickness / 2;
    triangle(out, [a[0] + dx, a[1] + dy], [a[0] - dx, a[1] - dy], [b[0] + dx, b[1] + dy], color, id);
    triangle(out, [a[0] - dx, a[1] - dy], [b[0] - dx, b[1] - dy], [b[0] + dx, b[1] + dy], color, id);
}

export function chartBackground(width, height) {
    const out = [];
    rectangle(out, 0, 0, width, height, rgba('#111e30e8'));
    const border = rgba('#7b91ad');
    for (const [a, b] of [[[0, 0], [width, 0]], [[width, 0], [width, height]],
        [[width, height], [0, height]], [[0, height], [0, 0]]]) line(out, a, b, border);
    return out;
}

/** Strict canonical input, descending sort, first row at a duplicate level wins.
 * Null/NaN values stay missing independently; never compact a variable array.
 */
export function profileRows(record, coordinate, keys, descending = true) {
    const levels = record[coordinate];
    if (!levels || keys.some(key => !record[key] || record[key].length !== levels.length)) {
        throw new Error(`Aligned ${coordinate} and value arrays are required`);
    }
    if (!Array.from(levels).every(v => Number.isFinite(v) && (coordinate !== 'pressure_hpa' || v > 0))) {
        throw new Error(`Invalid ${coordinate} level`);
    }
    const seen = new Set();
    return Array.from(levels, (level, index) => ({level, index}))
        .sort((a, b) => descending ? b.level - a.level : a.level - b.level)
        .filter(({level}) => {if (seen.has(level)) return false; seen.add(level); return true;})
        .map(({level, index}) => ({level, values: keys.map(key => record[key][index])}));
}

export function addTrace(out, rows, variable, project, color, id, options) {
    let previous = null;
    for (const row of rows) {
        const value = row.values[variable];
        if (!Number.isFinite(value) || (options.surface_pressure_hpa !== undefined && row.level > options.surface_pressure_hpa)) {
            previous = null; continue;
        }
        const point = project(value, row.level);
        if (previous && Math.abs(row.level - previous.level) <= options.max_gap) {
            line(out, previous.point, point, color, id, 2, options.bounds);
        }
        previous = {point, level: row.level};
    }
}
