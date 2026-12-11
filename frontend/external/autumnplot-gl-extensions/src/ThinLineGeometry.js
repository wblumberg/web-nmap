import {isPackedLine} from './PackedLines.js';

/** Two projected endpoints per segment; no expanded wide-line join buffers. */
export function thinLineVertices(lines) {
    const count = line => isPackedLine(line.vertices) ? line.vertices.length/2 : line.vertices.length;
    const output = new Float32Array(lines.reduce((n,line) => n+Math.max(0,count(line)-1)*4,0));
    let offset=0;
    for (const line of lines) {
        const packed=isPackedLine(line.vertices), vertices=line.vertices;
        let previousX,previousY;
        for (let i=0;i<count(line);i++) {
            const lon=packed ? vertices[2*i] : vertices[i][0], lat=packed ? vertices[2*i+1] : vertices[i][1];
            const x=(lon+180)/360, y=(1-Math.log(Math.tan(Math.PI/4+lat*Math.PI/360))/Math.PI)/2;
            if (i) {
                output[offset++]=previousX;output[offset++]=previousY;
                output[offset++]=x;output[offset++]=y;
            }
            previousX=x;previousY=y;
        }
    }
    return output;
}
