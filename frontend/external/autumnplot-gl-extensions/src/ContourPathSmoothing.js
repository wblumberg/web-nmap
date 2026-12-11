/** Chaikin corner cutting: O(vertices), bounded to eight times the input size.
 * Operates on contour geometry, never on scalar values. Open endpoints remain
 * fixed; closed paths remain closed. Independent paths never get joined.
 */
export function smoothContourPath(path, passes = 2) {
    if (!Number.isInteger(passes) || passes < 0 || passes > 3)
        throw new RangeError('Contour path smoothing passes must be an integer from 0 to 3');
    if (!passes || path.length < 3) return path;
    if (path.some(point => !Number.isFinite(point[0]) || !Number.isFinite(point[1]))) return path;
    const closed = path[0][0] === path.at(-1)[0] && path[0][1] === path.at(-1)[1];
    let points = closed ? path.slice(0, -1) : path;
    if (closed && points.length < 3) return path;
    for (let pass = 0; pass < passes; pass++) {
        const output = closed ? [] : [points[0]];
        const count = closed ? points.length : points.length - 1;
        for (let i = 0; i < count; i++) {
            const a = points[i], b = points[(i + 1) % points.length];
            output.push([.75*a[0] + .25*b[0], .75*a[1] + .25*b[1]],
                [.25*a[0] + .75*b[0], .25*a[1] + .75*b[1]]);
        }
        if (!closed) output.push(points.at(-1));
        points = output;
    }
    if (closed) points.push([...points[0]]);
    return points;
}

export function smoothPackedContourPaths(packed, passes) {
    // Validate even when a request has no contours.
    smoothContourPath([], passes);
    if (!passes) return packed;
    const paths = [], offsets = new Uint32Array(packed.offsets.length);
    let count = 0;
    for (let i = 0; i < packed.values.length; i++) {
        const path = [];
        for (let j = packed.offsets[i]; j < packed.offsets[i+1]; j++)
            path.push([packed.coordinates[2*j], packed.coordinates[2*j+1]]);
        const smoothed = smoothContourPath(path, passes);
        paths.push(smoothed); count += smoothed.length; offsets[i+1] = count;
    }
    const coordinates = new Float32Array(count * 2);
    let index = 0;
    for (const path of paths) for (const point of path) {coordinates[index++] = point[0]; coordinates[index++] = point[1];}
    return {values: packed.values, offsets, coordinates};
}

/** Compatibility path for upstream contours returned in geographic coordinates. */
export function smoothContourGeometry(contours, grid, passes) {
    if (!passes) return contours;
    return Object.fromEntries(Object.entries(contours).map(([level, paths]) => [level, paths.map(path =>
        smoothContourPath(path.map(([lon,lat]) => grid.transform(lon,lat)), passes)
            .map(([x,y]) => grid.transform(x,y,{inverse:true})))]));
}
