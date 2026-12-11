export function adjustedPlaybackDwell(current, direction) {
    return Math.max(10, Math.min(500, current - direction * 10));
}

export function speedShortcutDirection(event) {
    const target = event.target;
    if (event.ctrlKey || event.metaKey || event.altKey || target?.isContentEditable
        || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target?.tagName)) return 0;
    if (event.key === '+' || event.key === '=' || event.code === 'NumpadAdd') return 1;
    if (event.key === '-' || event.code === 'NumpadSubtract') return -1;
    return 0;
}
