/** Keep one catalog request in flight and recover transient startup failures. */
export function createSourceCatalogRecovery({load, loading, ready, failed,
    retryDelays = [2000, 6000], schedule = setTimeout, cancel = clearTimeout}) {
    let pending = null, timer = null, failures = 0;
    function refresh({manual = false} = {}) {
        if (pending) return pending;
        if (timer !== null) {cancel(timer); timer = null;}
        if (manual) failures = 0;
        loading();
        pending = Promise.resolve().then(load).then(sources => {
            failures = 0;
            ready(sources);
            return sources;
        }).catch(error => {
            failed(error);
            const delay = retryDelays[failures++];
            if (delay !== undefined) timer = schedule(() => {timer = null; refresh();}, delay);
            return null;
        }).finally(() => {pending = null;});
        return pending;
    }
    return {refresh, dispose() {if (timer !== null) cancel(timer); timer = null;}};
}
