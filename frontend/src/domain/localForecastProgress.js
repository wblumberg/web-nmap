/** Validate progress reported by the local forecast inventory. */
export function localForecastProgress(value) {
    if (!value || !Number.isInteger(value.available) || !Number.isInteger(value.expected) ||
        value.expected <= 0 || value.available < 0 || value.available > value.expected) return null;
    return {
        available: value.available,
        expected: value.expected,
        percent: Math.round(100 * value.available / value.expected),
    };
}
