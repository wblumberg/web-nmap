import { GeometryComponent } from './Geometry.js';

const RAD = Math.PI / 180;
// Great-circle endpoint; u/v and angles are always earth-relative.
function endpoint(coord, angle, km) {
    const distance = km / 6371.229;
    const lat = coord.lat * RAD;
    const bearing = Math.PI / 2 - angle;
    const lat2 = Math.asin(Math.sin(lat) * Math.cos(distance)
        + Math.cos(lat) * Math.sin(distance) * Math.cos(bearing));
    const lon2 = coord.lon * RAD + Math.atan2(Math.sin(bearing) * Math.sin(distance) * Math.cos(lat),
        Math.cos(distance) - Math.sin(lat) * Math.sin(lat2));
    // Keep longitudes continuous across the dateline for the line renderer.
    return [lon2 / RAD, lat2 / RAD];
}
function validCoord(coord) {
    return Number.isFinite(coord?.lon) && Number.isFinite(coord?.lat) && Math.abs(coord.lat) < 90;
}
function positive(value, name) {
    if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be positive and finite`);
    return value;
}

/** Records: {coord: {lon, lat}, u, v}. Length in km = magnitude * km_per_unit.
 * Vectors point toward (u east, v north); zero and missing vectors are omitted.
 */
export function createVectorArrows(records, options = {}) {
    const scale = positive(options.km_per_unit ?? 1, 'km_per_unit');
    const head = positive(options.head_fraction ?? 0.25, 'head_fraction');
    if (head > 1) throw new Error('head_fraction must be <= 1');
    const features = records.flatMap(({ coord, u, v }) => {
        if (!validCoord(coord) || !Number.isFinite(u) || !Number.isFinite(v)) return [];
        const magnitude = Math.hypot(u, v);
        if (!magnitude) return [];
        const angle = Math.atan2(v, u);
        const length = magnitude * scale;
        const tip = endpoint(coord, angle, length);
        const tipCoord = { lon: tip[0], lat: tip[1] };
        // Reverse bearing at the tip accounts for meridian convergence.
        const a = coord.lat * RAD, b = tip[1] * RAD, dl = (coord.lon - tip[0]) * RAD;
        const back = Math.PI / 2 - Math.atan2(Math.sin(dl) * Math.cos(a),
            Math.cos(b) * Math.sin(a) - Math.sin(b) * Math.cos(a) * Math.cos(dl));
        return [{ geometry: { type: 'MultiLineString', coordinates: [
            [[coord.lon, coord.lat], tip],
            [endpoint(tipCoord, back - Math.PI / 6, length * head), tip,
                endpoint(tipCoord, back + Math.PI / 6, length * head)],
        ] }, style: options.style }];
    });
    return new GeometryComponent(features, options);
}

/** Records: {coord, stretching, shearing} in a common rate unit.
 * stretching = du/dx - dv/dy; shearing = dv/dx + du/dy, in earth axes.
 * The positive eigenvector of the trace-free symmetric strain tensor gives
 * the dilatation axis: theta = atan2(shearing, stretching)/2 (east CCW).
 * Alternatively supply angle_deg directly. Axes have no directional arrowhead.
 */
export function createDeformationAxes(records, options = {}) {
    const length = positive(options.length_km ?? 100, 'length_km');
    const features = records.flatMap(({ coord, angle_deg, stretching, shearing }) => {
        if (!validCoord(coord)) return [];
        let angle;
        if (Number.isFinite(angle_deg)) angle = angle_deg * RAD;
        else {
            if (!Number.isFinite(stretching) || !Number.isFinite(shearing)
                || Math.hypot(stretching, shearing) === 0) return [];
            angle = Math.atan2(shearing, stretching) / 2;
        }
        return [{ geometry: { type: 'LineString', coordinates: [
            endpoint(coord, angle + Math.PI, length / 2),
            [coord.lon, coord.lat], endpoint(coord, angle, length / 2),
        ] }, style: options.style }];
    });
    return new GeometryComponent(features, options);
}
