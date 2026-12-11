import {expect,it} from 'vitest';
import {thinLineVertices} from '../../external/autumnplot-gl-extensions/src/ThinLineGeometry.js';
it('keeps separate paths disconnected and preserves compact and unpacked coordinates',() => {
    const paths=[{vertices:[[-100,35],[-99,36],[-98,37]]},{vertices:[[-95,40],[-94,41]]}];
    const actual=thinLineVertices(paths);
    expect(actual).toHaveLength(12);
    const packed=paths.map(line => ({vertices:new Float64Array(line.vertices.flat())}));
    expect(thinLineVertices(packed)).toEqual(actual);
    expect(actual[4]).toBe(actual[2]);expect(actual[5]).toBe(actual[3]);
    expect(actual[8]).toBeCloseTo((-95+180)/360,7);
    expect(thinLineVertices([])).toHaveLength(0);
});
