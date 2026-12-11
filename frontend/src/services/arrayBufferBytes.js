/** Return storage shared by native typed arrays and Proxy-based Float16 views. */
export function backingBuffer(value) {
    if (value instanceof ArrayBuffer ||
        (typeof SharedArrayBuffer !== 'undefined' && value instanceof SharedArrayBuffer)) return value;
    const buffer = value?.buffer;
    if (typeof value?.byteLength === 'number' &&
        (buffer instanceof ArrayBuffer ||
         (typeof SharedArrayBuffer !== 'undefined' && buffer instanceof SharedArrayBuffer))) return buffer;
    return null;
}
