import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createTweakLayerState,
  toArtifactTweakState,
  type PatchEditModeInput,
  type PatchEditModeResult,
} from '@antielement/shared';
import { DaemonTweakConflictError, type DaemonClient } from '../api/daemonClient';
import type { PolymorphicArtifactDetail } from '../workbenches/types';
import { buildArtifactExportPayload } from './artifactExportBuilder';
import {
  TWEAK_SAVE_DEBOUNCE_MS,
  createArtifactTweaksSession,
  extractAllMotionLibsFromHtml,
} from './useArtifactTweaksController';

function makeTweakState(
  designDefaults: Record<string, unknown>,
  userOverrides: Record<string, unknown> = {},
  updatedAt = '2026-12-29T10:00:00.000Z',
) {
  return toArtifactTweakState(createTweakLayerState(designDefaults, userOverrides, updatedAt));
}

function makeArtifactDetail(
  designDefaults: Record<string, unknown>,
  userOverrides: Record<string, unknown> = {},
  updatedAt = '2026-12-29T10:00:00.000Z',
  id = 'hero-motion',
): PolymorphicArtifactDetail {
  const tweakState = makeTweakState(designDefaults, userOverrides, updatedAt);
  return {
    meta: {
      id,
      title: 'Hero Motion',
      kind: 'design',
      createdAt: updatedAt,
      updatedAt,
    },
    html: '<!doctype html><html><body></body></html>',
    comments: [],
    editModeDefaults: { ...tweakState.effectiveValues },
    tweakState,
  };
}

