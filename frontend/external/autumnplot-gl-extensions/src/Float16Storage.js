// Native backing-store reads avoid millions of Proxy element/iterator calls.
let lookup;
export function float16Lookup() {
    if (!lookup) {
        lookup = new Float32Array(65536);
        for (let bits=0; bits<lookup.length; bits++) {
            const exponent=(bits>>10)&31, fraction=bits&1023, sign=bits&32768 ? -1 : 1;
            lookup[bits]=exponent===31 ? (fraction ? NaN : sign*Infinity)
                : sign*(exponent ? (1024+fraction)*2**(exponent-25) : fraction*2**-24);
        }
    }
    return lookup;
}
export function copyFloat32Values(data) {
    if (data?.constructor?.name !== 'Float16Array') return new Float32Array(data);
    const bits=new Uint16Array(data.buffer,data.byteOffset,data.length),table=float16Lookup();
    const values=new Float32Array(data.length);
    for(let i=0;i<values.length;i++)values[i]=table[bits[i]];
    return values;
}
