/** Compact, lossless lon/lat storage between fetch and GPU preparation. */
export const isPackedLine = line => ArrayBuffer.isView(line) && !(line instanceof DataView);

export function packLine(line) {
    if (isPackedLine(line)) return line;
    const packed = new Float64Array(line.length * 2);
    for (let i = 0; i < line.length; i++) {
        packed[2*i] = line[i][0]; packed[2*i+1] = line[i][1];
    }
    return packed;
}

export function unpackLine(line) {
    if (!isPackedLine(line)) return line;
    if (line.length % 2) throw Error('Packed lines require lon/lat pairs');
    return Array.from({length:line.length/2}, (_,i) => [line[2*i],line[2*i+1]]);
}
