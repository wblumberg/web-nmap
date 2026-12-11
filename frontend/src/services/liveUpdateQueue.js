/** Keep only a loop's worth of live events, and defer decoding in hidden tabs.
 * Mutations still run on the controller's shared source-configuration queue.
 */
export function createLiveUpdateQueue({isVisible, isEnabled, limit, enqueue, apply, onError}) {
    const pending = new Map();
    let scheduled = false;
    function flush() {
        if (scheduled || !isVisible() || !isEnabled() || !pending.size) return;
        scheduled = true;
        enqueue(async () => {
            try {
                while (isVisible() && isEnabled() && pending.size) {
                    const [key, payload] = pending.entries().next().value;
                    pending.delete(key);
                    try {await apply(payload);} catch (error) {onError(error, payload);}
                }
            } finally {scheduled = false; flush();}
        });
    }
    return {
        push(payload) {
            if (!isEnabled()) return;
            pending.set(`${payload.source_id}|${payload.key}`, payload);
            const ordered = [...pending.entries()].sort((a, b) =>
                Date.parse(a[1].valid_time) - Date.parse(b[1].valid_time));
            pending.clear();
            for (const [key, value] of ordered.slice(-Math.max(1, limit()))) pending.set(key, value);
            flush();
        },
        flush,
        clear() {pending.clear();},
        get size() {return pending.size;},
    };
}
