// Binary bridge for tools/plot_sfcoa_diagnostics.py. Uses the production WASM engine.
import {readFile, writeFile} from 'node:fs/promises';
import {createDiagnosticsEngine} from '../src/services/diagnostics/engine.js';
const directory = process.argv[2];
if (!directory) throw new Error('Usage: node sfcoa-diagnostic-fields.mjs WORK_DIRECTORY');
const {grid} = JSON.parse(await readFile(`${directory}/request.json`, 'utf8'));
const engine = await createDiagnosticsEngine(await readFile(new URL('../src/wasm/diagnostics2d.wasm', import.meta.url)));
async function input(name) {
    const bytes = await readFile(`${directory}/${name}.f32`);
    return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}
const report = {};
for (const level of [850, 250]) {
    const result = engine.calculate({grid, u: await input(`u${level}`), v: await input(`v${level}`),
        ...(level === 850 ? {scalar: await input('t850'), scalarUnits: 'K'} : {}),
        windReference: 'earth', axesReference: 'earth',
        outputs: level === 850 ? ['advection', 'totalDeformation', 'dilatationAxis', 'contractionAxis'] : ['divergence']});
    report[level] = {backend: result.backend, timing: result.timing, fields: {}};
    for (const [name, field] of Object.entries(result.fields)) {
        await writeFile(`${directory}/${name}.f32`, Buffer.from(field.data.buffer));
        report[level].fields[name] = {units: field.units, basis: field.basis};
    }
}
await writeFile(`${directory}/wasm-report.json`, JSON.stringify(report, null, 2));
