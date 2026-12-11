module.exports={...require('./model-contours-smoke.webpack.cjs'),
    entry:'./scripts/timeline-playback-smoke.browser.js',
    output:{path:'/tmp/webnmap-playback-smoke',filename:'probe.js',publicPath:'/'}};
