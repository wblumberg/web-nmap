const path = require('node:path');
const HtmlWebpackPlugin = require('html-webpack-plugin');

module.exports = {
    mode: 'development',
    context: path.resolve(__dirname, '../..'),
    entry: './prototypes/glyphs/main.js',
    devtool: 'source-map',
    output: {path: path.resolve(__dirname, '../../public/prototypes/glyphs'),
        filename: 'glyphs.[contenthash:8].js', publicPath: '/prototypes/glyphs/', clean: true},
    resolve: {extensions: ['.js', '.ts']},
    module: {rules: [{test: /\.wasm$/, type: 'asset/resource'}, {test: /\.glsl$/, use: 'webpack-glsl-loader'}]},
    plugins: [new HtmlWebpackPlugin({template: './prototypes/glyphs/index.html', scriptLoading: 'defer'})],
    performance: {hints: false},
};
