const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {execFile} = require('node:child_process');

const hashFile = filename => createHash('sha256').update(fs.readFileSync(filename)).digest('hex');

function runGenerator(root) {
  return new Promise((resolve, reject) => {
    // The VM and module conversion belong in another process: beforeCompile
    // may await them, but the dev server's event loop stays responsive.
    execFile(process.execPath, [path.join(root, 'scripts/build-product-previews.mjs'), '--report'],
      {cwd: root, timeout: 60_000, maxBuffer: 8 * 1024 * 1024}, (error, stdout, stderr) => {
        if (error) return reject(new Error(`Product preview generation failed: ${stderr || error.message}`));
        try {resolve(JSON.parse(stdout));} catch (error) {reject(error);}
      });
  });
}

class ProductPreviewPlugin {
  constructor({root = path.resolve(__dirname, '..'), generate = runGenerator} = {}) {
    this.root = root;
    this.generate = generate;
  }

  apply(compiler) {
    const output = path.join(this.root, 'src/config/productPreviews.generated.json');
    let hashes = new Map();
    let pending;
    const hasChanged = () => {
      if (!hashes.size || !fs.existsSync(output)) return true;
      for (const [filename, hash] of hashes) {
        try {if (hashFile(filename) !== hash) return true;} catch {return true;}
      }
      return false;
    };

    compiler.hooks.beforeCompile.tapPromise('ProductPreviews', async () => {
      if (pending) return pending;
      if (!hasChanged()) return;
      pending = this.generate(this.root).then(report => {
        if (!Array.isArray(report.dependencies) || !report.dependencyHashes) {
          throw new Error('Product preview generator returned no dependency fingerprints');
        }
        // These hashes describe the files read by the generator, rather than
        // snapshots taken after it finishes (an editor may save during a run).
        const next = new Map(report.dependencies.map(filename => {
          const hash = report.dependencyHashes[filename];
          if (!hash) throw new Error(`Missing preview dependency fingerprint: ${filename}`);
          return [filename, hash];
        }));
        hashes = next;
      });
      try {await pending;} finally {pending = undefined;}
    });

    compiler.hooks.thisCompilation.tap('ProductPreviews', compilation => {
      for (const filename of hashes.keys()) compilation.fileDependencies.add(filename);
    });
  }
}

// Compiler inputs are separate from HTTP static assets. Original product and
// palette sources remain watched; generated preview output cannot invalidate itself.
const ignoredPreviewWatchPaths = [
  '**/public/**',
  '**/productPreviews.generated.json',
];

module.exports = {ProductPreviewPlugin, ignoredPreviewWatchPaths};
