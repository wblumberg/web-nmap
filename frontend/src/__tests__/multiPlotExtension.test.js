import { describe, expect, it, vi } from 'vitest';
import { MultiPlotLayer } from '../../external/autumnplot-gl-extensions/src/MultiPlotLayer.js';

describe('extension frame lifecycle', () => {
    it('shares prepared fields and releases them only after the last display time is removed', async () => {
        const layer = new MultiPlotLayer('shared');
        const gl = {};
        layer.onAdd({triggerRepaint() {}}, gl);
        const component = {onAdd: vi.fn(async () => {}), render: vi.fn(), dispose: vi.fn()};
        await layer.addField(component, 'analysis');
        await layer.addAlias('scan-a', 'analysis');
        await layer.addAlias('scan-b', 'scan-a');
        expect(component.onAdd).toHaveBeenCalledTimes(1);
        expect(layer.fields.get('scan-b')).toBe(layer.fields.get('analysis'));
        await layer.removeField('analysis');
        await layer.removeField('scan-a');
        expect(component.dispose).not.toHaveBeenCalled();
        layer.setActiveKey('scan-b');
        layer.render(gl, []);
        expect(component.render).toHaveBeenCalledTimes(1);
        await layer.removeField('scan-b');
        expect(component.dispose).toHaveBeenCalledTimes(1);
    });

    it('disposes shared fields once on unmount and keeps aliases independent when replaced', async () => {
        const layer = new MultiPlotLayer('shared');
        layer.onAdd({triggerRepaint() {}}, {});
        const old = {onAdd: vi.fn(async () => {}), dispose: vi.fn()};
        const next = {onAdd: vi.fn(async () => {}), dispose: vi.fn()};
        await layer.addField(old, 'a');
        await layer.addAlias('b', 'a');
        await layer.addAlias('c', 'a');
        await layer.addField(next, 'a');
        expect(old.dispose).not.toHaveBeenCalled();
        expect(layer.fields.get('b').field).toBe(old);
        layer.onRemove();
        expect(old.dispose).toHaveBeenCalledTimes(1);
        expect(next.dispose).toHaveBeenCalledTimes(1);
    });

    it('cancels an alias waiting for a removed source frame', async () => {
        const layer = new MultiPlotLayer('shared');
        layer.onAdd({triggerRepaint() {}}, {});
        let finish;
        const component = {onAdd: () => new Promise(resolve => {finish = resolve;}), dispose: vi.fn()};
        const adding = layer.addField(component, 'a');
        const alias = expect(layer.addAlias('b', 'a')).rejects.toThrow('cancelled');
        layer.onRemove();
        finish();
        await adding;
        await alias;
        expect(component.dispose).toHaveBeenCalledTimes(1);
        expect(layer.getKeys()).toEqual([]);
    });
    it('prepares hidden resources and publishes only explicitly committed frames', async () => {
        const layer = new MultiPlotLayer('test'), gl = {}, map = {triggerRepaint: vi.fn()};
        layer.onAdd(map, gl);
        const component = {onAdd: vi.fn(async()=>{}),render:vi.fn(),dispose:vi.fn()};
        const entry = await layer.stageField(component);
        expect(layer.getKeys()).toEqual([]);
        layer.render(gl,[]);expect(component.render).not.toHaveBeenCalled();
        await layer.commitStaged('a',entry);
        expect(component.onAdd).toHaveBeenCalledTimes(1);
        layer.render(gl,[]);expect(component.render).toHaveBeenCalledTimes(1);
        await layer.removeField('a');expect(component.dispose).toHaveBeenCalledTimes(1);
    });
    it('cancels and disposes ready and in-flight staged frames when removed', async () => {
        const layer = new MultiPlotLayer('test');layer.onAdd({triggerRepaint:vi.fn()},{});
        const ready = {onAdd:async()=>{},dispose:vi.fn()};
        const entry = await layer.stageField(ready);
        let finish;const pending={onAdd:()=>new Promise(resolve=>{finish=resolve;}),dispose:vi.fn()};
        const staged=layer.stageField(pending);const rejected=expect(staged).rejects.toThrow('cancelled');
        layer.onRemove();finish();await rejected;
        expect(ready.dispose).toHaveBeenCalledTimes(1);expect(pending.dispose).toHaveBeenCalledTimes(1);
        await expect(layer.commitStaged('a',entry)).rejects.toThrow('cancelled');
        expect(ready.dispose).toHaveBeenCalledTimes(1);expect(layer.staged.size).toBe(0);
    });
    it('waits for preparation, switches frames, and disposes removed frames', async () => {
        const layer = new MultiPlotLayer('test');
        const map = { triggerRepaint: vi.fn() };
        const gl = {};
        const component = { onAdd: vi.fn(async () => {}), render: vi.fn(), dispose: vi.fn() };
        await layer.addField(component, 'a');
        layer.onAdd(map, gl);
        await layer.whenReady('a');
        layer.render(gl, []);
        expect(component.render).toHaveBeenCalledOnce();
        await layer.removeField('a');
        expect(component.dispose).toHaveBeenCalledWith(gl);
        expect(layer.getKeys()).toEqual([]);
    });

    it('disposes an in-flight frame after removal', async () => {
        const layer = new MultiPlotLayer('test');
        let finish;
        const component = { onAdd: () => new Promise(resolve => { finish = resolve; }), dispose: vi.fn() };
        const gl = {};
        layer.onAdd({ triggerRepaint: vi.fn() }, gl);
        const adding = layer.addField(component, 'a');
        const removing = layer.removeField('a');
        finish();
        await Promise.all([adding, removing]);
        expect(component.dispose).toHaveBeenCalledTimes(1);
        expect(component.dispose).toHaveBeenCalledWith(gl);
    });
});
