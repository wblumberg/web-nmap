import {createTimelinePlayback} from '../src/services/timelinePlayback.js';
const report=window.modelContoursReport={done:false,errors:[],frames:117,forwardWraps:0,reverseWraps:0};
const sleep=ms => new Promise(resolve => setTimeout(resolve,ms));
async function until(test) {const deadline=performance.now()+15000;while (!test()) {
    if (performance.now()>deadline) throw Error('Playback check timed out');await sleep(5);
}}
(async () => {
    const keys=Array.from({length:117},(_,i) => String(i));let index=0,phase='forward',block=false,release;
    const shown=[];
    const player=createTimelinePlayback({getKeys:() => keys,getIndex:() => index,
        dwellMs:() => 1,endPauseMs:() => 5,
        async prepare(i) {
            if (block && i===0) {block=false;report.wrapPending=true;await new Promise(resolve => {release=resolve;});}
            // A cold texture is slower to restore, especially when wrapping.
            await sleep(i===0 || i===116 ? 12 : 0);return true;
        },
        show(i) {index=i;shown.push({phase,index});
            if(phase==='forward' && i===0) report.forwardWraps++;
            if(phase==='reverse' && i===116) report.reverseWraps++;
        },onError:error => report.errors.push(String(error)),
    });
    for(const [name,mode] of [['Forward','loop-fwd'],['Backward','loop-back'],['Pause','pause']]) {
        const button=document.body.appendChild(document.createElement('button'));button.textContent=name;
        button.onclick=() => player.toggle(mode);button.id=name;
    }
    document.getElementById('Forward').click();await until(() => report.forwardWraps>=2);
    player.stop();phase='reverse';index=0;
    document.getElementById('Backward').click();await until(() => report.reverseWraps>=2);
    player.stop();phase='restart';index=116;block=true;
    document.getElementById('Forward').click();await until(() => report.wrapPending);
    document.getElementById('Forward').click();
    if(player.active) throw Error('Forward did not toggle off while waiting for frame 1');
    document.getElementById('Forward').click();await until(() => index>=3 && index<116);
    const before=index;release();await sleep(20);
    if(index<before) throw Error('Old playback session rewound the restarted loop');
    player.stop();const final=shown.length;await sleep(20);
    if(shown.length!==final) throw Error('Stopped playback continued displaying frames');
    report.buttonRestartPassed=true;report.displayedFrames=shown.length;
})().catch(error => report.errors.push(`${error}\n${error.stack}`)).finally(() => {report.done=true;});
