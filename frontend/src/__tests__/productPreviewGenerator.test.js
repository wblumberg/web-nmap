import {expect,it} from 'vitest';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {compilePreviewModule, generateProductPreviews} from '../../scripts/build-product-previews.mjs';

it('converts JavaScript module syntax and retains a TypeScript fallback', () => {
    const evaluate = (source, filename) => {
        const compiled = compilePreviewModule(source, filename);
        const initialize = vm.runInNewContext(`(function(require,module,exports){${compiled}\n})`);
        const module = {exports:{}};
        initialize(() => ({__esModule:true, default:10, named:2}), module, module.exports);
        return module.exports;
    };
    const result = evaluate(`import base, {named} from './dependency.js';
        export const sum = base + named;
        export {named as alias};
        export default ({value:3})?.value;`, 'example.js');
    expect(result.sum).toBe(12);
    expect(result.alias).toBe(2);
    expect(result.default).toBe(3);
    expect(evaluate('export const value: number = 7;', 'example.ts').value).toBe(7);
});

it('generates broad preview coverage from real product definitions without preparing weather fields', async () => {
    const directory=await mkdtemp(path.join(tmpdir(),'webnmap-previews-'));
    try {
        const output=path.join(directory,'previews.json');
        const report=generateProductPreviews({output});
        const manifest=JSON.parse(await readFile(output,'utf8'));
        expect(report.products/report.total).toBeGreaterThan(.9);
        expect(manifest.products.spc_refs_uh_4h_min_max.map(band=>manifest.palettes[band.palette].levels[0])).toEqual([-250,25]);
        expect(manifest.products.sfcoa_hrrr_06_shear.some(band=>band.kind==='symbols')).toBe(true);
        expect(report.errors.sfcoa_hrrr_850mb_temperature_advection).toContain('prepare_data');
        expect(report.dependencies.some(filename=>filename.endsWith('spcRefs.js'))).toBe(true);
        expect(report.dependencies.some(filename=>filename.endsWith('/backend/weather_definitions/cozoc.json'))).toBe(true);
        expect(report.dependencies.every(filename => report.dependencyHashes[filename]?.length === 64)).toBe(true);
        expect(report.dependencies.some(filename => filename.endsWith('/src/domain/productPreviewMetadata.js'))).toBe(true);
        expect(manifest.products.cozoc_omega_total_500mb.some(band=>band.kind==='fill')).toBe(true);
        expect(manifest.products.cozoc_omega_total_850_700mb_mean.some(band=>band.kind==='fill')).toBe(true);
    } finally {await rm(directory,{recursive:true,force:true});}
},15000);
