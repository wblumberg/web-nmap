const path = require('path');
module.exports = {
    mode: 'production',
    context: path.resolve(__dirname, '..'),
    entry: './scripts/benchmark-rrfs-encoding.browser.js',
    output: {path: path.resolve(process.env.RRFS_BENCHMARK_OUTPUT || '/tmp/webnmap-rrfs-encoding-700mb'),
        filename: 'benchmark.js', publicPath: '/', clean: false},
    module: {rules: [{test: /\.wasm$/, type: 'asset/resource'}]},
    performance: {hints: false},
};
