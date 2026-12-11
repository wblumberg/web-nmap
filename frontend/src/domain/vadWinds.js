/** VAD heights are MSL; interpolate earth-relative components, never direction. */
export const MS_TO_KT = 1.94384449;
// Permit nearby levels, but do not fill multi-kilometre holes in a profile.
export const VAD_MAX_INTERPOLATION_GAP_KM = 1;
const finite = value => typeof value === 'number' && Number.isFinite(value);

export function windFromUV(u, v) {
    if (!finite(u) || !finite(v)) return [null, null];
    return [Math.hypot(u, v) * MS_TO_KT, (Math.atan2(-u, -v) * 180 / Math.PI + 360) % 360];
}

/** Preserve array positions so missing heights cannot shift winds to other levels. */
export function normalizeProfileAltitudeKm(altitude) {
    const units = String(altitude?.units ?? '').trim().toLowerCase();
    const scale = {km: 1, m: 0.001, meters: 0.001, metres: 0.001,
        ft: 0.0003048, feet: 0.0003048, '100ft': 0.03048}[units];
    return (altitude?.values || []).map(value =>
        scale !== undefined && finite(value) && value !== -9999 ? value * scale : null);
}

export function interpolateProfileWind(profileVars, targetKmMsl, {
    maxGapKm = VAD_MAX_INTERPOLATION_GAP_KM,
} = {}) {
    if (!finite(targetKmMsl)) return [null, null];
    const heights = normalizeProfileAltitudeKm(profileVars?.altitude);
    const u = profileVars?.u_wind?.values || [];
    const v = profileVars?.v_wind?.values || [];
    const points = [];
    for (let i = 0; i < Math.min(heights.length, u.length, v.length); i++) {
        if (finite(heights[i]) && finite(u[i]) && finite(v[i]) && u[i] !== -9999 && v[i] !== -9999) {
            points.push({z: heights[i], u: u[i], v: v[i]});
        }
    }
    points.sort((a, b) => a.z - b.z);
    // An exact observation remains usable even if its neighbouring levels are missing.
    const exact = points.find(point => Math.abs(point.z - targetKmMsl) < 1e-9);
    if (exact) return [exact.u, exact.v];
    for (let i = 1; i < points.length; i++) {
        const lower = points[i - 1], upper = points[i];
        if (lower.z >= targetKmMsl || upper.z <= targetKmMsl) continue;
        const gap = upper.z - lower.z;
        if (gap > maxGapKm) return [null, null];
        const weight = (targetKmMsl - lower.z) / gap;
        return [lower.u + weight * (upper.u - lower.u), lower.v + weight * (upper.v - lower.v)];
    }
    // No extrapolation: the highest available low-level wind is not a 3/6-km wind.
    return [null, null];
}
