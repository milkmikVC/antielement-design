import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  applyUserTweakReset,
  applyUserTweakSet,
  areTweakValuesEqual,
  computeEffectiveTweaks,
  createTweakLayerState,
  evaluateTweakPatchConflict,
  extractEditModeDefaults,
  getArtifactTweaksPath,
  getArtifactVendorDir,
  getVendorLibCacheDir,
  reconcileAgentTweakUpdate,
  replaceEditModeDefaults,
  toArtifactTweakState,
} from './index.js';

describe('3-layer Tweaks state model & conflict evaluation', () => {
  it('passes the T0 -> T1 -> T2 -> T3 design evolution & user override reset lifecycle', () => {
    // T0: Agent creates initial artifact with duration: 160, radius: 8, legacyKey: 'old'
    const t0 = reconcileAgentTweakUpdate({
      prevState: null,
      prevEffectiveInHtml: null,
      incomingHtmlEditMode: { duration: 160, radius: 8, legacyKey: 'old' },
      now: '2026-12-29T10:00:00.000Z',
    });
    expect(t0.state).toEqual({
      schemaVersion: 1,
      designDefaults: { duration: 160, radius: 8, legacyKey: 'old' },
      userOverrides: {},
      updatedAt: '2026-12-29T10:00:00.000Z',
    });
    expect(t0.effectiveValues).toEqual({ duration: 160, radius: 8, legacyKey: 'old' });

    // T1: User drags duration slider to 240 (and overrides legacyKey to 'user-old')
    const t1State = applyUserTweakSet(
      t0.state,
      { duration: 240, legacyKey: 'user-old' },
      '2026-12-29T10:05:00.000Z',
    );
    const t1Effective = computeEffectiveTweaks(t1State.designDefaults, t1State.userOverrides);
    expect(t1State.designDefaults).toEqual({ duration: 160, radius: 8, legacyKey: 'old' });
    expect(t1State.userOverrides).toEqual({ duration: 240, legacyKey: 'user-old' });
    expect(t1Effective).toEqual({ duration: 240, radius: 8, legacyKey: 'user-old' });

    // T2: Agent updates design defaults to duration: 200, radius: 12, and removes legacyKey
    const t2 = reconcileAgentTweakUpdate({
      prevState: t1State,
      prevEffectiveInHtml: t1Effective,
      incomingHtmlEditMode: { duration: 200, radius: 12 },
      preserveUserTweaks: true,
      now: '2026-12-29T10:10:00.000Z',
    });
    expect(t2.state.designDefaults).toEqual({ duration: 200, radius: 12 });
    expect(t2.state.userOverrides).toEqual({ duration: 240 });
    expect(t2.effectiveValues).toEqual({ duration: 240, radius: 12 });

    // T3: User resets duration -> must revert to latest designDefault (200), NOT stale 160
    const t3State = applyUserTweakReset(t2.state, ['duration'], '2026-12-29T10:15:00.000Z');
    const t3Effective = computeEffectiveTweaks(t3State.designDefaults, t3State.userOverrides);
    expect(t3State.userOverrides).toEqual({});
    expect(t3Effective).toEqual({ duration: 200, radius: 12 });
  });

  it('preserves original designDefaults when Agent re-submits prevEffectiveInHtml verbatim', () => {
    const s0 = createTweakLayerState(
      { duration: 160, radius: 8 },
      {},
      '2026-12-29T11:00:00.000Z',
    );
    const s1 = applyUserTweakSet(s0, { duration: 240 }, '2026-12-29T11:01:00.000Z');
    const htmlEffective = computeEffectiveTweaks(s1.designDefaults, s1.userOverrides);
    expect(htmlEffective).toEqual({ duration: 240, radius: 8 });

    // Agent reads HTML via get_artifact (sees duration: 240), changes radius -> 16, leaves duration untouched at 240
    const s2 = reconcileAgentTweakUpdate({
      prevState: s1,
      prevEffectiveInHtml: htmlEffective,
      incomingHtmlEditMode: { duration: 240, radius: 16 },
      preserveUserTweaks: true,
      now: '2026-12-29T11:02:00.000Z',
    });

    expect(s2.state.designDefaults).toEqual({ duration: 160, radius: 16 });
    expect(s2.state.userOverrides).toEqual({ duration: 240 });
    expect(s2.effectiveValues).toEqual({ duration: 240, radius: 16 });

    // Subsequent reset still reverts duration back to 160
    const reset = applyUserTweakReset(s2.state, ['duration'], '2026-12-29T11:03:00.000Z');
    expect(computeEffectiveTweaks(reset.designDefaults, reset.userOverrides)).toEqual({
      duration: 160,
      radius: 16,
    });
  });

  it('deletes userOverrides key when user sets it equal to designDefaults and supports global reset', () => {
    const base = createTweakLayerState(
      { duration: 160, stagger: 40, palette: ['#111', '#fff'] },
      {},
      '2026-12-29T12:00:00.000Z',
    );
    const tweaked = applyUserTweakSet(
      base,
      { duration: 220, stagger: 60, palette: ['#222', '#eee'] },
      '2026-12-29T12:01:00.000Z',
    );
    expect(Object.keys(tweaked.userOverrides)).toEqual(['duration', 'stagger', 'palette']);

    // Setting duration back to 160 and palette back to ['#111', '#fff'] prunes both overrides
    const revertedPartial = applyUserTweakSet(
      tweaked,
      { duration: 160, palette: ['#111', '#fff'] },
      '2026-12-29T12:02:00.000Z',
    );
    expect(revertedPartial.userOverrides).toEqual({ stagger: 60 });

    // Global reset (omitting keys) clears all remaining overrides
    const revertedAll = applyUserTweakReset(revertedPartial, undefined, '2026-12-29T12:03:00.000Z');
    expect(revertedAll.userOverrides).toEqual({});
    expect(toArtifactTweakState(revertedAll).effectiveValues).toEqual({
      duration: 160,
      stagger: 40,
      palette: ['#111', '#fff'],
    });
  });

  it('handles explicitDesignDefaults, preserveUserTweaks=false, null EDITMODE, and replaceEditModeDefaults', () => {
    const s1 = createTweakLayerState(
      { duration: 160, radius: 8 },
      { duration: 240 },
      '2026-12-29T12:10:00.000Z',
    );

    // Explicit design default promotes 240 to designDefaults and prunes redundant userOverride
    const promoted = reconcileAgentTweakUpdate({
      prevState: s1,
      prevEffectiveInHtml: { duration: 240, radius: 8 },
      incomingHtmlEditMode: { duration: 240, radius: 8 },
      explicitDesignDefaults: { duration: 240, radius: 8 },
      preserveUserTweaks: true,
    });
    expect(promoted.state.designDefaults.duration).toBe(240);
    expect(promoted.state.userOverrides).toEqual({});

    // preserveUserTweaks: false clears userOverrides
    const cleared = reconcileAgentTweakUpdate({
      prevState: s1,
      prevEffectiveInHtml: { duration: 240, radius: 8 },
      incomingHtmlEditMode: { duration: 180, radius: 10 },
      preserveUserTweaks: false,
    });
    expect(cleared.state.designDefaults).toEqual({ duration: 180, radius: 10 });
    expect(cleared.state.userOverrides).toEqual({});
    expect(cleared.effectiveValues).toEqual({ duration: 180, radius: 10 });

    // HTML without EDITMODE block returns null state
    const noEditMode = reconcileAgentTweakUpdate({
      prevState: null,
      incomingHtmlEditMode: null,
    });
    expect(noEditMode).toEqual({ state: null, effectiveValues: null });

    // replaceEditModeDefaults drops removed keys cleanly in HTML
    const rawHtml = '<script>const T = /*EDITMODE-BEGIN*/{"a":1,"removed":2}/*EDITMODE-END*/;</script>';
    const replaced = replaceEditModeDefaults(rawHtml, { a: 3 });
    expect(extractEditModeDefaults(replaced.html)).toEqual({ a: 3 });
    expect(areTweakValuesEqual({ b: 2, a: [1, 2] }, { a: [1, 2], b: 2 })).toBe(true);
  });

  it('evaluates field-level 3-way conflicts accurately for disjoint edits, same-key conflicts, and deleted keys', () => {
    const baseState = createTweakLayerState(
      { duration: 160, radius: 8, obsolete: true },
      {},
      '2026-12-29T13:00:00.000Z',
    );

    // Disk advanced: Agent changed radius -> 12, duration -> 200, kept spring -> 1 (or unchanged key), deleted obsolete
    const baseWithSpring = createTweakLayerState(
      { duration: 160, radius: 8, damping: 24, obsolete: true },
      { damping: 28 },
      '2026-12-29T13:00:00.000Z',
    );
    const currentOnDisk = createTweakLayerState(
      { duration: 200, radius: 12, damping: 24 },
      { damping: 28 },
      '2026-12-29T13:02:00.000Z',
    );

    // 1. User modifies `damping` (untouched on disk since baseWithSpring) -> auto-merges cleanly!
    const disjointCheck = evaluateTweakPatchConflict({
      baseState: baseWithSpring,
      baseUpdatedAt: baseWithSpring.updatedAt,
      currentState: currentOnDisk,
      currentUpdatedAt: currentOnDisk.updatedAt,
      op: 'set',
      edits: { damping: 32 },
    });
    expect(disjointCheck).toEqual({ canAutoMerge: true, conflicts: [] });

    // 2. User modifies `duration` (Agent changed designDefault 160 -> 200) -> 409 conflict (deleted: false)
    const sameKeyConflict = evaluateTweakPatchConflict({
      baseState: baseWithSpring,
      baseUpdatedAt: baseWithSpring.updatedAt,
      currentState: currentOnDisk,
      currentUpdatedAt: currentOnDisk.updatedAt,
      op: 'set',
      edits: { duration: 240 },
    });
    expect(sameKeyConflict.canAutoMerge).toBe(false);
    expect(sameKeyConflict.conflicts).toEqual([
      {
        key: 'duration',
        localValue: 240,
        remoteEffectiveValue: 200,
        remoteDesignDefault: 200,
        deleted: false,
      },
    ]);

    // 3. User modifies `obsolete` (removed on disk by Agent) -> 409 conflict with deleted: true
    const deletedKeyConflict = evaluateTweakPatchConflict({
      baseState,
      baseUpdatedAt: baseState.updatedAt,
      currentState: currentOnDisk,
      currentUpdatedAt: currentOnDisk.updatedAt,
      op: 'set',
      edits: { obsolete: false },
    });
    expect(deletedKeyConflict.canAutoMerge).toBe(false);
    expect(deletedKeyConflict.conflicts).toEqual([
      {
        key: 'obsolete',
        localValue: false,
        remoteEffectiveValue: undefined,
        remoteDesignDefault: undefined,
        deleted: true,
      },
    ]);

    // 4. Reset op on a concurrently modified key surfaces conflict with base designDefault as localValue
    const resetConflict = evaluateTweakPatchConflict({
      baseState: createTweakLayerState({ duration: 160 }, { duration: 240 }, 't1'),
      baseUpdatedAt: 't1',
      currentState: createTweakLayerState({ duration: 200 }, { duration: 240 }, 't2'),
      currentUpdatedAt: 't2',
      op: 'reset',
      keys: ['duration'],
    });
    expect(resetConflict.canAutoMerge).toBe(false);
    expect(resetConflict.conflicts).toEqual([
      {
        key: 'duration',
        localValue: 160,
        remoteEffectiveValue: 240,
        remoteDesignDefault: 200,
        deleted: false,
      },
    ]);
  });

  it('resolves artifact tweaks.json, _vendor, and vendor-libs cache paths safely', () => {
    const home = '/tmp/ae-home';
    expect(getArtifactTweaksPath('proj_1', 'art-1', home)).toBe(
      path.join('/tmp/ae-home', 'projects', 'proj_1', 'artifacts', 'art-1', 'tweaks.json'),
    );
    expect(getArtifactVendorDir('proj_1', 'art-1', home)).toBe(
      path.join('/tmp/ae-home', 'projects', 'proj_1', 'artifacts', 'art-1', '_vendor'),
    );
    expect(getVendorLibCacheDir(home)).toBe(path.join('/tmp/ae-home', 'cache', 'vendor-libs'));
    expect(getVendorLibCacheDir('three', '0.160.0', home)).toBe(
      path.join('/tmp/ae-home', 'cache', 'vendor-libs', 'three@0.160.0'),
    );
    expect(() => getVendorLibCacheDir('../evil', '1.0.0', home)).toThrow();
    expect(() => getVendorLibCacheDir('three', '../1.0.0', home)).toThrow();
  });
});
