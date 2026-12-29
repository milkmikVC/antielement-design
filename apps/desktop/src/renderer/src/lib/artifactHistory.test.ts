import { describe, expect, it } from 'vitest';
import {
  createEmptyHistory,
  MAX_HISTORY_DEPTH,
  popRedo,
  popUndo,
  pushHistory,
} from './artifactHistory.js';

describe('artifactHistory', () => {
  it('supports push, undo, redo, and clearing redo branch on new edit', () => {
    let h = createEmptyHistory();
    h = pushHistory(h, 'v0');
    h = pushHistory(h, 'v1');
    expect(h.past.map(entry => entry.html)).toEqual(['v0', 'v1']);
    expect(h.future.map(entry => entry.html)).toEqual([]);

    const u1 = popUndo(h, 'v2');
    expect(u1?.targetHtml).toBe('v1');
    h = u1!.nextState;
    expect(h.past.map(entry => entry.html)).toEqual(['v0']);
    expect(h.future.map(entry => entry.html)).toEqual(['v2']);

    const u2 = popUndo(h, 'v1');
    expect(u2?.targetHtml).toBe('v0');
    h = u2!.nextState;
    expect(h.past.map(entry => entry.html)).toEqual([]);
    expect(h.future.map(entry => entry.html)).toEqual(['v2', 'v1']);

    expect(popUndo(h, 'v0')).toBeNull();

    const r1 = popRedo(h, 'v0');
    expect(r1?.targetHtml).toBe('v1');
    h = r1!.nextState;
    expect(h.past.map(entry => entry.html)).toEqual(['v0']);
    expect(h.future.map(entry => entry.html)).toEqual(['v2']);

    // Pushing a new edit clears the remaining redo future.
    h = pushHistory(h, 'v1');
    expect(h.future.map(entry => entry.html)).toEqual([]);
    expect(popRedo(h, 'v3')).toBeNull();
  });

  it('restores only the affected snapshot revisions across ordinary edits and repeated undo/redo', () => {
    const ref = { kind: 'icon' as const, artifactId: 'icons', alias: 'nav' };
    const sync = {
      before: [{ ...ref, lastSyncedRevision: 0 }],
      after: [{ ...ref, lastSyncedRevision: 3 }],
    };
    const synced = pushHistory(createEmptyHistory(), 'empty slot', sync);
    const edit = pushHistory(synced, 'svg');
    const undoEdit = popUndo(edit, 'styled svg')!;
    expect(undoEdit.syncedRefs).toBeUndefined();
    const undo = popUndo(undoEdit.nextState, undoEdit.targetHtml)!;
    expect(undo).toMatchObject({ targetHtml: 'empty slot', syncedRefs: sync.before });
    const redo = popRedo(undo.nextState, undo.targetHtml)!;
    expect(redo).toMatchObject({ targetHtml: 'svg', syncedRefs: sync.after });
    expect(popRedo(redo.nextState, redo.targetHtml)?.syncedRefs).toBeUndefined();
    expect(popUndo(redo.nextState, redo.targetHtml)?.syncedRefs).toEqual(sync.before);
  });

  it('deduplicates consecutive identical snapshots and caps depth at MAX_HISTORY_DEPTH', () => {
    let h = createEmptyHistory();
    h = pushHistory(h, 'same');
    h = pushHistory(h, 'same');
    expect(h.past.map(entry => entry.html)).toEqual(['same']);

    for (let i = 0; i < MAX_HISTORY_DEPTH + 10; i++) {
      h = pushHistory(h, `snap-${i}`);
    }
    expect(h.past.length).toBe(MAX_HISTORY_DEPTH);
    expect(h.past[0]?.html).toBe('snap-10');
    expect(h.past.at(-1)?.html).toBe(`snap-${MAX_HISTORY_DEPTH + 9}`);
  });
});
