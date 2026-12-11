const path=require('path');
module.exports={mode:'production',context:path.resolve(__dirname,'..'),entry:'./scripts/packed-contours-smoke.browser.js',
 output:{path:'/tmp/webnmap-packed-contours-check',filename:'check.js',publicPath:'/'},
 resolve:{extensions:['.js','.ts']},module:{rules:[{test:/\.wasm$/,type:'asset/resource',generator:{filename:'[name].wasm'}}]},performance:{hints:false}};
