// Access performs login. Only the API's verified identity is used for attribution.
let state = {status: 'loading', enabled: null, user: null};
let pending = null;
const listeners = new Set();

function publish(next) {
    state = next;
    listeners.forEach(listener => listener({...state}));
}

export function subscribeAccount(listener) {
    listeners.add(listener);
    listener({...state});
    return () => listeners.delete(listener);
}

async function request(url, options, timeoutMs, consume) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetch(url, {...options, credentials: 'same-origin', cache: 'no-store', signal: controller.signal});
        return await consume(response);
    } catch (error) {
        if (controller.signal.aborted) throw new Error('The account request timed out. Try again.');
        throw error;
    } finally {
        clearTimeout(timer);
    }
}

function signInError() {
    return new Error('Reload WebNMAP to sign in again.');
}

export function loadAccount({refresh = false} = {}) {
    if (pending) return pending;
    if (!refresh && state.status === 'ready') return Promise.resolve({...state});
    pending = (async () => {
        try {
            return await request('/api/v1/account/me', {}, 10000, async response => {
                if (response.status === 401 || response.redirected) {
                    publish({status: 'signin-required', enabled: true, user: null});
                    throw signInError();
                }
                if (!response.ok) throw new Error('User accounts are temporarily unavailable.');
                if (!response.headers.get('Content-Type')?.includes('application/json')) throw signInError();
                const value = await response.json();
                if (typeof value.enabled !== 'boolean' || (value.enabled && (!value.user?.id || !value.user?.email))) {
                    throw new Error('Unable to verify the signed-in account.');
                }
                publish({status: 'ready', enabled: value.enabled, user: value.enabled ? value.user : null});
                return {...state};
            });
        } catch (error) {
            if (state.status !== 'signin-required') publish({status: 'unavailable', enabled: null, user: null});
            throw error;
        } finally {
            pending = null;
        }
    })();
    return pending;
}

export async function productExportBlob(collection) {
    // Refresh at export time so an expired session never becomes an unsigned export.
    const account = await loadAccount({refresh: true});
    if (!account.enabled) {
        // Local development is explicitly reported by the API; outages never select this path.
        const local = JSON.parse(JSON.stringify(collection));
        delete local.webnmap;
        local.features.forEach(feature => { if (feature.properties) delete feature.properties.webnmap; });
        return {blob: new Blob([JSON.stringify(local, null, 2)], {type: 'application/geo+json'}), attributed: false};
    }
    return await request('/api/v1/product-exports', {
        method: 'POST', headers: {'Content-Type': 'application/json', Accept: 'application/geo+json'},
        body: JSON.stringify(collection),
    }, 30000, async response => {
        if (response.status === 401 || response.redirected) {
            publish({status: 'signin-required', enabled: true, user: null});
            throw signInError();
        }
        if (!response.ok) {
            const error = await response.json().catch(() => ({}));
            throw new Error(typeof error.detail === 'string' ? error.detail : 'The attributed export could not be saved.');
        }
        if (!response.headers.get('Content-Type')?.includes('application/geo+json')) throw signInError();
        return {blob: await response.blob(), attributed: true, exportId: response.headers.get('X-WebNMAP-Export-ID')};
    });
}
