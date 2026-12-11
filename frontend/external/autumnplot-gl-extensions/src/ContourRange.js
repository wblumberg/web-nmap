function halfValue(bits) {
    const sign = bits & 0x8000 ? -1 : 1, exponent = (bits >>> 10) & 31, mantissa = bits & 1023;
    return exponent ? sign * (1024 + mantissa) * 2 ** (exponent - 25) : sign * mantissa * 2 ** -24;
}

/** Float16 transport uses Uint16 bits. Compare their ordered integer keys so
 * scanning a large grid needs no per-cell conversion or Float32 staging copy.
 */
export function contourRange(data) {
    if (data instanceof Uint16Array) {
        let low = Infinity, high = -Infinity, lowBits = 0, highBits = 0;
        for (const bits of data) {
            if ((bits & 0x7c00) === 0x7c00) continue;
            const key = bits & 0x8000 ? (~bits & 0xffff) : bits | 0x8000;
            if (key < low) {low = key; lowBits = bits;}
            if (key > high) {high = key; highBits = bits;}
        }
        return low === Infinity ? null : {minimum: halfValue(lowBits), maximum: halfValue(highBits)};
    }
    let minimum = Infinity, maximum = -Infinity;
    for (const value of data) {
        if (!Number.isFinite(value)) continue;
        minimum = Math.min(minimum, value); maximum = Math.max(maximum, value);
    }
    return minimum === Infinity ? null : {minimum, maximum};
}

export function filterContourLevels(levels, range) {
    return range ? Array.from(levels).filter(level => Number.isFinite(level) &&
        level >= range.minimum && level <= range.maximum) : [];
}

export const emptyPackedContours = () => ({values: new Float32Array(0), offsets: new Uint32Array([0]), coordinates: new Float32Array(0)});
