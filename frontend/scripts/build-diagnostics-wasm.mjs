import {readFile, writeFile} from 'node:fs/promises';
import wabtFactory from 'wabt';
const source = new URL('../src/wasm/diagnostics2d.wat', import.meta.url);
const wabt = await wabtFactory();
const module = wabt.parseWat(source.pathname, await readFile(source, 'utf8'));
try {
    module.resolveNames(); module.validate();
    const {buffer} = module.toBinary({canonicalize_lebs: true, write_debug_names: false});
    await writeFile(new URL('../src/wasm/diagnostics2d.wasm', import.meta.url), buffer);
    console.log(`Built diagnostics2d.wasm (${buffer.length} bytes)`);
} finally {module.destroy();}
