module.exports={...require('./model-contours-smoke.webpack.cjs'),
    entry:'./scripts/mrms-cache-smoke.browser.js',
    output:{path:'/tmp/webnmap-mrms-cache',filename:'probe.js',publicPath:'/'}};
