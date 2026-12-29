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
): PolymorphicArtifactDetail {
  const tweakState = makeTweakState(designDefaults, userOverrides, updatedAt);
  return {
    meta: {
      id: 'hero-motion',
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
});
