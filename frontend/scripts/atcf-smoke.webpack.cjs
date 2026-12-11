const path = require('path');
module.exports = {
    mode: 'development', context: path.resolve(__dirname, '..'),
    entry: './scripts/atcf-smoke.browser.js',
    output: {path: '/tmp/webnmap-atcf-smoke', filename: 'probe.js', publicPath: '/'},
    resolve: {extensions: ['.js', '.ts']},
    module: {rules: [{test: /\.wasm$/, type: 'asset/resource', generator: {filename: '[name].wasm'}}]},
    performance: {hints: false},
};
