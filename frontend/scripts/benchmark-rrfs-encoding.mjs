import {readFile, writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {runProbe} from './rrfs-encoding-probe.js';
const [directory, output] = process.argv.slice(2);
if (!directory || !output) throw new Error('Usage: node scripts/benchmark-rrfs-encoding.mjs CANDIDATE_DIR REPORT.json');
const report = await runProbe(JSON.parse(await readFile(resolve(directory, 'manifest.json'), 'utf8')),
    async path => new Uint8Array(await readFile(resolve(directory, path))));
await writeFile(output, JSON.stringify(report, null, 2) + '\n');
console.log(`Wrote ${report.records.length} measurements to ${output}`);
