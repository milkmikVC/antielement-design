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
    expect(h.past).toEqual(['v0', 'v1']);
    expect(h.future).toEqual([]);

    const u1 = popUndo(h, 'v2');
    expect(u1?.targetHtml).toBe('v1');
    h = u1!.nextState;
    expect(h.past).toEqual(['v0']);
    expect(h.future).toEqual(['v2']);

    const u2 = popUndo(h, 'v1');
    expect(u2?.targetHtml).toBe('v0');
    h = u2!.nextState;
    expect(h.past).toEqual([]);
    expect(h.future).toEqual(['v2', 'v1']);

    expect(popUndo(h, 'v0')).toBeNull();

    const r1 = popRedo(h, 'v0');
    expect(r1?.targetHtml).toBe('v1');
    h = r1!.nextState;
    expect(h.past).toEqual(['v0']);
    expect(h.future).toEqual(['v2']);

    // Pushing a new edit clears the remaining redo future.
    h = pushHistory(h, 'v1');
    expect(h.future).toEqual([]);
    expect(popRedo(h, 'v3')).toBeNull();
  });

  it('deduplicates consecutive identical snapshots and caps depth at MAX_HISTORY_DEPTH', () => {
    let h = createEmptyHistory();
    h = pushHistory(h, 'same');
    h = pushHistory(h, 'same');
    expect(h.past).toEqual(['same']);

    for (let i = 0; i < MAX_HISTORY_DEPTH + 10; i++) {
      h = pushHistory(h, `snap-${i}`);
    }
    expect(h.past.length).toBe(MAX_HISTORY_DEPTH);
    expect(h.past[0]).toBe('snap-10');
    expect(h.past[h.past.length - 1]).toBe(`snap-${MAX_HISTORY_DEPTH + 9}`);
  });
});
