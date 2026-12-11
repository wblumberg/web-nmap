/** Workspace snapshots are expensive; editor revisions make unchanged reads free.
 * An editor without revision support retains the conservative polling fallback.
 */
export function createWorkspaceCapture(editor) {
    let lastRevision = null;
    return {
        reset() {lastRevision = editor.getWorkspaceRevision?.() ?? null;},
        read(force = false) {
            const revision = editor.getWorkspaceRevision?.() ?? null;
            if (!force && revision !== null && revision === lastRevision) return null;
            const started = performance.now();
            const workspace = editor.getWorkspace();
            const serialized = JSON.stringify(workspace);
            return {workspace, serialized, revision, durationMs: performance.now() - started};
        },
        // Collection generation may fail after read; keep that edit dirty until
        // the caller has safely stored both workspace and collection.
        commit(snapshot) {lastRevision = snapshot.revision;},
    };
}

/** In-place response changes call invalidate; server loads change object identity. */
export function createResponseFingerprint() {
    let revision = 0, cachedRevision = -1, cachedObject, cached;
    return {
        invalidate() {revision++;},
        read(responses) {
            if (responses !== cachedObject || revision !== cachedRevision) {
                cached = JSON.stringify(responses);
                cachedObject = responses;
                cachedRevision = revision;
            }
            return cached;
        },
    };
}
