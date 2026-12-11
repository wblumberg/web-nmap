/** Linear-time square-window extrema. No field conversion, coordinates or GPU work. */
export function findGridExtrema(data, ni, nj, options = {}) {
    const {radius = 8, minRange = 0, maxCount = 40} = options;
    if (![ni, nj].every(n => Number.isInteger(n) && n > 0) || data.length !== ni * nj)
        throw new RangeError('Grid dimensions must match data length');
    if (!Number.isInteger(radius) || radius < 1 || !Number.isFinite(minRange) || minRange < 0
        || !Number.isInteger(maxCount) || maxCount < 0) throw new RangeError('Invalid extrema options');
    const result = {minima: [], maxima: []};
    if (2 * radius >= Math.min(ni, nj) || maxCount === 0) return result;
    // Carry source indices through two monotonic deque passes. Equal values
    // retain the earliest index, making plateaus deterministic. Missing cells
    // win both comparisons, rejecting windows that cross missing-data holes.
    const wins = (a, b, sign) => !Number.isFinite(data[a])
        ? Number.isFinite(data[b]) || a < b
        : Number.isFinite(data[b]) && (sign * data[a] > sign * data[b] || data[a] === data[b] && a < b);
    const filter = sign => {
        const horizontal = new Int32Array(data.length), output = new Int32Array(data.length);
        const deque = new Int32Array(Math.max(ni, nj));
        for (let y = 0; y < nj; y++) {
            let head = 0, tail = 0, right = 0;
            for (let x = 0; x < ni; x++) {
                while (right < ni && right <= x + radius) {
                    const idx = y * ni + right++;
                    while (tail > head && wins(idx, deque[tail - 1], sign)) tail--;
                    deque[tail++] = idx;
                }
                while (head < tail && deque[head] % ni < x - radius) head++;
                horizontal[y * ni + x] = deque[head];
            }
        }
        for (let x = 0; x < ni; x++) {
            let head = 0, tail = 0, bottom = 0;
            for (let y = 0; y < nj; y++) {
                while (bottom < nj && bottom <= y + radius) {
                    const pos = bottom++ * ni + x;
                    while (tail > head && wins(horizontal[pos], horizontal[deque[tail - 1]], sign)) tail--;
                    deque[tail++] = pos;
                }
                while (head < tail && Math.floor(deque[head] / ni) < y - radius) head++;
                output[y * ni + x] = horizontal[deque[head]];
            }
        }
        return output;
    };
    const lows = filter(-1), highs = filter(1);
    for (let j = radius; j < nj - radius; j++) for (let i = radius; i < ni - radius; i++) {
        const index = j * ni + i, value = data[index];
        const range = data[highs[index]] - data[lows[index]];
        if (!Number.isFinite(value) || !Number.isFinite(range) || range <= minRange) continue;
        if (lows[index] === index) result.minima.push({index, i, j, value});
        if (highs[index] === index) result.maxima.push({index, i, j, value});
    }
    result.minima.sort((a,b) => a.value - b.value || a.index - b.index);
    result.maxima.sort((a,b) => b.value - a.value || a.index - b.index);
    result.minima.length = Math.min(maxCount, result.minima.length);
    result.maxima.length = Math.min(maxCount, result.maxima.length);
    return result;
}

/** Approximate a physical search radius at the grid center (regular grids). */
export function extremaRadiusForKm(grid, distanceKm = 200) {
    if (!(distanceKm > 0) || !Number.isFinite(distanceKm)) throw new RangeError('Invalid search distance');
    const {x, y} = grid.getGridCoords();
    const i = Math.floor((grid.ni - 1) / 2), j = Math.floor((grid.nj - 1) / 2);
    const center = grid.transform(x[i], y[j], {inverse: true});
    const distance = (a, b) => {
        const rad = Math.PI / 180, dlat = (b[1] - a[1]) * rad, dlon = (b[0] - a[0]) * rad;
        return 12742 * Math.asin(Math.sqrt(Math.min(1, Math.sin(dlat/2)**2
            + Math.cos(a[1]*rad)*Math.cos(b[1]*rad)*Math.sin(dlon/2)**2)));
    };
    const spacing = Math.max(distance(center, grid.transform(x[Math.min(i+1,grid.ni-1)],y[j],{inverse:true})),
        distance(center,grid.transform(x[i],y[Math.min(j+1,grid.nj-1)],{inverse:true})));
    if (!Number.isFinite(spacing) || spacing <= 0) throw new RangeError('Cannot determine grid spacing');
    return Math.max(1, Math.round(distanceKm / spacing));
}
