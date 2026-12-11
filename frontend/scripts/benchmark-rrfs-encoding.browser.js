import {runProbe} from './rrfs-encoding-probe.js';
(async () => {
    const manifest = await (await fetch('/manifest.json')).json();
    const report = await runProbe(manifest, async path => new Uint8Array(await (await fetch(`/${path}`)).arrayBuffer()),
        text => {document.body.textContent = text;});
    await fetch('/results', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(report)});
    document.body.textContent = 'Benchmark complete';
})().catch(async error => {
    document.body.textContent = error.stack;
    await fetch('/error', {method: 'POST', body: error.stack});
});
