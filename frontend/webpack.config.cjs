const path = require('path');
const fs = require('fs');
const compression = require('compression');
const HtmlWebpackPlugin = require('html-webpack-plugin');
const {ProductPreviewPlugin, ignoredPreviewWatchPaths} = require('./scripts/product-preview-plugin.cjs');

// Font PBFs are small and latency-sensitive. Serve them directly; running
// them through compression delayed concurrent glyph requests in development.
const COMPRESSIBLE_BASEMAP_ASSET = /^(?:\/static\/tiles\/|\/assets\/counties_select\.geojson$)/;

// This reference is generated from the backend shapefile, then copied into
// the deployable build at the exact URL used by Product Generation.
class CountyReferenceAssetPlugin {
  apply(compiler) {
    const source = path.join(__dirname, 'public/assets/counties_select.geojson');
    compiler.hooks.thisCompilation.tap('CountyReferenceAsset', compilation => {
      compilation.fileDependencies.add(source);
      compilation.hooks.processAssets.tap({
        name: 'CountyReferenceAsset',
        stage: compiler.webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL,
      }, () => {
        if (!fs.existsSync(source)) {
          compilation.errors.push(new Error('Missing county reference. From the repository root, run the backend Python with: -m tools.assets.build_county_reference'));
          return;
        }
        compilation.emitAsset('assets/counties_select.geojson', new compiler.webpack.sources.RawSource(fs.readFileSync(source)));
      });
    });
  }
}

module.exports = (env, argv) => {
  const isProd = argv.mode === 'production';

  return {
    entry: './src/main.js',

    watchOptions: {ignored: ignoredPreviewWatchPaths},

    devtool: isProd ? 'source-map' : 'eval-source-map',

    module: {
      rules: [
        // Forecast window styles travel with the bundle instead of relying on
        // a cached public stylesheet. A style change produces a new URL.
        {
          test: /forecastRequests\.css$/,
          type: 'asset/resource',
          generator: { filename: 'styles/[name].[contenthash:8][ext]' },
        },
        // Local autumnplot-gl development builds retain shader imports instead
        // of inlining them into lib/*.js.
        {
          test: /\.glsl$/,
          use: 'webpack-glsl-loader',
        },
        // Keep the smoothing kernel content-addressed across frontend releases.
        {
          test: /(?:smooth2d|diagnostics2d|packed-contours)\.wasm$/,
          type: 'asset/resource',
          generator: { filename: '[name].[contenthash:8].wasm' },
        },
        // WASM — emit as asset so autumnplot-gl can load it at runtime
        {
          test: /\.wasm$/,
          exclude: /(?:smooth2d|diagnostics2d|packed-contours)\.wasm$/,
          type: 'asset/resource',
          generator: {
            filename: '[name].wasm',
          },
        },
      ],
    },

    resolve: {
      extensions: ['.js', '.ts'],
      // Node.js polyfills are not needed; suppress webpack 5 warnings
      fallback: {},
    },

    output: {
      path: path.resolve(__dirname, 'dist'),
      filename: 'bundle.[contenthash].js',
      clean: true,
      publicPath: '/',
    },

    plugins: [
      new ProductPreviewPlugin(),
      new CountyReferenceAssetPlugin(),
      new HtmlWebpackPlugin({
        template: './index.html',
        // index.html already has the maplibre/pako/float16 CDN scripts and
        // the manual <script type="module" src="/src/main.js">.
        // HtmlWebpackPlugin will inject the webpack bundle and we remove
        // the manual module script via templateParameters.
        inject: 'body',
        scriptLoading: 'module',
      }),
    ],

    devServer: {
      host: '127.0.0.1',
      port: 5173,
      allowedHosts: [
          'caelumforge.org',
          '.caelumforge.org'
      ],
      client: {
          webSocketURL: 'auto://0.0.0.0:0/ws'
      },
      static: [
        // Serve /public as the webroot (CSS, WASM, tiles, fonts, etc.)
        {
          directory: path.join(__dirname, 'public'),
          publicPath: '/',
          // Large static trees must not create a second dev-server watcher.
          watch: false,
          staticOptions: {
            setHeaders(res, assetPath) {
              const relativePath = path.relative(path.join(__dirname, 'public'), assetPath);
              if (/^static[\\/](?:tiles|font)[\\/]/.test(relativePath)) {
                res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
              }
            },
          },
        },
      ],
      // Disable gzip compression in dev — it buffers SSE streams and prevents
      // the EventSource from receiving events in real time.
      compress: false,
      setupMiddlewares(middlewares) {
        // Compress map geometry assets without touching the long-lived
        // EventSource response. PBF files are application/octet-stream on some
        // systems, so opt them in by URL instead of relying on MIME detection.
        middlewares.unshift({
          name: 'basemap-static-compression',
          middleware: compression({
            threshold: 1024,
            filter: req => COMPRESSIBLE_BASEMAP_ASSET.test(req.url.split('?')[0]),
          }),
        });
        return middlewares;
      },
      hot: true,
      proxy: [
        // SSE endpoint — must be listed before the general /api rule.
        // http-proxy-middleware v2 uses `on: { proxyReq, proxyRes }` (not top-level
        // onProxyReq/onProxyRes which were v1-only and are silently ignored in v2).
        // proxyTimeout: 0 disables the idle-disconnect that kills long-lived connections.
        {
          context: ['/api/v1/events'],
          target: process.env.WEBNMAP_API_TARGET || 'http://127.0.0.1:8000',
          changeOrigin: true,
          proxyTimeout: 0,
          timeout: 0,
          on: {
            proxyReq(proxyReq) {
              // Tell FastAPI not to bother compressing — plain text is fine for SSE.
              proxyReq.setHeader('Accept-Encoding', 'identity');
            },
          },
        },
        {
          context: ['/api'],
          target: process.env.WEBNMAP_API_TARGET || 'http://127.0.0.1:8000',
          changeOrigin: true,
        },
      ],
    },
  };
};
