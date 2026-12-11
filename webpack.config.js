const path = require('path');

module.exports = {
    entry: './src/index.js',
    // Much faster rebuilds in dev while keeping line numbers
    devtool: 'eval-cheap-module-source-map',
    module: {
        rules: [
            {
                test: /\.[tj]s$/,
                use: {
                    loader: 'ts-loader',
                    options: {
                        // Prevents ts-loader from blocking the event loop on type-checks
                        transpileOnly: true,
                    },
                },
                exclude: /node_modules/,
            },
            // GLSL Shaders
            {
                test: /\.glsl$/,
                loader: 'webpack-glsl-loader',
                exclude: /node_modules/,
            },
            // WASM
            {
                test: /\.wasm$/,
                type: 'asset/resource',
                generator: {
                    filename: '[name].wasm',
                },
            },
        ],
    },

    resolve: {
        extensions: ['.ts', '.js'],
    },

    output: {
        path: path.resolve(__dirname, 'dist'),
        filename: 'web-nmap.js',
        clean: true,
        globalObject: 'this',
        library: {
            name: 'apgl',
            type: 'umd',
        },
    },

    watchOptions: {
        // Ignore node_modules and large data directories to prevent watcher lockups
        ignored: ['**/node_modules/**', '**/public/data/**'],
        aggregateTimeout: 300,
    },

    devServer: {
        static: {
            directory: path.join(__dirname, 'public'),
            // Set to false if edits to public/ data files shouldn't trigger full page reloads
            watch: true,
        },
        compress: true,
        port: 9000, // Note: pass --port 5173 in your CLI script if cloudflared expects 5173
        proxy: [
            {
                context: ['/api'],
                target: 'http://localhost:8000',
                changeOrigin: true,
                secure: false,
                timeout: 60000,       // 60 seconds instead of 10 minutes
                proxyTimeout: 60000,
            }
        ]
    },
};

