module.exports={...require('./model-contours-smoke.webpack.cjs'),
    entry:'./scripts/rrfs-incremental-playback.browser.js',
    output:{path:'/tmp/webnmap-rrfs-incremental-playback',filename:'probe.js',publicPath:'/'}};
