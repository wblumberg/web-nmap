const path = require('path');
module.exports = {
    mode: 'development', context: path.resolve(__dirname, '..'),
    entry: './scripts/model-contours-smoke.browser.js',
    output: {path: '/tmp/webnmap-spaghetti-smoke', filename: 'probe.js', publicPath: '/'},
    resolve: {extensions: ['.js', '.ts']},
    module: {rules: [{test: /\.wasm$/, type: 'asset/resource', generator: {filename: '[name].wasm'}}]},
    performance: {hints: false},
};