describe('ArtifactTweaksSession & buildArtifactExportPayload (Stage 2 integration)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('batches rapid setTweaks calls with 0ms live preview, 250ms debounced save, and resets to designDefaults', async () => {
    const liveCalls: Array<Record<string, unknown>> = [];
    const patchCalls: Array<{ input: PatchEditModeInput; mutationId?: string }> = [];

    const mockClient = {
      patchArtifactEditMode: vi.fn(
        async (
          _p: string,
          _a: string,
          input: PatchEditModeInput,
          opts?: { mutationId?: string },
        ): Promise<PatchEditModeResult> => {
          patchCalls.push({ input, mutationId: opts?.mutationId });
          if (input.op === 'reset') {
            const ts = makeTweakState({ duration: 160, radius: 8 }, {}, '2026-12-29T10:02:00.000Z');
            return { updatedAt: ts.updatedAt, merged: ts.effectiveValues, tweakState: ts };
          }
          const ts = makeTweakState(
            { duration: 160, radius: 8 },
            { duration: 240 },
            '2026-12-29T10:01:00.000Z',
          );
          return { updatedAt: ts.updatedAt, merged: ts.effectiveValues, tweakState: ts };
        },
      ),
    } as unknown as DaemonClient;

    const session = createArtifactTweaksSession({
      getClient: () => mockClient,
      beginSelfMutation: () => 'mut-123',
      onApplyLiveTweaks: (edits) => liveCalls.push(edits),
    });

    session.syncContext({
      projectId: 'proj-1',
      artifactId: 'hero-motion',
      artifactDetail: makeArtifactDetail({ duration: 160, radius: 8 }),
      artifactLocked: false,
    });

    expect(session.hasTweaks).toBe(true);
    expect(session.overriddenCount).toBe(0);

    session.setTweaks({ duration: 200 });
    session.setTweaks({ duration: 240 });

    expect(liveCalls).toEqual([
      { duration: 200, radius: 8 },
      { duration: 240, radius: 8 },
    ]);
    expect(session.tweakState?.userOverrides).toEqual({ duration: 240 });
    expect(session.overriddenCount).toBe(1);
    expect(patchCalls).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(TWEAK_SAVE_DEBOUNCE_MS);

    expect(patchCalls).toHaveLength(1);
    expect(patchCalls[0]).toEqual({
      mutationId: 'mut-123',
      input: {
        op: 'set',
        edits: { duration: 240 },
        baseUpdatedAt: '2026-12-29T10:00:00.000Z',
        baseDesignDefaults: { duration: 160, radius: 8 },
        baseUserOverrides: {},
      },
    });
    expect(session.tweakSaveState).toBe('saved');

    session.resetTweaks(['duration']);
    await vi.advanceTimersByTimeAsync(0);

    expect(liveCalls[liveCalls.length - 1]).toEqual({ duration: 160, radius: 8 });
    expect(patchCalls).toHaveLength(2);
    expect(patchCalls[1]?.input).toEqual({
      op: 'reset',
      keys: ['duration'],
      baseUpdatedAt: '2026-12-29T10:01:00.000Z',
      baseDesignDefaults: { duration: 160, radius: 8 },
      baseUserOverrides: { duration: 240 },
    });
    expect(session.overriddenCount).toBe(0);
    session.dispose();
  });

  it('surfaces 409 TWEAK_CONFLICT items and resolves Keep mine / Use latest / Dismiss deleted', async () => {
    const liveCalls: Array<Record<string, unknown>> = [];
    let shouldConflict = true;

    const mockClient = {
      patchArtifactEditMode: vi.fn(async (): Promise<PatchEditModeResult> => {
        if (shouldConflict) {
          throw new DaemonTweakConflictError({
            code: 'TWEAK_CONFLICT',
            error: 'Concurrent tweak update',
            updatedAt: '2026-12-29T10:05:00.000Z',
            tweakState: makeTweakState({ duration: 200 }, {}, '2026-12-29T10:05:00.000Z'),
            conflicts: [
              {
                key: 'duration',
                localValue: 240,
                remoteEffectiveValue: 200,
                remoteDesignDefault: 200,
                deleted: false,
              },
              {
                key: 'oldBlur',
                localValue: 12,
                remoteEffectiveValue: undefined,
                remoteDesignDefault: undefined,
                deleted: true,
              },
            ],
          });
        }
        const ts = makeTweakState({ duration: 200 }, { duration: 240 }, '2026-12-29T10:06:00.000Z');
        return { updatedAt: ts.updatedAt, merged: ts.effectiveValues, tweakState: ts };
      }),
    } as unknown as DaemonClient;

    const session = createArtifactTweaksSession({
      getClient: () => mockClient,
      beginSelfMutation: () => 'mut-conflict',
      onApplyLiveTweaks: (edits) => liveCalls.push(edits),
    });

    session.syncContext({
      projectId: 'proj-1',
      artifactId: 'hero-motion',
      artifactDetail: makeArtifactDetail({ duration: 160, oldBlur: 4 }),
      artifactLocked: false,
    });

    session.setTweaks({ duration: 240, oldBlur: 12 });
    await vi.advanceTimersByTimeAsync(TWEAK_SAVE_DEBOUNCE_MS);

    expect(session.tweakConflicts).toHaveLength(2);
    expect(session.tweakState?.designDefaults).toEqual({ duration: 200 });

    session.dismissDeletedConflict('oldBlur');
    expect(session.tweakConflicts.map((c) => c.key)).toEqual(['duration']);

    shouldConflict = false;
    session.resolveConflict('duration', 'keep-local');
    await vi.advanceTimersByTimeAsync(0);

    expect(session.tweakConflicts).toHaveLength(0);
    expect(session.tweakState?.designDefaults).toEqual({ duration: 200 });
    expect(session.tweakState?.userOverrides).toEqual({ duration: 240 });
    expect(session.tweakState?.effectiveValues).toEqual({ duration: 240 });
    expect(liveCalls[liveCalls.length - 1]).toEqual({ duration: 240 });
    session.dispose();
  });

  it('builds static-output PNG/PDF export payloads and standalone vendor-inlined HTML payloads', async () => {
    vi.useRealTimers();
    const rawHtml = [
      '<!doctype html><html><head>',
      '<script data-ae-lib="motion" src="./_vendor/motion.js"></script>',
      '</head><body>',
      '<section data-ae-frame="hero" data-title="Hero"><div data-ae-enter>Hi</div></section>',
      '<script>window.aeCanvas.onReplay("hero", () => {});</script>',
      '</body></html>',
    ].join('');

    expect(extractAllMotionLibsFromHtml(rawHtml)).toEqual(['motion']);

    const pngPayload = await buildArtifactExportPayload({
      format: 'frame-png-2x',
      rawHtml,
      artifactTitle: 'Hero',
      frames: [{ id: 'hero', title: 'Hero', width: 1440, height: 900 }],
      focusedFrameId: 'hero',
      exportFontCss: '',
      combinedCanvasFontCss: '',
      workspaceFonts: [],
      workspaceStylesheetUrls: [],
      linkedAssets: null,
      vendorScripts: { motion: 'window.Motion = { animate: true };' },
    });

    expect(pngPayload.exportFrames[0]?.html).toContain('data-ae-context="static-output"');
    expect(pngPayload.exportFrames[0]?.html).toContain('window.__AE_STATIC_OUTPUT__=true');
    expect(pngPayload.exportFrames[0]?.html).toContain('window.Motion = { animate: true };');

    const standalonePayload = await buildArtifactExportPayload({
      format: 'artifact-html',
      rawHtml,
      artifactTitle: 'Hero',
      frames: [{ id: 'hero', title: 'Hero', width: 1440, height: 900 }],
      focusedFrameId: 'hero',
      exportFontCss: '',
      combinedCanvasFontCss: '',
      workspaceFonts: [],
      workspaceStylesheetUrls: [],
      linkedAssets: null,
      vendorScripts: { motion: 'window.Motion = { animate: true };' },
    });

    expect(standalonePayload.exportRawHtml).toContain('data-ae-canvas-bridge="1"');
    expect(standalonePayload.exportRawHtml).toContain('window.aeCanvas');
    expect(standalonePayload.exportRawHtml).toContain('window.Motion = { animate: true };');
    expect(standalonePayload.exportRawHtml).not.toContain('src="./_vendor/motion.js"');
  });

  it('preserves unconflicted fields (radius=18) across BOTH accept-remote (360, 18) and keep-local (240, 18) without resurrecting deleted keys', async () => {
    for (const choice of ['accept-remote', 'keep-local'] as const) {
      const liveCalls: Array<Record<string, unknown>> = [];
      const persistedResults: PatchEditModeResult[] = [];
      let serverState = makeTweakState(
        { duration: 360, radius: 8 },
        {},
        '2026-12-29T10:05:00.000Z',
      );
      let firstCall = true;

      const mockClient = {
        patchArtifactEditMode: vi.fn(
          async (_p: string, _a: string, input: PatchEditModeInput): Promise<PatchEditModeResult> => {
            if (firstCall) {
              firstCall = false;
              // Simulate upgraded server partially applying radius: 18 while rejecting duration: 240 and deleted obsolete: 99
              serverState = makeTweakState(
                { duration: 360, radius: 8 },
                { radius: 18 },
                '2026-12-29T10:05:01.000Z',
              );
              throw new DaemonTweakConflictError({
                code: 'TWEAK_CONFLICT',
                error: 'Conflict on duration, obsolete',
                updatedAt: serverState.updatedAt,
                appliedKeys: ['radius'],
                tweakState: serverState,
                conflicts: [
                  {
                    key: 'duration',
                    localValue: 240,
                    remoteEffectiveValue: 360,
                    remoteDesignDefault: 360,
                    deleted: false,
                  },
                  {
                    key: 'obsolete',
                    localValue: 99,
                    remoteEffectiveValue: undefined,
                    remoteDesignDefault: undefined,
                    deleted: true,
                  },
                ],
              });
            }
            const nextOverrides = {
              ...serverState.userOverrides,
              ...(input.edits ?? {}),
            };
            serverState = makeTweakState(
              serverState.designDefaults,
              nextOverrides,
              '2026-12-29T10:05:02.000Z',
            );
            return {
              updatedAt: serverState.updatedAt,
              merged: serverState.effectiveValues,
              tweakState: serverState,
            };
          },
        ),
      } as unknown as DaemonClient;

      const session = createArtifactTweaksSession({
        getClient: () => mockClient,
        beginSelfMutation: () => 'mut-mixed',
        onApplyLiveTweaks: (edits) => liveCalls.push(edits),
        onPersistedTweakResult: (_target, res) => persistedResults.push(res),
      });

      session.syncContext({
        projectId: 'proj-1',
        artifactId: 'hero-motion',
        artifactDetail: makeArtifactDetail({ duration: 160, radius: 8, obsolete: 10 }),
        artifactLocked: false,
      });

      session.setTweaks({ duration: 240 });
      session.setTweaks({ radius: 18, obsolete: 99 });
      await vi.advanceTimersByTimeAsync(TWEAK_SAVE_DEBOUNCE_MS);

      // Immediately upon 409: radius = 18 is preserved in panel, live canvas, and persisted callback!
      expect(session.tweakState?.effectiveValues).toEqual({ duration: 360, radius: 18 });
      expect(liveCalls[liveCalls.length - 1]).toEqual({ duration: 360, radius: 18 });
      expect(persistedResults).toHaveLength(1);
      expect(persistedResults[0]?.merged).toEqual({ duration: 360, radius: 18 });

      session.dismissDeletedConflict('obsolete');
      session.resolveConflict('duration', choice);
      await vi.advanceTimersByTimeAsync(0);

      const expectedDuration = choice === 'accept-remote' ? 360 : 240;
      expect(session.tweakState?.effectiveValues).toEqual({
        duration: expectedDuration,
        radius: 18,
      });
      expect(liveCalls[liveCalls.length - 1]).toEqual({
        duration: expectedDuration,
        radius: 18,
      });
      expect(serverState.effectiveValues).toEqual({
        duration: expectedDuration,
        radius: 18,
      });
      expect('obsolete' in (session.tweakState?.effectiveValues ?? {})).toBe(false);
      session.dispose();
    }
  });

  it('retains continuous slider edits made while an earlier patch is in flight and supports dismissIncompatibleOverride', async () => {
    const liveCalls: Array<Record<string, unknown>> = [];
    const patchInputs: PatchEditModeInput[] = [];
    let resolveFirstPatch: ((res: PatchEditModeResult) => void) | null = null;

    const mockClient = {
      patchArtifactEditMode: vi.fn(
        (_p: string, _a: string, input: PatchEditModeInput): Promise<PatchEditModeResult> => {
          patchInputs.push(input);
          if (patchInputs.length === 1) {
            return new Promise<PatchEditModeResult>((resolve) => {
              resolveFirstPatch = resolve;
            });
          }
          if (input.op === 'dismiss-incompatible') {
            const ts = makeTweakState({ duration: 'slow', radius: 8 }, { radius: 22 }, 't3');
            return Promise.resolve({ updatedAt: 't3', merged: ts.effectiveValues, tweakState: ts });
          }
          const ts = makeTweakState(
            { duration: 160, radius: 8 },
            { duration: 260, radius: 22 },
            't2',
          );
          return Promise.resolve({ updatedAt: 't2', merged: ts.effectiveValues, tweakState: ts });
        },
      ),
    } as unknown as DaemonClient;

    const session = createArtifactTweaksSession({
      getClient: () => mockClient,
      beginSelfMutation: () => 'mut-flight',
      onApplyLiveTweaks: (edits) => liveCalls.push(edits),
    });

    session.syncContext({
      projectId: 'proj-1',
      artifactId: 'hero-motion',
      artifactDetail: makeArtifactDetail({ duration: 160, radius: 8 }, {}, 't0'),
      artifactLocked: false,
    });

    // 1. Trigger Patch #1 ({ duration: 200 })
    session.setTweaks({ duration: 200 });
    await vi.advanceTimersByTimeAsync(TWEAK_SAVE_DEBOUNCE_MS);
    expect(patchInputs).toHaveLength(1);

    // 2. While Patch #1 is still in flight, user drags duration -> 260 and radius -> 22
    session.setTweaks({ duration: 260, radius: 22 });
    expect(session.tweakState?.effectiveValues).toEqual({ duration: 260, radius: 22 });

    // 3. Patch #1 completes with older { duration: 200, radius: 8 } -> MUST NOT clobber 260, 22!
    const t1State = makeTweakState({ duration: 160, radius: 8 }, { duration: 200 }, 't1');
    resolveFirstPatch!({ updatedAt: 't1', merged: t1State.effectiveValues, tweakState: t1State });
    await vi.advanceTimersByTimeAsync(TWEAK_SAVE_DEBOUNCE_MS);

    expect(session.tweakState?.effectiveValues).toEqual({ duration: 260, radius: 22 });
    expect(patchInputs).toHaveLength(2);
    expect(patchInputs[1]).toMatchObject({
      op: 'set',
      edits: { duration: 260, radius: 22 },
      baseUpdatedAt: 't1',
    });

    // 4. Simulate Agent type change (duration -> "slow") with incompatibleOverrides: { duration: 260 }
    const incompatibleState = toArtifactTweakState(
      createTweakLayerState(
        { duration: 'slow', radius: 8 },
        { radius: 22 },
        't2-agent',
        { duration: 260 },
      ),
    );
    session.syncContext({
      projectId: 'proj-1',
      artifactId: 'hero-motion',
      artifactDetail: {
        ...makeArtifactDetail({ duration: 'slow', radius: 8 }, { radius: 22 }, 't2-agent'),
        tweakState: incompatibleState,
      },
      artifactLocked: false,
    });
    expect(session.tweakState?.incompatibleOverrides).toEqual({ duration: 260 });

    session.dismissIncompatibleOverride('duration');
    await vi.advanceTimersByTimeAsync(0);
    expect(session.tweakState?.incompatibleOverrides).toBeUndefined();
    expect(patchInputs[2]).toMatchObject({
      op: 'dismiss-incompatible',
      keys: ['duration'],
    });

    session.dispose();
  });

  it('syncs external Agent tweakState updates even when project.updated advances meta.updatedAt before loadArtifact resolves', () => {
    const session = createArtifactTweaksSession({
      getClient: () => null,
      beginSelfMutation: () => 'mut-sync',
      onApplyLiveTweaks: () => {},
    });

    const initialDetail = makeArtifactDetail({ duration: 160, radius: 8 }, { duration: 240 }, 't1');
    session.syncContext({
      projectId: 'proj-1',
      artifactId: 'hero-motion',
      artifactDetail: initialDetail,
      artifactLocked: false,
    });
    expect(session.tweakState?.effectiveValues).toEqual({ duration: 240, radius: 8 });

    // 1. project.updated arrives first: meta.updatedAt advances to t2, while detail.tweakState is still t1
    session.syncContext({
      projectId: 'proj-1',
      artifactId: 'hero-motion',
      artifactDetail: {
        ...initialDetail,
        meta: { ...initialDetail.meta, updatedAt: 't2' },
      },
      artifactLocked: false,
    });

    // 2. loadArtifact resolves moments later with meta.updatedAt = t2 AND fresh tweakState = t2
    const nextRemoteState = toArtifactTweakState(
      createTweakLayerState({ duration: 'slow', radius: 8 }, {}, 't2', { duration: 240 }),
    );
    session.syncContext({
      projectId: 'proj-1',
      artifactId: 'hero-motion',
      artifactDetail: {
        ...initialDetail,
        meta: { ...initialDetail.meta, updatedAt: 't2' },
        editModeDefaults: { ...nextRemoteState.effectiveValues },
        tweakState: nextRemoteState,
      },
      artifactLocked: false,
    });

    expect(session.tweakState?.designDefaults).toEqual({ duration: 'slow', radius: 8 });
    expect(session.tweakState?.incompatibleOverrides).toEqual({ duration: 240 });
    expect(session.tweakState?.effectiveValues).toEqual({ duration: 'slow', radius: 8 });
    session.dispose();
  });

  it('persists queued A edit (220/18) and B edit (320/8) across delayed first response on cross-artifact switch (debounce & immediate flush)', async () => {
    for (const bFlushMode of ['debounce', 'immediate'] as const) {
      const serverByArtifact = {
        'card-a': makeTweakState({ duration: 160, radius: 8 }, {}, 't0-a'),
        'card-b': makeTweakState({ duration: 160, radius: 8 }, {}, 't0-b'),
      };
      const patchLog: Array<{ artifactId: string; input: PatchEditModeInput }> = [];
      const persistedByArtifact: Record<string, PatchEditModeResult> = {};
      let releaseFirstPatch: (() => void) | null = null;
      let stepCounter = 0;

      const mockClient = {
        patchArtifactEditMode: vi.fn(
          async (
            _projectId: string,
            targetArtifactId: string,
            input: PatchEditModeInput,
          ): Promise<PatchEditModeResult> => {
            patchLog.push({ artifactId: targetArtifactId, input });
            const key = targetArtifactId as 'card-a' | 'card-b';
            const current = serverByArtifact[key];
            expect(input.baseUpdatedAt).toBe(current.updatedAt);
            expect(input.baseDesignDefaults).toEqual(current.designDefaults);
            expect(input.baseUserOverrides).toEqual(current.userOverrides);

            stepCounter += 1;
            const nextUpdatedAt =
              key === 'card-a' ? `t${stepCounter}-a` : `t${stepCounter}-b`;
            const nextState = makeTweakState(
              current.designDefaults,
              { ...current.userOverrides, ...(input.edits ?? {}) },
              nextUpdatedAt,
            );
            serverByArtifact[key] = nextState;
            const result: PatchEditModeResult = {
              updatedAt: nextUpdatedAt,
              merged: nextState.effectiveValues,
              tweakState: nextState,
            };

            if (patchLog.length === 1) {
              await new Promise<void>((resolve) => {
                releaseFirstPatch = resolve;
              });
            }
            return result;
          },
        ),
      } as unknown as DaemonClient;

      const session = createArtifactTweaksSession({
        getClient: () => mockClient,
        beginSelfMutation: () => `mut-switch-${bFlushMode}`,
        onApplyLiveTweaks: () => {},
        onPersistedTweakResult: (target, res) => {
          persistedByArtifact[target.artifactId] = res;
        },
      });

      const detailA = makeArtifactDetail({ duration: 160, radius: 8 }, {}, 't0-a', 'card-a');
      const detailB = makeArtifactDetail({ duration: 160, radius: 8 }, {}, 't0-b', 'card-b');

      // 1. Open A (160 / 8), modify duration -> 220, fire PATCH #1 and hold its response
      session.syncContext({
        projectId: 'proj-1',
        artifactId: 'card-a',
        artifactDetail: detailA,
        artifactLocked: false,
      });
      session.setTweaks({ duration: 220 });
      await vi.advanceTimersByTimeAsync(TWEAK_SAVE_DEBOUNCE_MS);
      expect(patchLog).toHaveLength(1);
      expect(releaseFirstPatch).toBeTypeOf('function');

      // 2. Modify A radius -> 18, then immediately switch to B
      session.setTweaks({ radius: 18 });
      expect(session.tweakState?.effectiveValues).toEqual({ duration: 220, radius: 18 });
      session.syncContext({
        projectId: 'proj-1',
        artifactId: 'card-b',
        artifactDetail: detailB,
        artifactLocked: false,
      });
      expect(session.tweakState?.effectiveValues).toEqual({ duration: 160, radius: 8 });

      // 3. Before PATCH #1 returns, modify B duration -> 320
      session.setTweaks({ duration: 320 });
      expect(session.tweakState?.effectiveValues).toEqual({ duration: 320, radius: 8 });

      if (bFlushMode === 'immediate') {
        const flushDone = session.flushPendingTweaks();
        releaseFirstPatch!();
        await flushDone;
      } else {
        // Advance partway into B's debounce window, then release A's PATCH #1:
        // A's queued PATCH #2 must run immediately WITHOUT cancelling B's remaining debounce timer!
        await vi.advanceTimersByTimeAsync(100);
        expect(patchLog).toHaveLength(1);
        releaseFirstPatch!();
        await Promise.resolve();
        await Promise.resolve();
        await vi.advanceTimersByTimeAsync(TWEAK_SAVE_DEBOUNCE_MS - 100);
      }

      expect(patchLog).toEqual([
        {
          artifactId: 'card-a',
          input: {
            op: 'set',
            edits: { duration: 220 },
            baseUpdatedAt: 't0-a',
            baseDesignDefaults: { duration: 160, radius: 8 },
            baseUserOverrides: {},
          },
        },
        {
          artifactId: 'card-a',
          input: {
            op: 'set',
            edits: { radius: 18 },
            baseUpdatedAt: 't1-a',
            baseDesignDefaults: { duration: 160, radius: 8 },
            baseUserOverrides: { duration: 220 },
          },
        },
        {
          artifactId: 'card-b',
          input: {
            op: 'set',
            edits: { duration: 320 },
            baseUpdatedAt: 't0-b',
            baseDesignDefaults: { duration: 160, radius: 8 },
            baseUserOverrides: {},
          },
        },
      ]);

      expect(serverByArtifact['card-a'].effectiveValues).toEqual({ duration: 220, radius: 18 });
      expect(serverByArtifact['card-b'].effectiveValues).toEqual({ duration: 320, radius: 8 });
      expect(persistedByArtifact['card-a']?.merged).toEqual({ duration: 220, radius: 18 });
      expect(persistedByArtifact['card-b']?.merged).toEqual({ duration: 320, radius: 8 });
      expect(session.tweakState?.effectiveValues).toEqual({ duration: 320, radius: 8 });
      expect(session.tweakSaveState).toBe('saved');
      expect(session.hasPendingTweakChanges()).toBe(false);
      session.dispose();
    }
  });

  it('preserves version-check 409 conflict detection on queued A patch after switching to B and protects A -> B -> A switch-back while flushing', async () => {
    // Part 1: A -> B -> A while A's patches are still in flight does not clobber A with stale detail
    let releaseA1: (() => void) | null = null;
    let releaseA2: (() => void) | null = null;
    const callsAtoBtoA: Array<{ artifactId: string; input: PatchEditModeInput }> = [];

    const roundtripClient = {
      patchArtifactEditMode: vi.fn(
        async (
          _p: string,
          targetArtifactId: string,
          input: PatchEditModeInput,
        ): Promise<PatchEditModeResult> => {
          callsAtoBtoA.push({ artifactId: targetArtifactId, input });
          if (callsAtoBtoA.length === 1) {
            await new Promise<void>((r) => {
              releaseA1 = r;
            });
            const ts = makeTweakState({ duration: 160, radius: 8 }, { duration: 220 }, 't1-a');
            return { updatedAt: 't1-a', merged: ts.effectiveValues, tweakState: ts };
          }
          if (callsAtoBtoA.length === 2) {
            await new Promise<void>((r) => {
              releaseA2 = r;
            });
            const ts = makeTweakState(
              { duration: 160, radius: 8 },
              { duration: 220, radius: 18 },
              't2-a',
            );
            return { updatedAt: 't2-a', merged: ts.effectiveValues, tweakState: ts };
          }
          const ts = makeTweakState({ duration: 160, radius: 8 }, { duration: 320 }, 't1-b');
          return { updatedAt: 't1-b', merged: ts.effectiveValues, tweakState: ts };
        },
      ),
    } as unknown as DaemonClient;

    const roundtripSession = createArtifactTweaksSession({
      getClient: () => roundtripClient,
      beginSelfMutation: () => 'mut-aba',
      onApplyLiveTweaks: () => {},
    });
    const staleDetailA = makeArtifactDetail({ duration: 160, radius: 8 }, {}, 't0-a', 'card-a');
    const detailB = makeArtifactDetail({ duration: 160, radius: 8 }, {}, 't0-b', 'card-b');

    roundtripSession.syncContext({
      projectId: 'proj-1',
      artifactId: 'card-a',
      artifactDetail: staleDetailA,
      artifactLocked: false,
    });
    roundtripSession.setTweaks({ duration: 220 });
    await vi.advanceTimersByTimeAsync(TWEAK_SAVE_DEBOUNCE_MS);
    roundtripSession.setTweaks({ radius: 18 });

    // Switch A -> B -> edit B -> immediately switch back B -> A with stale T0 detailA
    roundtripSession.syncContext({
      projectId: 'proj-1',
      artifactId: 'card-b',
      artifactDetail: detailB,
      artifactLocked: false,
    });
    roundtripSession.setTweaks({ duration: 320 });
    roundtripSession.syncContext({
      projectId: 'proj-1',
      artifactId: 'card-a',
      artifactDetail: staleDetailA,
      artifactLocked: false,
    });

    expect(roundtripSession.tweakState?.effectiveValues).toEqual({ duration: 220, radius: 18 });
    expect(roundtripSession.tweakSaveState).toBe('saving');

    // Release PATCH #1 (220/8) while PATCH #2 (radius: 18) is still held: UI must stay 220/18 & saving!
    releaseA1!();
    await vi.advanceTimersByTimeAsync(0);
    expect(roundtripSession.tweakState?.effectiveValues).toEqual({ duration: 220, radius: 18 });
    expect(roundtripSession.tweakSaveState).toBe('saving');

    releaseA2!();
    await roundtripSession.flushPendingTweaks();
    expect(roundtripSession.tweakState?.effectiveValues).toEqual({ duration: 220, radius: 18 });
    expect(roundtripSession.tweakSaveState).toBe('saved');
    roundtripSession.dispose();

    // Part 2: Concurrent Agent edit on A between PATCH #1 and queued PATCH #2 still triggers 409 TWEAK_CONFLICT
    let releaseConflictA1: (() => void) | null = null;
    const conflictPatchLog: Array<{ artifactId: string; input: PatchEditModeInput }> = [];
    let shouldRejectA2 = true;

    const conflictClient = {
      patchArtifactEditMode: vi.fn(
        async (
          _p: string,
          targetArtifactId: string,
          input: PatchEditModeInput,
        ): Promise<PatchEditModeResult> => {
          conflictPatchLog.push({ artifactId: targetArtifactId, input });
          if (conflictPatchLog.length === 1) {
            await new Promise<void>((r) => {
              releaseConflictA1 = r;
            });
            const ts = makeTweakState({ duration: 160, radius: 8 }, { duration: 220 }, 't1-a');
            return { updatedAt: 't1-a', merged: ts.effectiveValues, tweakState: ts };
          }
          if (targetArtifactId === 'card-a' && shouldRejectA2) {
            shouldRejectA2 = false;
            expect(input.baseUpdatedAt).toBe('t1-a');
            expect(input.baseUserOverrides).toEqual({ duration: 220 });
            const agentState = makeTweakState(
              { duration: 160, radius: 24 },
              { duration: 220 },
              't-agent-a',
            );
            throw new DaemonTweakConflictError({
              code: 'TWEAK_CONFLICT',
              error: 'Concurrent modification on radius',
              updatedAt: 't-agent-a',
              tweakState: agentState,
              conflicts: [
                {
                  key: 'radius',
                  localValue: 18,
                  remoteEffectiveValue: 24,
                  remoteDesignDefault: 24,
                  deleted: false,
                },
              ],
            });
          }
          if (targetArtifactId === 'card-b') {
            const ts = makeTweakState({ duration: 160, radius: 8 }, { duration: 320 }, 't1-b');
            return { updatedAt: 't1-b', merged: ts.effectiveValues, tweakState: ts };
          }
          const resolvedA = makeTweakState(
            { duration: 160, radius: 24 },
            { duration: 220, radius: 18 },
            't3-a',
          );
          return { updatedAt: 't3-a', merged: resolvedA.effectiveValues, tweakState: resolvedA };
        },
      ),
    } as unknown as DaemonClient;

    const conflictSession = createArtifactTweaksSession({
      getClient: () => conflictClient,
      beginSelfMutation: () => 'mut-switch-409',
      onApplyLiveTweaks: () => {},
    });

    conflictSession.syncContext({
      projectId: 'proj-1',
      artifactId: 'card-a',
      artifactDetail: staleDetailA,
      artifactLocked: false,
    });
    conflictSession.setTweaks({ duration: 220 });
    await vi.advanceTimersByTimeAsync(TWEAK_SAVE_DEBOUNCE_MS);
    conflictSession.setTweaks({ radius: 18 });
    conflictSession.syncContext({
      projectId: 'proj-1',
      artifactId: 'card-b',
      artifactDetail: detailB,
      artifactLocked: false,
    });
    conflictSession.setTweaks({ duration: 320 });

    releaseConflictA1!();
    await vi.advanceTimersByTimeAsync(TWEAK_SAVE_DEBOUNCE_MS);

    // While viewing B, B has no conflicts and saved cleanly (320 / 8)
    expect(conflictSession.tweakConflicts).toEqual([]);
    expect(conflictSession.tweakState?.effectiveValues).toEqual({ duration: 320, radius: 8 });

    // Switching back to A surfaces A's background 409 conflict on radius (18 vs 24)
    const agentDetailA = makeArtifactDetail(
      { duration: 160, radius: 24 },
      { duration: 220 },
      't-agent-a',
      'card-a',
    );
    conflictSession.syncContext({
      projectId: 'proj-1',
      artifactId: 'card-a',
      artifactDetail: agentDetailA,
      artifactLocked: false,
    });
    expect(conflictSession.tweakConflicts).toEqual([
      expect.objectContaining({ key: 'radius', localValue: 18, remoteEffectiveValue: 24 }),
    ]);

    conflictSession.resolveConflict('radius', 'keep-local');
    await conflictSession.flushPendingTweaks();
    expect(conflictSession.tweakConflicts).toEqual([]);
    expect(conflictSession.tweakState?.effectiveValues).toEqual({ duration: 220, radius: 18 });
    conflictSession.dispose();
  });
});
