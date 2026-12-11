import {Contour} from 'autumnplot-gl';

const geometryCache = new WeakMap();
const mercator = ([lon, lat]) => [(lon + 180) / 360,
    (1 - Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360)) / Math.PI) / 2];

function segmentDistanceSquared(p, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const length = dx*dx + dy*dy;
    const t = length ? Math.max(0, Math.min(1, ((p[0]-a[0])*dx + (p[1]-a[1])*dy) / length)) : 0;
    return (p[0]-a[0]-t*dx)**2 + (p[1]-a[1]-t*dy)**2;
}

/** Ramer-Douglas-Peucker in projected map coordinates. Original endpoints and
 * independent paths stay intact; scalar values and label geometry are untouched.
 */
export function simplifyContourPath(path, tolerance) {
    if (!Number.isFinite(tolerance) || tolerance < 0) throw Error('Invalid contour display tolerance');
    if (!tolerance || path.length < 3) return path;
    const projected = path.map(mercator);
    if (projected.some(p => !p.every(Number.isFinite))) return path;
    const kept = new Uint8Array(path.length);
    kept[0] = kept[path.length-1] = 1;
    const stack = [0, path.length-1], limit = tolerance*tolerance;
    while (stack.length) {
        const end = stack.pop(), start = stack.pop();
        let distance = limit, farthest = -1;
        for (let i = start+1; i < end; i++) {
            const value = segmentDistanceSquared(projected[i], projected[start], projected[end]);
            if (value > distance) {distance = value; farthest = i;}
        }
        if (farthest >= 0) {
            kept[farthest] = 1;
            stack.push(start, farthest, farthest, end);
        }
    }
    const result = path.filter((_, i) => kept[i]);
    const closed = path[0][0] === path.at(-1)[0] && path[0][1] === path.at(-1)[1];
    // Never collapse a closed contour into a point or a two-point line.
    return closed && result.length < 4 ? path : result;
}

export function simplifyContourGeometry(geometry, tolerance) {
    let entries = geometryCache.get(geometry);
    if (!entries) {entries = new Map(); geometryCache.set(geometry, entries);}
    if (!entries.has(tolerance)) entries.set(tolerance, Object.fromEntries(Object.entries(geometry)
        .map(([level, paths]) => [level, paths.map(path => simplifyContourPath(path, tolerance))])));
    return entries.get(tolerance);
}

/** Keep display error below 1/4 CSS pixel at the map's maximum Mercator zoom.
 * Labels explicitly use getLabelContours(), retaining native placement exactly.
 */
export class SimplifiedContour extends Contour {
    constructor(field, options) {super(field, options); this.maxZoom = 7;}
    async onAdd(map, gl) {
        this.maxZoom = Math.max(0, map.getMaxZoom());
        await super.onAdd(map, gl);
    }
    getLabelContours() {return super.getContours();}
    async getContours() {
        const geometry = await this.getLabelContours();
        return simplifyContourGeometry(geometry, .25 / (512 * 2**this.maxZoom));
    }
}
