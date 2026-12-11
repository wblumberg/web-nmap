/** A small moving window of restoration work. Active uploads finish safely;
 * obsolete queued requests settle false without starting a fetch or upload.
 */
export function createFrameRestoreScheduler({restore, maxActive = 2}) {
    const jobs = new Map();
    let window = [], active = 0, disposed = false, scheduled = false;
    function pump() {
        scheduled = false;
        while (!disposed && active < maxActive) {
            const key = window.find(key => jobs.has(key) && !jobs.get(key).active);
            if (key === undefined) break;
            const job = jobs.get(key);
            job.active = true;active++;
            Promise.resolve().then(() => restore(key, () => !disposed && window.includes(key)))
                .then(job.resolve, job.reject).finally(() => {
                    jobs.delete(key);active--;schedule();
                });
        }
    }
    function schedule() {if (!scheduled) {scheduled = true;queueMicrotask(pump);}}
    return {
        setWindow(keys) {
            window = disposed ? [] : [...new Set(keys)];
            for (const [key,job] of jobs) if (!job.active && !window.includes(key)) {
                jobs.delete(key);job.resolve(false);
            }
            schedule();
        },
        request(key) {
            if (disposed || !window.includes(key)) return Promise.resolve(false);
            if (!jobs.has(key)) {
                let resolve,reject;
                const promise = new Promise((yes,no) => {resolve=yes;reject=no;});
                jobs.set(key,{promise,resolve,reject,active:false});schedule();
            }
            return jobs.get(key).promise;
        },
        snapshot: () => ({activeRestores:active, queuedRestores:[...jobs.values()].filter(job => !job.active).length}),
        dispose() {disposed = true;this.setWindow([]);},
    };
}
