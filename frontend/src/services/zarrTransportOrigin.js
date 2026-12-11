/** Optional browser-side API origin; never a server-local filesystem address. */
export function normalizeZarrTransportOrigin(value, frontendOrigin) {
    if (value == null || value.trim() === '' || value.trim() === 'off') return null;
    const invalid = () => {throw new Error('webnmap.zarrDirectOrigin must be an HTTP(S) origin, such as http://localhost:8000');};
    let url;
    try {url = new URL(value.trim());} catch {invalid();}
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
        url.pathname !== '/' || url.search || url.hash) invalid();
    if (frontendOrigin && new URL(frontendOrigin).protocol === 'https:' && url.protocol !== 'https:') {
        throw new Error('An HTTPS frontend requires an HTTPS direct Zarr origin');
    }
    return url.origin;
}
