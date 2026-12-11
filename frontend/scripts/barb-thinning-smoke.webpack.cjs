const path = require('path');
module.exports = {
    mode: 'development', context: path.resolve(__dirname, '..'),
    entry: './scripts/barb-thinning-smoke.browser.js',
    output: {path: '/tmp/webnmap-barb-thinning', filename: 'smoke.js', publicPath: '/'},
    resolve: {extensions: ['.js', '.ts']},
    module: {rules: [{test: /\.wasm$/, type: 'asset/resource', generator: {filename: '[name].wasm'}}]},
    performance: {hints: false},
};
