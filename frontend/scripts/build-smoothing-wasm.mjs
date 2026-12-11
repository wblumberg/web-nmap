import {readFile, writeFile} from 'node:fs/promises';
import wabtFactory from 'wabt';

const source = new URL('../src/wasm/smooth2d.wat', import.meta.url);
const output = new URL('../src/wasm/smooth2d.wasm', import.meta.url);
const wabt = await wabtFactory();
const module = wabt.parseWat(source.pathname, await readFile(source, 'utf8'), {bulk_memory: true});
try {
    module.resolveNames();
    module.validate();
    const {buffer} = module.toBinary({canonicalize_lebs: true, write_debug_names: false});
    await writeFile(output, buffer);
    console.log(`Built smooth2d.wasm (${buffer.length} bytes)`);
} finally {module.destroy();}
