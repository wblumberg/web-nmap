import {writeDiagnosticInput} from './diagnostics/inputs.js';
import {Float16Array} from './decoding/float16.js';

export function prepareShearArrays({u, v, minimumKnots}) {
    if (!u || !v || u.length !== v.length) throw new Error('Shear component dimensions do not match');
    const count = u.length, uValues = new Float32Array(count), vValues = new Float32Array(count);
    const inputWithMissing = input => ({...input, missingValue: input.type === 'Float16Array'
        ? new Float16Array([input.missingValue ?? -9999])[0] : input.missingValue ?? -9999});
    writeDiagnosticInput(inputWithMissing(u), uValues, 1.94384);
    writeDiagnosticInput(inputWithMissing(v), vValues, 1.94384);
    const uKnots = new Float16Array(uValues), vKnots = new Float16Array(vValues);
    const magnitude = new Float16Array(count);
    for (let i = 0; i < count; i++) {
        const speed = Math.hypot(uKnots[i], vKnots[i]);
        magnitude[i] = Number.isFinite(speed) ? speed : NaN;
        if (!Number.isFinite(speed) || speed < minimumKnots) uKnots[i] = vKnots[i] = NaN;
    }
    return {u: uKnots.buffer, v: vKnots.buffer, magnitude: magnitude.buffer};
}
