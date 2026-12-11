import {captureZarrResponse, completeZarrResponse} from '../zarrDeliveryDiagnostics.js';

const MAX_HEADER_BYTES = 1024 * 1024;
const MAX_BUNDLE_BYTES = 128 * 1024 * 1024;
const encode = value => new TextEncoder().encode(JSON.stringify(value));

export class FrameBundleUnavailable extends Error {
    constructor(status) {super(`Frame bundles unavailable (HTTP ${status})`); this.status = status;}
}

/** Versioned, bounded envelope; every chunk remains in its original encoding. */
export function parseFrameBundle(buffer, expected) {
    const invalid = message => {throw Error(`Invalid frame bundle: ${message}`);};
    if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 8 || buffer.byteLength > MAX_BUNDLE_BYTES) invalid('size');
    const bytes = new Uint8Array(buffer);
    if (String.fromCharCode(...bytes.subarray(0, 4)) !== 'WNFB') invalid('magic');
    const headerLength = new DataView(buffer).getUint32(4, true);
    if (headerLength < 1 || headerLength > MAX_HEADER_BYTES || 8 + headerLength > bytes.length) invalid('header length');
    const header = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes.subarray(8, 8 + headerLength)));
    if (header.version !== 1 || header.sourceId !== expected.sourceId || header.cycle !== expected.cycle ||
        !Number.isFinite(header.fhr) || Math.abs(header.fhr - expected.fhr) > 1e-7) invalid('version or frame identity');
    if (!Array.isArray(header.fields) || header.fields.length < 1 || header.fields.length > 16 ||
        header.fields.length !== expected.variables.length) invalid('field count');
    const payloadStart = 8 + headerLength;
    if (!Number.isSafeInteger(header.payloadBytes) || header.payloadBytes !== bytes.length - payloadStart) invalid('payload size');
    const entries = new Map([['.zgroup', encode({zarr_format: 2})], ['.zattrs', encode({})]]);
    const names = new Set();
    let nextOffset = 0;
    for (const [index, field] of header.fields.entries()) {
        if (field.name !== expected.variables[index] || names.has(field.name) ||
            !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(field.name) || field.name.includes('..')) invalid('field identity');
        names.add(field.name);
        if (!Number.isSafeInteger(field.offset) || !Number.isSafeInteger(field.length) || field.length <= 0 ||
            field.offset !== nextOffset || field.offset + field.length > header.payloadBytes) invalid('chunk ranges');
        const meta = field.metadata;
        if (field.chunkKey !== '0.0' || meta?.zarr_format !== 2 || !Array.isArray(meta.shape) || meta.shape.length !== 2 ||
            !meta.shape.every(n => Number.isSafeInteger(n) && n > 0) || !Array.isArray(meta.chunks) ||
            meta.chunks.length !== 2 || !meta.chunks.every((n, i) => n === meta.shape[i]) ||
            !field.attrs || typeof field.attrs !== 'object' || Array.isArray(field.attrs)) invalid('array metadata');
        entries.set(`${field.name}/.zarray`, encode(meta));
        entries.set(`${field.name}/.zattrs`, encode(field.attrs));
        entries.set(`${field.name}/${field.chunkKey}`, bytes.subarray(payloadStart + field.offset, payloadStart + field.offset + field.length));
        nextOffset += field.length;
    }
    if (nextOffset !== header.payloadBytes) invalid('unused payload bytes');
    return {
        // Independent byte buffers preserve FetchStore ownership/alignment,
        // including uncompressed arrays and codecs that modify their inputs.
        store: {get: async key => entries.get(String(key).replace(/^\/+/, ''))?.slice()},
        info: {version: 1, fieldCount: header.fields.length, logicalChunkCount: header.fields.length,
            payloadBytes: header.payloadBytes, envelopeBytes: payloadStart, responseBytes: bytes.length},
    };
}

export async function fetchFrameBundle(request, metrics) {
    const base = new URL(request.baseUrl);
    const match = base.pathname.match(/\/([^/]+)\/([^/]+)\/fhr\/([^/]+)$/);
    if (!match) throw Error('Bundle requests require a forecast-hour URL');
    const expected = {sourceId: decodeURIComponent(match[1]), cycle: decodeURIComponent(match[2]),
        fhr: Number(match[3]), variables: request.variables.map(variable => variable.zarrName)};
    base.pathname = base.pathname.replace(/\/fhr\/([^/]+)$/, '/frame/$1');
    base.search = new URLSearchParams({variables: expected.variables.join(',')}).toString();
    const started = performance.now();
    const metric = {path: base.pathname, origin: base.origin, isChunk: true, isBundle: true, requestKind: 'frame-bundle',
        status: null, responseBytes: 0, indexedDbHit: false};
    metrics.push(metric);
    try {
        const response = await fetch(new Request(base));
        metric.headersMs = metric.durationMs = performance.now() - started;
        metric.status = response.status;
        metric.contentEncoding = response.headers.get('content-encoding') || 'identity';
        metric.backendRequestId = response.headers.get('x-webnmap-request-id');
        captureZarrResponse(metric, response);
        const declaredLength = Number(response.headers.get('content-length'));
        if (declaredLength > MAX_BUNDLE_BYTES) throw Error('Frame bundle exceeds the size limit');
        const bodyStarted = performance.now();
        const buffer = await response.arrayBuffer();
        metric.bodyMs = performance.now() - bodyStarted;
        metric.totalMs = performance.now() - started;
        metric.bodyCompletedAtMs = performance.now();
        completeZarrResponse(metric, base.href, started);
        metric.responseBytes = buffer.byteLength;
        metric.bodyThroughputMbps = metric.bodyMs > 0 ? buffer.byteLength * 8 / (metric.bodyMs * 1000) : null;
        if ([404, 405, 501].includes(response.status)) throw new FrameBundleUnavailable(response.status);
        if (!response.ok) throw Error(`Frame bundle request failed (HTTP ${response.status})`);
        const unpackStarted = performance.now();
        const result = parseFrameBundle(buffer, expected);
        metric.chunkPayloadBytes = result.info.payloadBytes;
        return {...result, bodyCompletedAtMs: metric.bodyCompletedAtMs,
            info: {...result.info, fetchMs: metric.totalMs, headersMs: metric.headersMs,
                bodyMs: metric.bodyMs, unpackMs: performance.now() - unpackStarted, serverTiming: metric.serverTiming}};
    } catch (error) {
        metric.totalMs ??= performance.now() - started;
        metric.error = String(error.message ?? error);
        if (!(error instanceof FrameBundleUnavailable)) error.noFallback = true;
        throw error;
    }
}
