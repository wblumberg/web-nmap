let clockSample = null;

// Use the API clock and monotonic elapsed time when a Date header is available.
// This avoids depending on the workstation clock for the deadline countdown.
export function forecastNow() {
    return clockSample ? clockSample.serverTime + performance.now() - clockSample.elapsed : Date.now();
}

export async function forecastRequest(path, {method='GET', body, download=false} = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    const started = performance.now();
    try {
        const response = await fetch(`/api/v1/forecasts${path}`, {
            method, credentials:'same-origin', cache:'no-store', signal:controller.signal,
            headers:body === undefined ? {} : {'Content-Type':'application/json'},
            body:body === undefined ? undefined : JSON.stringify(body),
        });
        if (response.status === 401 || response.redirected) throw new Error('Reload WebNMAP to sign in again.');
        const serverDate = Date.parse(response.headers?.get('Date') || '');
        if (Number.isFinite(serverDate)) {
            const elapsed = performance.now();
            clockSample = {serverTime:serverDate+(elapsed-started)/2,elapsed};
        }
        if (!response.ok) {
            const value = await response.json().catch(() => ({}));
            const detail = value.detail;
            const error = new Error(typeof detail === 'string' ? detail : detail?.message || 'Forecast request failed.');
            error.status = response.status;
            error.validation = detail?.validation;
            throw error;
        }
        return download ? await response.blob() : await response.json();
    } catch (error) {
        if (controller.signal.aborted) throw new Error('The forecast request timed out. Your work remains in this tab.');
        throw error;
    } finally {
        clearTimeout(timer);
    }
}

export function saveDownload(blob, name) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url; link.download = name; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
}
