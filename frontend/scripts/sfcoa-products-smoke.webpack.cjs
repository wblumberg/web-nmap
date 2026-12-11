const base = require('./diagnostics-smoke.webpack.cjs');
module.exports = {...base, entry: './scripts/sfcoa-products-smoke.browser.js',
    module: {rules: [{test: /\.wasm$/, type: 'asset/resource', generator: {filename: '[name].wasm'}}]},
    output: {...base.output, path: '/tmp/webnmap-sfcoa-products-smoke'}};
