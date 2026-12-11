const path=require('path'),fs=require('fs');
module.exports={mode:'production',context:path.resolve(__dirname,'..'),entry:'./scripts/rrfs-full-loop.browser.js',
 output:{path:'/tmp/webnmap-full-loop',filename:'benchmark.js',publicPath:'/'},resolve:{extensions:['.js','.ts']},
 module:{rules:[{test:/\.wasm$/,type:'asset/resource',generator:{filename:'[name].wasm'}}]},performance:{hints:false},
 devServer:{host:'127.0.0.1',port:8933,hot:false,liveReload:false,static:{directory:'/tmp/webnmap-full-loop'},
 proxy:[{context:['/api'],target:'http://127.0.0.1:8000'},{context:['/static'],target:'http://127.0.0.1:5173'}],
 setupMiddlewares(middlewares,server){server.app.post(['/results','/error'],require('express').text({limit:'30mb',type:()=>true}),(req,res)=>{const d=JSON.parse(req.body);fs.writeFileSync(`/tmp/webnmap-full-loop/${d.mode}-${req.path.slice(1)}.json`,JSON.stringify(d));console.log(`Saved ${d.mode} ${req.path}`);res.end('ok');});return middlewares;}}};
