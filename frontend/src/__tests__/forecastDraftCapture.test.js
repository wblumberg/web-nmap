import {expect,it,vi} from 'vitest';
import {createWorkspaceCapture,createResponseFingerprint} from '../services/forecastDraftCapture.js';
it('skips unchanged ticks, captures revisions, and forces recovery snapshots',()=>{
 let revision=1;const editor={getWorkspaceRevision:()=>revision,getWorkspace:vi.fn(()=>({products:[]}))};
 const capture=createWorkspaceCapture(editor);capture.reset();
 for(let tick=0;tick<120;tick++)expect(capture.read()).toBeNull();
 expect(editor.getWorkspace).not.toHaveBeenCalled();revision++;
 const snapshot=capture.read();capture.commit(snapshot);expect(capture.read()).toBeNull();
 expect(capture.read(true)).toBeTruthy();expect(editor.getWorkspace).toHaveBeenCalledTimes(2);
});
it('does not clear dirty state on failed cloning or uncommitted collection generation',()=>{
 let revision=1;const editor={getWorkspaceRevision:()=>revision,getWorkspace:vi.fn().mockImplementationOnce(()=>{throw Error('clone failed');}).mockReturnValue({products:[]})};
 const capture=createWorkspaceCapture(editor);expect(()=>capture.read()).toThrow('clone failed');
 const first=capture.read();expect(capture.read()).toBeTruthy();revision++;capture.commit(first);expect(capture.read()).toBeTruthy();
});
it('keeps polling older editors without revision support',()=>{
 const editor={getWorkspace:vi.fn(()=>({products:[]}))},capture=createWorkspaceCapture(editor);
 capture.commit(capture.read());expect(capture.read()).toBeTruthy();expect(editor.getWorkspace).toHaveBeenCalledTimes(2);
});
it('memoizes fingerprints, invalidating edits and detecting new server snapshots',()=>{
 let reads=0;const responses={toJSON:()=>{reads++;return {notes:'private draft'};}};
 const fingerprint=createResponseFingerprint();for(let i=0;i<100;i++)expect(fingerprint.read(responses)).toBe('{"notes":"private draft"}');
 expect(reads).toBe(1);fingerprint.invalidate();fingerprint.read(responses);expect(reads).toBe(2);
 expect(fingerprint.read({notes:'server'})).toBe('{"notes":"server"}');
});
