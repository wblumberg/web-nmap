/** Estimates of reachable renderer storage, without WebGL queries or readbacks.
 * Shader/driver overhead, ordinary JS objects and grid caches are not measured.
 */
const TYPE_BYTES = new Map([
    [0x1400, 1], [0x1401, 1], // BYTE, UNSIGNED_BYTE
    [0x1402, 2], [0x1403, 2], // SHORT, UNSIGNED_SHORT
    [0x1404, 4], [0x1405, 4], [0x1406, 4], // INT, UNSIGNED_INT, FLOAT
    [0x140b, 2], [0x8d61, 2], // HALF_FLOAT, HALF_FLOAT_OES
]);
const PACKED_TYPE_BYTES = new Map([
    [0x8033, 2], [0x8034, 2], [0x8363, 2], // 4444, 5551, 565
    [0x8368, 4], [0x8c3b, 4], [0x8c3e, 4], [0x84fa, 4],
]);
const FORMAT_CHANNELS = new Map([
    [0x1906, 1], [0x1909, 1], [0x190a, 2], // ALPHA, LUMINANCE, LUMINANCE_ALPHA
    [0x1902, 1], [0x1903, 1], [0x8d94, 1], // DEPTH_COMPONENT, RED, RED_INTEGER
    [0x8227, 2], [0x8228, 2], // RG, RG_INTEGER
    [0x1907, 3], [0x8d98, 3], [0x1908, 4], [0x8d99, 4], // RGB/A, RGB/A_INTEGER
]);
// Sized internal formats determine allocation size even when the upload's
// element type is wider (e.g. FLOAT data uploaded to an R16F texture).
const FORMAT_BYTES = new Map([
    [0x8229, 1], [0x8f94, 1], [0x8231, 1], [0x8232, 1], // R8
    [0x822d, 2], [0x8233, 2], [0x8234, 2], // R16
    [0x822e, 4], [0x8235, 4], [0x8236, 4], // R32
    [0x822b, 2], [0x8f95, 2], [0x8237, 2], [0x8238, 2], // RG8
    [0x822f, 4], [0x8239, 4], [0x823a, 4], // RG16
    [0x8230, 8], [0x823b, 8], [0x823c, 8], // RG32
    [0x8051, 3], [0x8f96, 3], [0x8d8f, 3], [0x8d7d, 3], [0x8c41, 3], // RGB8
    [0x881b, 6], [0x8d89, 6], [0x8d77, 6], // RGB16
    [0x8815, 12], [0x8d83, 12], [0x8d71, 12], // RGB32
    [0x8058, 4], [0x8f97, 4], [0x8d8e, 4], [0x8d7c, 4], [0x8c43, 4], // RGBA8
    [0x881a, 8], [0x8d88, 8], [0x8d76, 8], // RGBA16
    [0x8814, 16], [0x8d82, 16], [0x8d70, 16], // RGBA32
    [0x8056, 2], [0x8057, 2], [0x8d62, 2], // RGBA4, RGB5_A1, RGB565
    [0x8059, 4], [0x906f, 4], [0x8c3a, 4], [0x8c3d, 4], // packed 32-bit color
    [0x81a5, 2], [0x81a6, 3], [0x8cac, 4], [0x88f0, 4], [0x8cad, 8], // depth
]);
const SKIP = new Set(['gl', 'map', 'grid', 'promise', 'shader_manager']);
const GEOMETRY_TYPES = new Set(['Point', 'MultiPoint', 'LineString', 'MultiLineString', 'Polygon', 'MultiPolygon']);

function storageBuffer(value) {
    const isBuffer = buffer => buffer instanceof ArrayBuffer ||
        (typeof SharedArrayBuffer !== 'undefined' && buffer instanceof SharedArrayBuffer);
    if (isBuffer(value)) return value;
    // Float16 polyfills are Proxies, so ArrayBuffer.isView alone misses them.
    return typeof value.byteLength === 'number' && isBuffer(value.buffer) ? value.buffer : null;
}

function textureBytes(spec) {
    const width = spec.width ?? spec.image?.width;
    const height = spec.height ?? spec.image?.height;
    const bytesPerPixel = FORMAT_BYTES.get(spec.format) ?? PACKED_TYPE_BYTES.get(spec.type) ??
        ((FORMAT_CHANNELS.get(spec.format) ?? NaN) * (TYPE_BYTES.get(spec.type) ?? NaN));
    return width * height * bytesPerPixel;
}

/** A shared context deduplicates backing stores/GL handles across layers too.
 * Returned numbers are this call's contribution to that shared measurement.
 */
export function measureFrameMemory(fields, shared = {}) {
    shared.objects ??= new Set();
    shared.cpuBuffers ??= new Set();
    shared.gpuBuffers ??= new Set();
    shared.gpuTextures ??= new Set();
    const result = {cpuBytes: 0, gpuBytes: 0, gpuResources: 0,
        gpuBufferBytes: 0, gpuTextureBytes: 0, gpuBuffers: 0, gpuTextures: 0,
        unmeasuredGpuResources: 0};

    function countGpu(handle, seen, bytes, type) {
        if (seen.has(handle)) return;
        seen.add(handle);
        result.gpuResources++;
        result[type === 'buffer' ? 'gpuBuffers' : 'gpuTextures']++;
        if (Number.isFinite(bytes) && bytes >= 0) {
            result.gpuBytes += bytes;
            result[type === 'buffer' ? 'gpuBufferBytes' : 'gpuTextureBytes'] += bytes;
        } else {
            result.unmeasuredGpuResources++;
        }
    }

    function visit(value) {
        if (!value || typeof value !== 'object') return;
        const buffer = storageBuffer(value);
        if (buffer) {
            if (!shared.cpuBuffers.has(buffer)) {
                shared.cpuBuffers.add(buffer);
                result.cpuBytes += buffer.byteLength;
            }
            return; // Never enumerate a typed array's millions of entries.
        }
        if (shared.objects.has(value)) return;
        shared.objects.add(value);
        // autumn-wgl WGLTexture/WGLBuffer retain allocation metadata. Count
        // their handles, then inspect retained texture upload arrays separately.
        if (value.texture && value.spec) {
            countGpu(value.texture, shared.gpuTextures, textureBytes(value.spec), 'texture');
            visit(value.spec);
            return;
        }
        if (value.buffer && typeof value.n_verts === 'number' && typeof value.n_coords_per_vert === 'number') {
            countGpu(value.buffer, shared.gpuBuffers,
                value.n_verts * value.n_coords_per_vert * (TYPE_BYTES.get(value.dtype) ?? NaN), 'buffer');
            return;
        }
        if (value instanceof Map || value instanceof Set) {
            for (const child of value.values()) visit(child);
        } else if (Array.isArray(value)) {
            for (const child of value) visit(child);
        } else {
            // DOM images expose dimensions above; don't traverse DOM trees.
            if (typeof value.nodeType === 'number' || value instanceof Promise) return;
            for (const key of Object.keys(value)) {
                // Ordinary GeoJSON coordinates are JS number tuples, measured
                // separately by the geometry diagnostics. Avoid walking millions
                // of vertices here; packed typed coordinates still count below.
                if (key === 'coordinates' && GEOMETRY_TYPES.has(value.type) && Array.isArray(value[key])) continue;
                if (!SKIP.has(key)) visit(value[key]);
            }
        }
    }
    for (const field of fields) visit(field);
    return result;
}
