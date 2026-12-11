import {readFile} from 'node:fs/promises';
import {Float16Array} from '../src/services/decoding/float16.js';
import {smooth2D} from '../src/domain/dataProducts/utils.js';
import {initializeSmoothing} from '../src/services/smoothingWasm.js';
import {resolveSmoothingOptions} from '../src/domain/smoothingOptions.js';

const [nx=1799,ny=1059,fwhmKm=40,gridSpacingKm=3,runs=5]=process.argv.slice(2).map(Number);
const input=new Float16Array(nx*ny);
for(let i=0;i<input.length;i++)input[i]=i%97===0?NaN:2000+1800*Math.sin(i/200);
if(!await initializeSmoothing(await readFile(new URL('../src/wasm/smooth2d.wasm',import.meta.url))))throw new Error('WASM initialization failed');
console.log(`${nx}x${ny}, target ${fwhmKm} km FWHM, ${gridSpacingKm} km spacing`);
for(const method of ['binomial','gaussian']){
    const options={method,fwhmKm,gridSpacingKm};
    smooth2D(input,nx,ny,options);
    const times=[];
    for(let i=0;i<runs;i++){
        const start=performance.now();
        smooth2D(input,nx,ny,options);
        times.push(performance.now()-start);
    }
    times.sort((a,b)=>a-b);
    console.log(method,`${times[Math.floor(times.length/2)].toFixed(1)} ms median`,resolveSmoothingOptions(options));
}
