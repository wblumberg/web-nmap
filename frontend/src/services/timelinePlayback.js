/** One cancellable playback session owns its timer and pending frame request. */
export function createTimelinePlayback({getKeys,getIndex,prepare,show,dwellMs,endPauseMs,
    visible=() => true,onMode=() => {},onError=() => {}}) {
    let mode='pause',session=0,timer=null,direction=1,suspensions=0;
    const schedule=(run,delay,operation=tick) => {
        if (run!==session || mode==='pause' || suspensions) return;
        timer=setTimeout(() => {timer=null;void operation(run);},delay);
    };
    async function display(run,index,step) {
        const key=getKeys()[index];
        if (!visible() || key==null) return false;
        const ready=await prepare(index,step);
        if (run!==session || !visible() || getKeys()[index]!==key) return false;
        if (ready) show(index);
        return ready;
    }
    async function tick(run) {
        if (run!==session || mode==='pause' || suspensions) return;
        const started=performance.now();
        try {
            if (!visible()) {schedule(run,dwellMs());return;}
            const count=getKeys().length;
            if (!count) {stop();return;}
            let next=getIndex()+(mode==='loop-back' ? -1 : mode==='rock' ? direction : 1);
            if (mode==='rock') {
                if (count===1) next=0;
                else if (next>=count) {direction=-1;next=count-2;}
                else if (next<0) {direction=1;next=1;}
            } else if (next>=count || next<0) {
                const target=mode==='loop-back' ? count-1 : 0;
                const step=mode==='loop-back' ? -1 : 1;
                schedule(run,endPauseMs(),run => wrap(run,target,step));
                return;
            }
            await display(run,next,mode==='rock' ? direction : mode==='loop-back' ? -1 : 1);
        } catch (error) {if (run===session) onError(error);}
        schedule(run,Math.max(0,dwellMs()-(performance.now()-started)));
    }
    async function wrap(run,index,step) {
        if (run!==session || mode==='pause' || suspensions) return;
        index=step<0 ? getKeys().length-1 : 0;
        try {await display(run,index,step);} catch (error) {if (run===session) onError(error);}
        if (run===session && getIndex()!==index) schedule(run,dwellMs(),run => wrap(run,index,step));
        else schedule(run,dwellMs());
    }
    function stop() {
        session++;clearTimeout(timer);timer=null;mode='pause';onMode(mode);
    }
    return {
        stop,
        // A live commit may await several layer uploads/removals. Invalidate
        // pending displays and timers without changing the user's loop mode.
        suspend() {
            suspensions++;session++;clearTimeout(timer);timer=null;
            let resumed=false;
            return () => {
                if (resumed) return;
                resumed=true;suspensions--;
                if (!suspensions) schedule(session,dwellMs());
            };
        },
        toggle(next) {
            if (next==='pause' || next===mode) {stop();return;}
            if (!getKeys().length) return;
            stop();mode=next;direction=1;onMode(mode);schedule(session,dwellMs());
        },
        get mode() {return mode;},
        get active() {return mode!=='pause';},
    };
}
