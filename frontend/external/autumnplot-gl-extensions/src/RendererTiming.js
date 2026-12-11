/** Collection promises finish after upstream Contour/ContourLabels.onAdd can
 * return. Measure that actual completion without changing renderer readiness.
 */
export function installRendererTiming({PolylineCollection, TextCollection}, record) {
    const restores=[];
    for (const [kind, Class] of [['line',PolylineCollection], ['text',TextCollection]]) {
        const original=Class.make;
        async function make(...args) {
            const started=performance.now(), startedAt=new Date().toISOString();
            try {
                const value=await original.apply(this,args);
                record('renderer-collection-ready',{kind,startedAt,durationMs:performance.now()-started,items:args[1]?.length ?? 0});
                return value;
            } catch (error) {
                record('renderer-collection-error',{kind,startedAt,durationMs:performance.now()-started,message:String(error)});
                throw error;
            }
        }
        Class.make=make;
        restores.push(()=>{if(Class.make===make)Class.make=original;});
    }
    return ()=>restores.forEach(restore=>restore());
}
