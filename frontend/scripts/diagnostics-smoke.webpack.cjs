const path=require('path');
module.exports={mode:'production',context:path.resolve(__dirname,'..'),entry:'./scripts/diagnostics-smoke.browser.js',
    output:{path:path.resolve(process.env.DIAGNOSTICS_BENCHMARK_OUTPUT || '/tmp/webnmap-diagnostics-smoke'),filename:'benchmark.js',publicPath:'/',clean:false},
    module:{rules:[{test:/\.wasm$/,type:'asset/resource'}]},performance:{hints:false}};
