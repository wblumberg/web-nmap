import {afterEach, expect, it, vi} from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
const {ProductPreviewPlugin} = require('../../scripts/product-preview-plugin.cjs');
const webpackConfig = require('../../webpack.config.cjs');
const directories = [];
afterEach(() => {for (const directory of directories.splice(0)) fs.rmSync(directory, {recursive:true, force:true});});
const digest = filename => createHash('sha256').update(fs.readFileSync(filename)).digest('hex');

function fixture() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'webnmap-preview-plugin-'));
    directories.push(root);
    const input = path.join(root, 'product.js');
    fs.writeFileSync(input, 'original');
    const output = path.join(root, 'src/config/productPreviews.generated.json');
    fs.mkdirSync(path.dirname(output), {recursive:true});
    const callbacks = {};
    const compiler = {hooks:{
        beforeCompile:{tapPromise:(_, callback) => {callbacks.compile = callback;}},
        thisCompilation:{tap:(_, callback) => {callbacks.compilation = callback;}},
    }};
    const run = vi.fn(() => {
        fs.writeFileSync(output, '{}');
        return Promise.resolve({dependencies:[input], dependencyHashes:{[input]:digest(input)}});
    });
    new ProductPreviewPlugin({root, generate:run}).apply(compiler);
    return {root, input, output, callbacks, compiler, run};
}

it('skips unrelated edits, touches and generated writes; rebuilds for content changes', async () => {
    const f = fixture();
    await f.callbacks.compile();
    fs.writeFileSync(path.join(f.root, 'unrelated.js'), 'changed');
    fs.utimesSync(f.input, new Date(), new Date());
    fs.writeFileSync(f.output, '{}\n');
    await f.callbacks.compile();
    expect(f.run).toHaveBeenCalledTimes(1);
    const stat = fs.statSync(f.input);
    fs.writeFileSync(f.input, 'modified');
    fs.utimesSync(f.input, stat.atime, stat.mtime);
    await f.callbacks.compile();
    expect(f.run).toHaveBeenCalledTimes(2);
    const compilation = {fileDependencies:new Set()};
    f.callbacks.compilation(compilation);
    expect([...compilation.fileDependencies]).toEqual([f.input]);
    fs.unlinkSync(f.output);
    await f.callbacks.compile();
    expect(f.run).toHaveBeenCalledTimes(3);
});

it('retains fingerprints when files change during generation and retries failures', async () => {
    const f = fixture();
    f.run.mockImplementationOnce(async () => {
        const hash = digest(f.input);
        fs.writeFileSync(f.input, 'changed while generating');
        fs.writeFileSync(f.output, '{}');
        return {dependencies:[f.input], dependencyHashes:{[f.input]:hash}};
    });
    await f.callbacks.compile();
    f.run.mockRejectedValueOnce(new Error('decoder failed'));
    await expect(f.callbacks.compile()).rejects.toThrow('decoder failed');
    await f.callbacks.compile();
    expect(f.run).toHaveBeenCalledTimes(3);
});

it('coalesces overlapping compilation hooks', async () => {
    let finish;
    const f = fixture();
    f.run.mockImplementationOnce(() => new Promise(resolve => {finish = resolve;}));
    const first = f.callbacks.compile();
    const second = f.callbacks.compile();
    finish({dependencies:[f.input], dependencyHashes:{[f.input]:digest(f.input)}});
    await Promise.all([first, second]);
    expect(f.run).toHaveBeenCalledTimes(1);
});

it('runs CPU-heavy generation outside the compiler event loop', async () => {
    const f = fixture();
    fs.mkdirSync(path.join(f.root, 'scripts'));
    fs.writeFileSync(path.join(f.root, 'scripts/build-product-previews.mjs'), `
        import fs from 'node:fs';
        const end=Date.now()+200; while(Date.now()<end) {}
        fs.writeFileSync(${JSON.stringify(f.output)}, '{}');
        console.log(JSON.stringify({dependencies:[${JSON.stringify(f.input)}],
            dependencyHashes:{[${JSON.stringify(f.input)}]:${JSON.stringify(digest(f.input))}}}));
    `);
    new ProductPreviewPlugin({root:f.root}).apply(f.compiler);
    let completed = false;
    const generation = f.callbacks.compile().then(() => {completed = true;});
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(completed).toBe(false);
    await generation;
});

it('ignores public/generated compiler inputs and disables the separate static watcher', () => {
    const config = webpackConfig({}, {mode:'development'});
    expect(config.watchOptions.ignored).toContain('**/public/**');
    expect(config.watchOptions.ignored).toContain('**/productPreviews.generated.json');
    expect(config.devServer.static.every(item => item.watch === false)).toBe(true);
    expect(config.devServer.static[0].directory).toMatch(/public$/);
});
