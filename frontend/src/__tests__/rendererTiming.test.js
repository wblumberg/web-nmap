import {describe,it,expect,vi} from 'vitest';
import {installRendererTiming} from '../../external/autumnplot-gl-extensions/src/RendererTiming.js';
import {recordDiagnostic,getDiagnosticEvents,clearDiagnosticEvents,buildDiagnosticExport} from '../services/mapDiagnostics.js';
describe('final renderer readiness telemetry',()=>{
    it('records collection completion only after the underlying work resolves and preserves results',async()=>{
        let finish;
        class Lines {static make(){return new Promise(resolve=>finish=resolve);}}
        class Text {static async make(){throw Error('glyph failure');}}
        const original=Lines.make,record=vi.fn(),restore=installRendererTiming({PolylineCollection:Lines,TextCollection:Text},record);
        const pending=Lines.make(null,[1,2]);
        expect(record).not.toHaveBeenCalled();finish('geometry');
        expect(await pending).toBe('geometry');
        expect(record.mock.calls[0]).toEqual(['renderer-collection-ready',expect.objectContaining({kind:'line',items:2})]);
        await expect(Text.make(null,[])).rejects.toThrow('glyph failure');
        expect(record.mock.calls[1][0]).toBe('renderer-collection-error');
        restore();expect(Lines.make).toBe(original);
    });
    it('retains a complete 85-frame timeline including the initial load marker',()=>{
        clearDiagnosticEvents();recordDiagnostic('map-load-start');
        for(let i=0;i<85;i++)for(const type of ['zarr-frame-ready','contour-prepared','contour-prepared','renderer-collection-ready','renderer-collection-ready','renderer-collection-ready','renderer-collection-ready','frame-added'])recordDiagnostic(type);
        recordDiagnostic('map-load-complete');
        expect(getDiagnosticEvents()[0].type).toBe('map-load-start');
        expect(buildDiagnosticExport().summary.eventTypeCounts['renderer-collection-ready']).toBe(340);
        clearDiagnosticEvents();
    });
});
