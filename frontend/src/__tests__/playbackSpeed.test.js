import {expect, it} from 'vitest';
import {adjustedPlaybackDwell, speedShortcutDirection} from '../domain/playbackSpeed.js';

it('handles held plus/minus and numpad keys while clamping both ends of the speed range', () => {
    let dwell = 500;
    for (let i=0; i<80; i++) dwell = adjustedPlaybackDwell(dwell, speedShortcutDirection({key:'+', repeat:i>0}));
    expect(dwell).toBe(10);
    for (let i=0; i<80; i++) dwell = adjustedPlaybackDwell(dwell, speedShortcutDirection({key:'-', repeat:true}));
    expect(dwell).toBe(500);
    expect(speedShortcutDirection({code:'NumpadAdd'})).toBe(1);
    expect(speedShortcutDirection({code:'NumpadSubtract'})).toBe(-1);
});

it('keeps form editing, browser zoom, and unrelated shortcuts intact', () => {
    for (const tagName of ['INPUT','TEXTAREA','SELECT']) expect(speedShortcutDirection({key:'-',target:{tagName}})).toBe(0);
    expect(speedShortcutDirection({key:'+',target:{isContentEditable:true}})).toBe(0);
    expect(speedShortcutDirection({key:'+',ctrlKey:true})).toBe(0);
    expect(speedShortcutDirection({key:'-',metaKey:true})).toBe(0);
    expect(speedShortcutDirection({key:'ArrowUp'})).toBe(0);
});
