import {createGridGeometry} from './gridGeometry.js';
import {describeDiagnosticGrid} from './autumnplotGrid.js';
import {serializeDiagnosticInput, writeDiagnosticInput} from './inputs.js';
import {createDiagnosticSmoother} from './smoothing.js';

export const DIAGNOSTICS = Object.freeze(['advection', 'divergence', 'vorticity',
    'stretchingDeformation', 'shearingDeformation', 'totalDeformation',
    'dilatationAxis', 'contractionAxis', 'frontogenesis', 'gradientX', 'gradientY']);
const SCALAR = new Set(['advection', 'frontogenesis', 'gradientX', 'gradientY']);
const AXES = new Set(['dilatationAxis', 'contractionAxis']);
const POINTER_BYTES = 64;
const PAGE = 65536;

export async function createDiagnosticsEngine(bytes, {maxMemoryBytes = 256 * 1024 * 1024} = {}) {
    if (!Number.isFinite(maxMemoryBytes) || maxMemoryBytes < PAGE || maxMemoryBytes > 2 ** 31) throw new Error('Invalid diagnostics memory budget');
    const {instance} = await WebAssembly.instantiate(bytes, {math: {sin: Math.sin, cos: Math.cos, atan2: Math.atan2}});
    const wasm = instance.exports;
    let geometry = null, gridKey = null, metricBytes = 0;
    function ensure(required) {
        if (Math.ceil(required / PAGE) * PAGE > maxMemoryBytes || required > 2 ** 31) throw new Error('Requested diagnostic grid/outputs exceed the WASM memory budget');
        if (required > wasm.memory.buffer.byteLength) wasm.memory.grow(Math.ceil((required - wasm.memory.buffer.byteLength) / PAGE));
    }
    return {
        calculate(request, serialized = false) {
            const started = performance.now();
            const grid = describeDiagnosticGrid(request.grid, request.gridOptions);
            const count = grid.ni * grid.nj;
            const outputs = request.outputs ?? ['divergence', 'vorticity', 'totalDeformation'];
            if (!Array.isArray(outputs) || !outputs.length || new Set(outputs).size !== outputs.length || outputs.some(key => !DIAGNOSTICS.includes(key))) {
                throw new Error('Choose unique supported diagnostic outputs');
            }
            const wind = request.wind;
            const windReference = request.windReference ?? wind?.relative_to;
            if (!['earth', 'grid'].includes(windReference)) throw new Error('Specify windReference as earth or grid (or supply an Autumnplot vector field)');
            if (request.windUnits != null && !['m/s', 'm s-1', 'knots', 'kt'].includes(request.windUnits)) throw new Error('windUnits must be m/s or knots');
            const axesReference = request.axesReference ?? 'earth';
            if (!['earth', 'grid'].includes(axesReference)) throw new Error('axesReference must be earth or grid');
            const axisTolerance = request.axisTolerance ?? 1e-12;
            if (!Number.isFinite(axisTolerance) || axisTolerance < 0) throw new Error('axisTolerance must be finite and nonnegative');
            const needsScalar = outputs.some(key => SCALAR.has(key));
            if (needsScalar && request.scalar == null) throw new Error('These diagnostics require a scalar (potential temperature for standard frontogenesis)');
            const key = JSON.stringify(grid);
            const estimatedMetrics = ['lambert','lcc'].includes(grid.grid_type) ? count * 32 : grid.nj * 24;
            if (!Number.isInteger(grid.ni) || !Number.isInteger(grid.nj) || grid.ni < 3 || grid.nj < 3 || !Number.isSafeInteger(count)) throw new Error('Invalid diagnostic grid dimensions');
            ensure(POINTER_BYTES + estimatedMetrics + count * (24 + outputs.length * 4));
            let gridBuildMs = 0;
            if (key !== gridKey) {
                const buildStarted = performance.now();
                const next = createGridGeometry(grid);
                new Float64Array(wasm.memory.buffer, POINTER_BYTES, next.metrics.length).set(next.metrics);
                metricBytes = next.metrics.byteLength;
                geometry = {...next, metrics: undefined};
                gridKey = key;
                gridBuildMs = performance.now() - buildStarted;
            }
            const {nx, ny, mode, dx, dy, wrap} = geometry;
            const uOffset = POINTER_BYTES + metricBytes, vOffset = uOffset + count * 8, scalarOffset = vOffset + count * 8;
            let outputOffset = scalarOffset + count * 8;
            const pointers = new Uint32Array(wasm.memory.buffer, 0, DIAGNOSTICS.length);
            pointers.fill(0);
            const locations = {};
            for (const name of outputs) {locations[name] = outputOffset; pointers[DIAGNOSTICS.indexOf(name)] = outputOffset; outputOffset += count * 4;}
            const copyStarted = performance.now();
            const packed = value => serialized ? value : serializeDiagnosticInput(value, count);
            const multiplier = ['knots','kt'].includes(request.windUnits) ? 1852 / 3600 : 1;
            writeDiagnosticInput(packed(request.u ?? wind?.u), new Float64Array(wasm.memory.buffer, uOffset, count), multiplier);
            writeDiagnosticInput(packed(request.v ?? wind?.v), new Float64Array(wasm.memory.buffer, vOffset, count), multiplier);
            if (needsScalar) writeDiagnosticInput(packed(request.scalar), new Float64Array(wasm.memory.buffer, scalarOffset, count));
            const inputCopyMs = performance.now() - copyStarted;
            const smoothingStarted = performance.now();
            if (request.smoothing) {
                if (!mode) throw new Error('Physical diagnostic smoothing currently requires a Lambert grid');
                const smooth = createDiagnosticSmoother(nx, ny, dx, dy, request.smoothing.sigmaKm);
                for (const offset of [uOffset, vOffset, ...(needsScalar ? [scalarOffset] : [])]) {
                    smooth(new Float64Array(wasm.memory.buffer, offset, count));
                }
            }
            const smoothingMs = performance.now() - smoothingStarted;
            let flags = outputs.some(key => !['advection','gradientX','gradientY'].includes(key)) ? 1 : 0;
            if (needsScalar) flags |= 2;
            if (outputs.some(key => AXES.has(key))) flags |= 4;
            const computeStarted = performance.now();
            if (mode && windReference === 'earth') wasm.rotate(uOffset, vOffset, count, POINTER_BYTES);
            wasm.calculate(uOffset, vOffset, scalarOffset, nx, ny, dx, dy, mode, POINTER_BYTES, wrap, flags, axesReference === 'earth' ? 1 : 0, axisTolerance);
            const computeMs = performance.now() - computeStarted;
            const scalarUnits = request.scalarUnits ?? 'scalar-unit';
            const fields = {};
            for (const name of outputs) {
                const units = AXES.has(name) ? 'rad' : name === 'advection' ? `${scalarUnits} s-1`
                    : name === 'frontogenesis' ? `${scalarUnits} m-1 s-1`
                    : name.startsWith('gradient') ? `${scalarUnits} m-1` : 's-1';
                fields[name] = {basis: AXES.has(name) ? axesReference : ['stretchingDeformation','shearingDeformation','gradientX','gradientY'].includes(name) ? 'physical-grid' : 'invariant', data: new Float32Array(wasm.memory.buffer, locations[name], count).slice(), units,
                    ...(AXES.has(name) ? {axesReference, convention: 'counterclockwise from x (east for earth axes), modulo pi'} : {})};
            }
            return {fields, grid, earth: geometry.earth, windReference, axesReference, backend: 'wasm',
                smoothingBackend: request.smoothing?.sigmaKm > 0 ? 'javascript-float64' : null,
                smoothing: request.smoothing ?? null,
                timing: {gridBuildMs, inputCopyMs, smoothingMs, computeMs, totalMs: performance.now() - started, wasmBytes: wasm.memory.buffer.byteLength}};
        },
        get memoryBytes() {return wasm.memory.buffer.byteLength;},
    };
}
