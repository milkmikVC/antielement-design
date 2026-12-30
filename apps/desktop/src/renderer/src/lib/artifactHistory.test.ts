import { describe, expect, it } from 'vitest';
import {
  createEmptyHistory,
  historyAfterCanvasUpdate,
  joinCanvasUpdates,
  type ArtifactUpdate,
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

describe('versioned canvas edit groups', () => {
  const event = (baseUpdatedAt: string, updatedAt: string, editGroupId?: string): ArtifactUpdate => ({
    type: 'artifact.updated', projectId: 'a', artifactId: 'b', updatedAt,
    canvasEdit: { baseUpdatedAt, editGroupId },
  });
  const snapshot = (version: string) => ({
    html: 'html-' + version, updatedAt: version, meta: { updatedAt: version },
  });

  it('keeps one undo baseline through progress, undoing halfway or at completion, with redo', () => {
    const before = pushHistory(createEmptyHistory(), 'hand-edit');
    const first = historyAfterCanvasUpdate(before, snapshot('0'), snapshot('1'), event('0', '1', 'g'));
    expect(first.incremental).toBe(true);
    expect(popUndo(first.history, 'html-1')?.targetHtml).toBe('html-0');
    const next = historyAfterCanvasUpdate(first.history, snapshot('1'), snapshot('2'), event('1', '2', 'g'));
    const undo = popUndo(next.history, 'html-2')!;
    expect(undo.targetHtml).toBe('html-0');
    expect(popRedo(undo.nextState, undo.targetHtml)?.targetHtml).toBe('html-2');
    expect(popUndo(undo.nextState, undo.targetHtml)?.targetHtml).toBe('hand-edit');
  });

  it('never folds a manual edit or a different group into the preceding task', () => {
    const first = historyAfterCanvasUpdate(createEmptyHistory(), snapshot('0'), snapshot('1'), event('0', '1', 'g'));
    const manual = pushHistory(first.history, 'html-1');
    const after = historyAfterCanvasUpdate(manual, snapshot('2'), snapshot('3'), event('2', '3', 'g'));
    expect(after.history.past.map(s => s.html)).toEqual(['html-0', 'html-1', 'html-2']);
    for (const group of ['other', undefined]) {
      const next = historyAfterCanvasUpdate(first.history, snapshot('1'), snapshot('2'), event('1', '2', group));
      expect(next.history.past.map(s => s.html)).toEqual(['html-0', 'html-1']);
    }
    // A change to a Tweak may advance the revision without pushing local HTML.
    const tweak = historyAfterCanvasUpdate(first.history, snapshot('2'), snapshot('3'), event('2', '3', 'g'));
    expect(tweak.history.past.map(s => s.html)).toEqual(['html-0', 'html-2']);
  });

  it('coalesces overlapping reads only when the known baseline and returned revision match', () => {
    const joined = joinCanvasUpdates(event('0', '1', 'g'), event('1', '2', 'g'));
    expect(joined.canvasEdit?.baseUpdatedAt).toBe('0');
    const start = pushHistory(createEmptyHistory(), 'hand-edit');
    expect(historyAfterCanvasUpdate(start, snapshot('0'), snapshot('2'), joined).incremental).toBe(true);
    const gap = joinCanvasUpdates(joined, event('3', '4', 'g'));
    expect(gap.canvasEdit?.baseUpdatedAt).toBe('3');
    for (const update of [gap, event('0', '1', 'g'), undefined]) {
      expect(historyAfterCanvasUpdate(start, snapshot('0'), snapshot('2'), update))
        .toEqual({ history: createEmptyHistory(), incremental: false });
    }
  });
});
