import {Float16Array as Float16ArrayPolyfill} from '@petamoriken/float16';

// Zarrita resolves float16 through the global constructor. Workers do not
// inherit a window shim, and older browsers do not provide a native one.
export const Float16Array = globalThis.Float16Array ?? Float16ArrayPolyfill;
globalThis.Float16Array ??= Float16Array;
