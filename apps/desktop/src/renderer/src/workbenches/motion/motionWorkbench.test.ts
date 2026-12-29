import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  createProject,
  getMotionArtifactState,
  patchMotionArtifact,
  resolveMotionCommentAnchor,
  updateMotionArtifactLocks,
  upsertMotionArtifact,
} from '@antielement/daemon';
import type {
  ArtifactDetail,
  CommentItem,
  MotionClipOutline,
  MotionCompositionOutline,
  MotionLocks,
  MotionReleaseSnapshot,
  MotionRenderJob,
  ProjectManifest,
} from '@antielement/shared';
import { TooltipProvider } from '../../components/ui/tooltip';
import { I18nProvider } from '../../i18n';
import {
  ARTIFACT_KIND_VISUALS,
  getCustomWorkbenchComponent,
  getWorkbenchComponent,
  getWorkbenchDescriptor,
} from '../registry';
import type { CustomWorkbenchProps } from '../types';
import { MotionStageTransportBar } from './MotionStageTransportBar';
import {
  MotionApiError,
  MotionInspectorPanel,
  MotionRenderPanel,
  MotionStage,
  MotionTimeline,
  MotionWorkbench,
  ToolchainInstallDialog,
  buildMotionTimelineLanes,
  buildSpatiotemporalCommentAnchor,
  buildStageMovePatchPair,
  buildStageNoteCommentAnchor,
  buildStageTextPatchPair,
  classifyClipEditabilityUi,
  computeNormalizedWaveformPeaks,
  createMotionApiClient,
  deriveThreeVersionRenderModel,
  detectMotionImportFileKind,
  findClipAcrossOutline,
  formatMotionTimecode,
  importMediaWithNativeProbe,
  isStageTargetLocked,
  parseCaptionsToStudioSegments,
  popMotionRedo,
  popMotionUndo,
  pushMotionUndoEntry,
  readElementInlineStyleValue,
  resolveCompositionHtmlFromState,
  resolveCompositionSceneStartSec,
  resolveMotionCommentPins,
  resolveStageTargetAcrossOutline,
  resolveTimingEditIntent,
  stepFrameTime,
  syncOutlineWithMotionLocks,
} from './index';

function renderWithProviders(el: React.ReactElement): string {
  return renderToStaticMarkup(
    React.createElement(I18nProvider, null, React.createElement(TooltipProvider, null, el)),
  );
}

const SAMPLE_LOCKS: MotionLocks = {
  compositions: [],
  elements: ['scene-02:hf-logo'],
  tracks: [3],
};

const SAMPLE_CLIPS: MotionClipOutline[] = [
  {
    clipId: 'c-direct',
    hfId: 'hf-s2-title',
    compositionId: 'scene-02',
    label: 'Scene 2 Headline',
    tagName: 'h1',
    trackIndex: 0,
    startSec: 8,
    durationSec: 3,
    endSec: 11,
    textContent: 'Three Seconds to Signal',
    editability: 'direct',
  },
  {
    clipId: 'c-split',
    hfId: 'hf-shared-a',
    compositionId: 'scene-02',
    label: 'Shared Card A',
    tagName: 'div',
    trackIndex: 1,
    startSec: 8,
    durationSec: 2.5,
    endSec: 10.5,
    editability: 'splittable',
    animationsLeftBehind: ['#shared-a, #shared-b-from-8000'],
  },
  {
    clipId: 'c-script',
    hfId: 'hf-shader-bg',
    compositionId: 'scene-02',
    label: 'Procedural Waveform Canvas',
    tagName: 'canvas',
    trackIndex: 2,
    startSec: 0,
    durationSec: 12,
    endSec: 12,
    editability: 'script-bound',
    editabilityReason: 'Driven by per-frame tl.call() sampler',
  },
  {
    clipId: 'c-locked-logo',
    hfId: 'hf-logo',
    compositionId: 'scene-02',
    label: 'Brand Mark',
    tagName: 'svg',
    trackIndex: 0,
    startSec: 0,
    durationSec: 12,
    endSec: 12,
    editability: 'direct',
  },
  {
    clipId: 'c-audio',
    hfId: 'hf-vo',
    compositionId: 'scene-02',
    label: 'Voiceover Narration',
    tagName: 'audio',
    trackIndex: 3,
    startSec: 0,
    durationSec: 12,
    endSec: 12,
    mediaSrc: 'assets/media/vo-9a12f3.wav',
    editability: 'direct',
  },
];

const SAMPLE_OUTLINE: MotionCompositionOutline[] = [
  {
    compositionId: 'root',
    filePath: 'index.html',
    isRoot: true,
    title: 'Root Composition',
    width: 1920,
    height: 1080,
    fps: 30,
    durationSec: 14,
    trackCount: 2,
    clips: [
      {
        clipId: 'root-intro',
        hfId: 'scene-01',
        compositionId: 'root',
        label: '2s Intro Bumper',
        subCompositionSrc: 'compositions/scene-01.html',
        trackIndex: 0,
        startSec: 0,
        durationSec: 2,
        endSec: 2,
        editability: 'direct',
      },
      {
        clipId: 'root-s2',
        hfId: 'scene-02',
        compositionId: 'root',
        label: 'Scene 2 Feature',
        subCompositionSrc: 'compositions/scene-02.html',
        trackIndex: 0,
        startSec: 2,
        durationSec: 12,
        endSec: 14,
        editability: 'direct',
      },
    ],
  },
  {
    compositionId: 'scene-02',
    filePath: 'compositions/scene-02.html',
    isRoot: false,
    title: 'Scene 2 Feature',
    width: 1920,
    height: 1080,
    fps: 30,
    durationSec: 12,
    trackCount: 4,
    clips: SAMPLE_CLIPS,
  },
];

describe('MotionWorkbench registry, sealed stage, and 4 UI states', () => {
  it('wires MotionWorkbench into registry.ts and ARTIFACT_KIND_VISUALS.motion', () => {
    expect(ARTIFACT_KIND_VISUALS.motion.icon).toBe('lucide:film');
    expect(getWorkbenchComponent('motion')).toBe(MotionWorkbench);
    expect(getCustomWorkbenchComponent('motion')).toBe(MotionWorkbench);
    expect(getWorkbenchDescriptor('motion')).toMatchObject({
      kind: 'motion',
      isRegistered: true,
      Component: MotionWorkbench,
    });
  });

  it('renders <hyperframes-player sandbox-origin="opaque"> with zero src attribute on MotionStage', () => {
    const html = renderWithProviders(
      React.createElement(MotionStage, {
        preparedPreviewHtml: '<!DOCTYPE html><html><body></body></html>',
        runtimeUrl: 'http://127.0.0.1:29315/api/video-motion/runtime/hyperframe.runtime.iife.js',
        compositionId: 'scene-02',
        width: 1920,
        height: 1080,
        fps: 30,
        durationSec: 12,
        currentTimeSec: 8,
        selectedClip: SAMPLE_CLIPS[0]!,
        clips: SAMPLE_CLIPS,
        locked: false,
        busy: false,
        addNoteMode: false,
        onToggleAddNoteMode: () => {},
        onTimeChange: () => {},
        onSelectHfId: () => {},
        onCommitMoveElement: async () => {},
        onCommitInlineText: async () => {},
        onCreateStageNote: async () => {},
      }),
    );

    expect(html).toContain('<hyperframes-player');
    expect(html).toContain('sandbox-origin="opaque"');
    expect(html).not.toMatch(/<hyperframes-player[^>]*\ssrc=/);
    expect(html).not.toContain('allow-same-origin');
    expect(html).toContain('00:08.00 / 00:12.00');
  });

  it('renders MotionWorkbench empty project starter CTA cleanly in SSR', () => {
    const project: ProjectManifest = {
      id: 'proj-motion',
      name: 'Launch Video Project',
      createdAt: '2026-12-29T00:00:00.000Z',
      updatedAt: '2026-12-29T00:00:00.000Z',
      artifacts: [],
    };
    const detail: ArtifactDetail = {
      meta: {
        id: 'teaser-v1',
        title: 'Product Launch Teaser',
        kind: 'motion',
        createdAt: '2026-12-29T00:00:00.000Z',
        updatedAt: '2026-12-29T00:00:00.000Z',
      },
      html: '',
      editModeDefaults: null,
      comments: [],
      locks: { frames: [], elements: [] },
    };
    const props: CustomWorkbenchProps = {
      project,
      detail,
      daemonBaseUrl: 'http://127.0.0.1:29315',
      daemonSessionToken: 'tok-123',
      locked: false,
      onSavePayload: async () => {},
      onInvokeDomainOp: async <T,>() => ({}) as T,
      onToggleItemLock: async () => {},
      onCreateItemComment: async () => {},
    };

    const html = renderWithProviders(React.createElement(MotionWorkbench, props));
    expect(html).toContain('Motion Video Workbench is ready');
    expect(html).toContain('Create Starter Composition');
  });
});

describe('3-Tier Editability UI & Undo/Redo Stack', () => {
  it('classifies Level A (direct), Level B (splittable), Level C (script-bound), and 423 locks honestly', () => {
    const emptyLocks: MotionLocks = { compositions: [], elements: [], tracks: [] };

    // Level A: direct atomic timing edit + inverse undo patch
    const directUi = classifyClipEditabilityUi(SAMPLE_CLIPS[0]!, emptyLocks);
    expect(directUi).toMatchObject({
      tier: 'direct',
      canDragTiming: true,
      requiresSplitPrompt: false,
      isLocked: false,
    });
    const directIntent = resolveTimingEditIntent({
      clip: SAMPLE_CLIPS[0]!,
      nextStartSec: 8.4,
      nextDurationSec: 3,
      locks: emptyLocks,
    });
    expect(directIntent).toEqual({
      kind: 'apply-direct',
      patch: {
        op: 'set-timing',
        compositionId: 'scene-02',
        hfId: 'hf-s2-title',
        startSec: 8.4,
        durationSec: 3,
      },
      inversePatch: {
        op: 'set-timing',
        compositionId: 'scene-02',
        hfId: 'hf-s2-title',
        startSec: 8,
        durationSec: 3,
      },
    });

    // Level B: shared multi-selector tween -> requires explicit split prompt (`splitSharedTween: true`)
    const splitUi = classifyClipEditabilityUi(SAMPLE_CLIPS[1]!, emptyLocks);
    expect(splitUi).toMatchObject({
      tier: 'splittable',
      canDragTiming: true,
      requiresSplitPrompt: true,
    });
    const splitIntent = resolveTimingEditIntent({
      clip: SAMPLE_CLIPS[1]!,
      nextStartSec: 8.4,
      nextDurationSec: 2.5,
      locks: emptyLocks,
    });
    expect(splitIntent.kind).toBe('prompt-split');
    if (splitIntent.kind === 'prompt-split') {
      expect(splitIntent.prompt.splitPatch).toEqual({
        op: 'set-timing',
        compositionId: 'scene-02',
        hfId: 'hf-shared-a',
        startSec: 8.4,
        durationSec: 2.5,
        splitSharedTween: true,
      });
      expect(splitIntent.prompt.animationsLeftBehind).toEqual([
        '#shared-a, #shared-b-from-8000',
      ]);
    }

    // Level C: script-bound -> disables drag handles, prevents fake-success desync
    const scriptUi = classifyClipEditabilityUi(SAMPLE_CLIPS[2]!, emptyLocks);
    expect(scriptUi).toMatchObject({
      tier: 'script-bound',
      canDragTiming: false,
      requiresSplitPrompt: false,
    });
    const scriptIntent = resolveTimingEditIntent({
      clip: SAMPLE_CLIPS[2]!,
      nextStartSec: 1.5,
      nextDurationSec: 10,
      locks: emptyLocks,
    });
    expect(scriptIntent).toMatchObject({
      kind: 'blocked',
      reason: 'script-bound',
    });

    // Multi-layer locks: element lock (`scene-02:hf-logo`) and track lock (`track 3`)
    expect(classifyClipEditabilityUi(SAMPLE_CLIPS[3]!, SAMPLE_LOCKS).isLocked).toBe(true);
    expect(classifyClipEditabilityUi(SAMPLE_CLIPS[4]!, SAMPLE_LOCKS).isLocked).toBe(true);
  });

  it('maintains local Undo / Redo patch stack and frame-accurate stepping', () => {
    expect(stepFrameTime(8.0, 1, 30, 12)).toBeCloseTo(8 + 1 / 30, 3);
    expect(stepFrameTime(8.0, -10, 30, 12)).toBeCloseTo(8 - 10 / 30, 3);
    expect(formatMotionTimecode(8.5, 30)).toBe('00:08.15');

    let stack = pushMotionUndoEntry(
      { past: [], future: [] },
      {
        label: 'Shift title',
        forwardPatches: [{ op: 'set-timing', compositionId: 'scene-02', hfId: 'hf-s2-title', startSec: 8.4 }],
        inversePatches: [{ op: 'set-timing', compositionId: 'scene-02', hfId: 'hf-s2-title', startSec: 8.0 }],
      },
    );
    const undone = popMotionUndo(stack);
    expect(undone.entry?.label).toBe('Shift title');
    stack = undone.nextStack;
    expect(stack.past).toHaveLength(0);
    expect(stack.future).toHaveLength(1);

    const redone = popMotionRedo(stack);
    expect(redone.entry?.label).toBe('Shift title');
    expect(redone.nextStack.past).toHaveLength(1);
  });
});

describe('Spatiotemporal Comment Pins & Studio Timeline/Caption Models', () => {
  it('resolves all 3 spatiotemporal anchor states (resolved-live +2s shift, element-missing, scene-orphaned)', () => {
    // Before the +2.0s intro was inserted, `scene-02` sat at `sceneStartSec = 0` and
    // `SAMPLE_CLIPS[0]` (`startSec = 8`) was commented right at `currentTimeSec = 8.0s`
    // (`anchorBaseSec = 0 + 8 = 8`, `localOffsetSec = 0`).
    const liveAnchor = buildSpatiotemporalCommentAnchor({
      xRatio: 0.5,
      yRatio: 0.3,
      compositionId: 'scene-02',
      compositionSrc: 'compositions/scene-02.html',
      clip: SAMPLE_CLIPS[0]!,
      currentTimeSec: 8.0,
      sceneStartSec: 0,
    });
    expect(liveAnchor.motion?.localOffsetSec).toBe(0);

    const comments: CommentItem[] = [
      {
        id: 'cmt-live',
        artifactId: 'teaser-v1',
        body: 'Make this headline punchier',
        status: 'open',
        createdAt: '2026-12-29T00:00:00Z',
        updatedAt: '2026-12-29T00:00:00Z',
        anchor: liveAnchor,
      },
      {
        id: 'cmt-missing-el',
        artifactId: 'teaser-v1',
        body: 'Bring back the subtitle badge',
        status: 'open',
        createdAt: '2026-12-29T00:00:00Z',
        updatedAt: '2026-12-29T00:00:00Z',
        anchor: {
          kind: 'motion',
          xRatio: 0.4,
          yRatio: 0.6,
          motion: {
            compositionId: 'scene-02',
            compositionSrc: 'compositions/scene-02.html',
            hfId: 'hf-deleted-subtitle',
            createdGlobalTimeSec: 6.0,
            localOffsetSec: 6.0,
            targetLabelSnapshot: '标题《三秒筛出核心资产》',
          },
        },
      },
      {
        id: 'cmt-orphaned-scene',
        artifactId: 'teaser-v1',
        body: 'Trim old outro',
        status: 'open',
        createdAt: '2026-12-29T00:00:00Z',
        updatedAt: '2026-12-29T00:00:00Z',
        anchor: {
          kind: 'motion',
          xRatio: 0.5,
          yRatio: 0.5,
          motion: {
            compositionId: 'scene-99-removed',
            createdGlobalTimeSec: 11.5,
            localOffsetSec: 1.5,
            targetLabelSnapshot: 'Deleted Outro Scene',
          },
        },
      },
    ];

    // Note: in SAMPLE_OUTLINE, `scene-02` now starts at `2.0s` (after a 2s intro was inserted),
    // so an `8.0s` local offset inside `scene-02` shifts dynamically to `10.0s`!
    const pins = resolveMotionCommentPins({
      comments,
      resolvedComments: [],
      outline: SAMPLE_OUTLINE,
    });

    const livePin = pins.find((p) => p.commentId === 'cmt-live');
    const missingPin = pins.find((p) => p.commentId === 'cmt-missing-el');
    const orphanPin = pins.find((p) => p.commentId === 'cmt-orphaned-scene');

    expect(livePin).toMatchObject({
      resolutionStatus: 'resolved-live',
      pinTimeSec: 10,
      driftSec: 2,
      badgeTone: 'live',
    });
    expect(missingPin).toMatchObject({
      resolutionStatus: 'element-missing',
      pinTimeSec: 8,
      displayLabel: '标题《三秒筛出核心资产》',
      badgeTone: 'warning',
    });
    expect(orphanPin).toMatchObject({
      resolutionStatus: 'scene-orphaned',
      pinTimeSec: 11.5,
      badgeTone: 'orphan',
    });

    // Render MotionTimeline + MotionInspectorPanel notes view to confirm all 3 pin badges & Level B/C pills render
    const lanes = buildMotionTimelineLanes({
      composition: SAMPLE_OUTLINE[1]!,
      locks: SAMPLE_LOCKS,
    });
    const timelineHtml = renderWithProviders(
      React.createElement(MotionTimeline, {
        lanes,
        captionSegments: [
          { id: 'g0', groupId: 'g0', text: 'Ship faster with vibit', startSec: 0.5, endSec: 2.4 },
        ],
        pins,
        waveformsBySrc: { 'assets/media/vo-9a12f3.wav': [0.2, 0.8, 1.0, 0.4] },
        durationSec: 14,
        fps: 30,
        currentTimeSec: 10,
        selectedHfId: 'hf-s2-title',
        motionLocks: SAMPLE_LOCKS,
        artifactLocked: false,
        busy: false,
        onSeek: () => {},
        onSelectClip: () => {},
        onToggleTrackLock: async () => {},
        onApplyTimingPatch: async () => {},
        onSendTimingNoteToAgent: async () => {},
        onImportCaptionsFile: async () => {},
        onUpdateCaptionSegment: async () => {},
      }),
    );

    expect(timelineHtml).toContain('data-motion-pin-status="resolved-live"');
    expect(timelineHtml).toContain('data-motion-pin-status="element-missing"');
    expect(timelineHtml).toContain('data-motion-pin-status="scene-orphaned"');
    expect(timelineHtml).toContain('Shared Tween');
    expect(timelineHtml).toContain('Script');
    expect(timelineHtml).toContain('Ship faster with vibit');

    const notesHtml = renderWithProviders(
      React.createElement(MotionInspectorPanel, {
        activeTab: 'notes',
        composition: SAMPLE_OUTLINE[1]!,
        selectedClip: SAMPLE_CLIPS[0]!,
        motionLocks: SAMPLE_LOCKS,
        artifactLocked: false,
        brandOutdated: true,
        brandDiffPreview: null,
        pins,
        currentTimeSec: 10,
        fps: 30,
        busy: false,
        onApplyPatch: async () => {},
        onUpdateMotionLocks: async () => {},
        onPreviewBrandSync: async () => {},
        onApplyBrandSync: async () => {},
        onSeek: () => {},
        onAddNoteAtPlayhead: async () => {},
      }),
    );
    expect(notesHtml).toContain('标题《三秒筛出核心资产》');
  });

  it('maintains 1:1 round-trip parity with Daemon sceneBaseSec + clip.startSec + localOffsetSec math', () => {
    const subClip: MotionClipOutline = {
      clipId: 'c-sub-headline',
      hfId: 'hf-sub-headline',
      compositionId: 'scene-02',
      label: 'Mounted Sub-Scene Headline',
      tagName: 'h2',
      trackIndex: 0,
      startSec: 1.0,
      durationSec: 4.0,
      endSec: 5.0,
      editability: 'direct',
    };

    const outlineBeforeShift: MotionCompositionOutline[] = [
      {
        compositionId: 'root',
        filePath: 'index.html',
        isRoot: true,
        width: 1920,
        height: 1080,
        fps: 30,
        durationSec: 12,
        trackCount: 1,
        clips: [
          {
            clipId: 'mount-s2',
            hfId: 'scene-02',
            compositionId: 'root',
            label: 'Scene 02',
            subCompositionSrc: 'compositions/scene-02.html',
            trackIndex: 0,
            startSec: 5.0,
            durationSec: 7.0,
            endSec: 12.0,
            editability: 'direct',
          },
        ],
      },
      {
        compositionId: 'scene-02',
        filePath: 'compositions/scene-02.html',
        isRoot: false,
        width: 1920,
        height: 1080,
        fps: 30,
        durationSec: 7,
        trackCount: 1,
        clips: [subClip],
      },
    ];

    const sceneStartSec = resolveCompositionSceneStartSec(outlineBeforeShift, 'scene-02');
    expect(sceneStartSec).toBe(5.0);
    expect(resolveCompositionSceneStartSec(outlineBeforeShift, 'root')).toBe(0);

    // Pin note at global 8.0s on `subClip` (`startSec = 1.0` inside `scene-02` mounted at `5.0s`):
    // `anchorBaseSec = 5.0 + 1.0 = 6.0`, so `localOffsetSec` MUST be `2.0` (NOT `3.0` or `8.0`!)
    const anchor = buildSpatiotemporalCommentAnchor({
      xRatio: 0.4,
      yRatio: 0.25,
      compositionId: 'scene-02',
      compositionSrc: 'compositions/scene-02.html',
      clip: subClip,
      currentTimeSec: 8.0,
      sceneStartSec,
    });
    expect(anchor.motion).toMatchObject({
      compositionId: 'scene-02',
      hfId: 'hf-sub-headline',
      createdGlobalTimeSec: 8.0,
      localOffsetSec: 2.0,
    });

    const comment: CommentItem = {
      id: 'cmt-sub-parity',
      artifactId: 'teaser-v1',
      body: 'Tighten kerning on sub-scene headline',
      status: 'open',
      createdAt: '2026-12-29T00:00:00Z',
      updatedAt: '2026-12-29T00:00:00Z',
      anchor,
    };

    // Unchanged reload: `5.0 + 1.0 + 2.0 === 8.0s` (zero spurious shift!)
    const [pinUnchanged] = resolveMotionCommentPins({
      comments: [comment],
      resolvedComments: [],
      outline: outlineBeforeShift,
    });
    expect(pinUnchanged).toMatchObject({
      resolutionStatus: 'resolved-live',
      effectiveGlobalTimeSec: 8.0,
      pinTimeSec: 8.0,
      driftSec: 0,
    });

    // After +2.0s intro shift (`sceneBaseSec = 7.0`) and +0.4s clip retime (`clip.startSec = 1.4`):
    // `effectiveGlobalTimeSec = 7.0 + 1.4 + 2.0 === 10.4s` (`driftSec = +2.4s`)
    const outlineAfterShift: MotionCompositionOutline[] = [
      {
        ...outlineBeforeShift[0]!,
        durationSec: 14,
        clips: [{ ...outlineBeforeShift[0]!.clips[0]!, startSec: 7.0, endSec: 14.0 }],
      },
      {
        ...outlineBeforeShift[1]!,
        clips: [{ ...subClip, startSec: 1.4, endSec: 5.4 }],
      },
    ];
    const [pinShifted] = resolveMotionCommentPins({
      comments: [comment],
      resolvedComments: [],
      outline: outlineAfterShift,
    });
    expect(pinShifted).toMatchObject({
      resolutionStatus: 'resolved-live',
      effectiveGlobalTimeSec: 10.4,
      pinTimeSec: 10.4,
      driftSec: 2.4,
    });
  });

  it('parses .srt and .vtt captions through @hyperframes/studio/captions-model', () => {
    const srt = `1
00:00:00,400 --> 00:00:02,100
Meet vibit Motion Studio.

2
00:00:02,300 --> 00:00:04,800
Frame-accurate HTML video.`;

    const parsed = parseCaptionsToStudioSegments({
      rawText: srt,
      format: 'srt',
      width: 1920,
      height: 1080,
      durationSec: 6,
    });
    expect(parsed.segments).toHaveLength(2);
    expect(parsed.segments[0]).toMatchObject({
      text: 'Meet vibit Motion Studio.',
      startSec: 0.4,
      endSec: 2.1,
    });
    expect(parsed.generatedHtml).toContain('data-composition-id="captions"');
  });
});

describe('Zero-FFmpeg Native Media Probe & 3-Version Render Model', () => {
  it('computes deterministic 120-bucket normalized peaks and executes save_client_probe without FFmpeg', async () => {
    expect(detectMotionImportFileKind('demo.mp4')).toEqual({ kind: 'video' });
    expect(detectMotionImportFileKind('voiceover.wav')).toEqual({ kind: 'audio' });
    expect(detectMotionImportFileKind('subtitles.vtt')).toEqual({
      kind: 'captions',
      captionFormat: 'vtt',
    });

    const pcm = new Float32Array(2400);
    for (let i = 0; i < pcm.length; i += 1) {
      pcm[i] = i < 1200 ? Math.sin(i * 0.05) * 0.5 : Math.sin(i * 0.05) * 1.0;
    }
    const peaks = computeNormalizedWaveformPeaks([pcm], 120);
    expect(peaks).toHaveLength(120);
    expect(Math.max(...peaks)).toBe(1);
    expect(Math.max(...peaks.slice(0, 50))).toBeLessThanOrEqual(0.51);
    expect(computeNormalizedWaveformPeaks([new Float32Array(240)], 12)).toEqual(
      new Array(12).fill(0),
    );

    const uploadCalls: Array<{ url: string; method?: string; body: unknown }> = [];
    const mediaCalls: unknown[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/media/upload?')) {
        uploadCalls.push({ url, method: init?.method, body: init?.body });
        return new Response(
          JSON.stringify({ ok: true, assetRelPath: 'assets/media/demo-7f3a9c.mp4' }),
          { status: 200 },
        );
      }
      if (url.endsWith('/media')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { action: string };
        mediaCalls.push(body);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    const client = createMotionApiClient({
      baseUrl: 'http://127.0.0.1:29315',
      sessionToken: 'tok-abc',
      projectId: 'p1',
      artifactId: 'a1',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const fakeFile = new File([new Uint8Array([1, 2, 3, 4])], 'demo.mp4', {
      type: 'video/mp4',
    });

    const outcome = await importMediaWithNativeProbe({
      file: fakeFile,
      apiClient: client,
      probeOverride: async () => ({
        supportedByChromium: true,
        mediaKind: 'video',
        durationSec: 7.5,
        width: 1920,
        height: 1080,
        peaks,
        requiresTierBTranscode: false,
      }),
    });

    expect(outcome.savedClientProbe).toBe(true);
    expect(outcome.assetRelPath).toBe('assets/media/demo-7f3a9c.mp4');
    expect(uploadCalls).toHaveLength(1);
    expect(uploadCalls[0]?.method).toBe('POST');
    expect(uploadCalls[0]?.url).toContain(
      '/api/projects/p1/artifacts/a1/video-motion/media/upload?fileName=demo.mp4&mediaKind=video&insertTrack=false',
    );
    expect(uploadCalls[0]?.body).toBe(fakeFile);
    expect(mediaCalls).toHaveLength(1);
    expect(mediaCalls[0]).toMatchObject({
      action: 'save_client_probe',
      assetRelPath: 'assets/media/demo-7f3a9c.mp4',
      durationSec: 7.5,
      width: 1920,
      height: 1080,
    });
  });

  it('models 3 distinct versions (Working Source, Active Snapshot, Last Succeeded + Releases) and handles 428 RUNTIME_NOT_INSTALLED', async () => {
    const activeJob: MotionRenderJob = {
      jobId: 'job-rev6',
      projectId: 'p1',
      artifactId: 'a1',
      revision: 6,
      format: 'mp4',
      quality: 'standard',
      fps: 30,
      width: 1920,
      height: 1080,
      status: 'rendering',
      progressRatio: 0.45,
      renderedFrames: 81,
      totalFrames: 180,
      createdAt: '2026-12-29T01:00:00Z',
      updatedAt: '2026-12-29T01:00:10Z',
    };
    const succeededJob: MotionRenderJob = {
      jobId: 'job-rev4',
      projectId: 'p1',
      artifactId: 'a1',
      revision: 4,
      format: 'webm-alpha',
      quality: 'high',
      fps: 30,
      width: 1920,
      height: 1080,
      status: 'completed',
      progressRatio: 1,
      outputRelPath: 'renders/teaser_rev4_alpha.webm',
      outputBytes: 1_572_864,
      createdAt: '2026-12-29T00:30:00Z',
      updatedAt: '2026-12-29T00:31:00Z',
    };
    const releases: MotionReleaseSnapshot[] = [
      {
        releaseId: 'rel-v1-blue',
        label: 'v1-blue-brand',
        revision: 4,
        sourceRenderJobId: 'job-rev4',
        format: 'webm-alpha',
        createdAt: '2026-12-29T00:32:00Z',
        sizeBytes: 1_572_864,
      },
    ];

    const model = deriveThreeVersionRenderModel({
      revision: 7,
      activeRenderJob: activeJob,
      lastSucceededRender: succeededJob,
      releases,
    });

    expect(model.workingSource).toEqual({ revision: 7, hasUnrenderedChanges: true });
    expect(model.activeSnapshot).toMatchObject({
      canCancel: true,
      sourceDivergedSinceStart: true,
    });
    expect(model.activeSnapshot?.job.revision).toBe(6);
    expect(model.lastSucceeded).toMatchObject({
      isPinnedAsRelease: true,
    });
    expect(model.lastSucceeded?.job.revision).toBe(4);

    const renderPanelHtml = renderWithProviders(
      React.createElement(MotionRenderPanel, {
        renderModel: model,
        compositions: SAMPLE_OUTLINE,
        activeCompositionId: 'root',
        width: 1920,
        height: 1080,
        defaultFps: 30,
        inspectResult: null,
        locked: false,
        busy: false,
        getPreviewAssetUrl: (rel) => `http://127.0.0.1:29315/preview/${rel}`,
        onInspect: async () => {},
        onStartRender: async () => {},
        onCancelRender: async () => {},
        onPinRelease: async () => {},
        onRestoreRelease: async () => {},
      }),
    );

    expect(renderPanelHtml).toContain('rev #7');
    expect(renderPanelHtml).toContain('rev #6');
    expect(renderPanelHtml).toContain('81/180f');
    expect(renderPanelHtml).toContain('rev #4');
    expect(renderPanelHtml).toContain('v1-blue-brand');

    // Verify 428 RUNTIME_NOT_INSTALLED surfaces MotionApiError.isRuntimeNotInstalled & ToolchainInstallDialog renders
    const client428 = createMotionApiClient({
      baseUrl: 'http://127.0.0.1:29315',
      sessionToken: 'tok-abc',
      projectId: 'p1',
      artifactId: 'a1',
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            error: 'Motion render runtime not installed',
            code: 'RUNTIME_NOT_INSTALLED',
          }),
          { status: 428 },
        )) as unknown as typeof fetch,
    });

    await expect(
      client428.manageMotionRenders({
        action: 'start',
        format: 'mp4',
        quality: 'standard',
        fps: 30,
      }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof MotionApiError && err.isRuntimeNotInstalled,
    );

    const dialogHtml = renderWithProviders(
      React.createElement(ToolchainInstallDialog, {
        open: true,
        status: null,
        installing: false,
        error: null,
        onClose: () => {},
        onInstall: async () => {},
      }),
    );
    expect(dialogHtml).toContain('ae-no-drag');
    expect(dialogHtml).toContain('fixed inset-0');
    expect(dialogHtml).toContain('Download &amp; Verify Toolchain');
  });

  it('parses Daemon transcript.json { cues: [{ startSec, endSec, text }] } and splits distinct overlay trackIndex lanes without horizontal overlap', () => {
    const daemonTranscriptJson = JSON.stringify({
      schemaVersion: 1,
      format: 'srt',
      updatedAt: '2026-12-29T00:00:00.000Z',
      cues: [
        { id: 'cue-1', startSec: 0.3, endSec: 4.1, text: 'First caption sentence' },
        { id: 'cue-2', startSec: 4.25, endSec: 8.4, text: 'Second caption sentence' },
      ],
    });
    const parsedCaptions = parseCaptionsToStudioSegments({
      rawText: daemonTranscriptJson,
      format: 'json',
      width: 1920,
      height: 1080,
      durationSec: 12,
    });
    expect(parsedCaptions.segments).toHaveLength(2);
    expect(parsedCaptions.segments[0]?.text).toBe('First caption sentence');
    expect(parsedCaptions.segments[1]?.startSec).toBe(4.25);

    const multiTrackLanes = buildMotionTimelineLanes({
      composition: {
        compositionId: 'root',
        filePath: 'index.html',
        isRoot: true,
        width: 1920,
        height: 1080,
        fps: 30,
        durationSec: 12,
        trackCount: 4,
        clips: [
          {
            clipId: 'kicker',
            hfId: 'kicker',
            compositionId: 'root',
            label: 'Kicker',
            tagName: 'div',
            trackIndex: 2,
            startSec: 0,
            durationSec: 6,
            endSec: 6,
            editability: 'direct',
          },
          {
            clipId: 'headline',
            hfId: 'headline',
            compositionId: 'root',
            label: 'Headline',
            tagName: 'h1',
            trackIndex: 3,
            startSec: 0,
            durationSec: 8,
            endSec: 8,
            editability: 'direct',
          },
        ],
      },
      locks: { compositions: [], elements: [], tracks: [2] },
    });

    const overlayLanes = multiTrackLanes.filter((l) => l.kind === 'overlays');
    expect(overlayLanes).toHaveLength(2);
    expect(overlayLanes[0]?.id).toBe('lane-overlays');
    expect(overlayLanes[0]?.trackIndex).toBe(2);
    expect(overlayLanes[0]?.locked).toBe(true);
    expect(overlayLanes[1]?.id).toBe('lane-overlays-3');
    expect(overlayLanes[1]?.trackIndex).toBe(3);
    expect(overlayLanes[1]?.locked).toBe(false);
  });
});

describe('P1-3 Root Stage Sub-Composition Picking, Inline Text Edit & 6 Associated Operations', () => {
  const DEFAULT_6S_STARTER_OUTLINE: MotionCompositionOutline[] = [
    {
      compositionId: 'root',
      filePath: 'index.html',
      isRoot: true,
      title: 'Vibit Test',
      width: 1920,
      height: 1080,
      fps: 30,
      durationSec: 6,
      trackCount: 1,
      clips: [
        {
          clipId: 'clip-scene-01',
          hfId: 'clip-scene-01',
          compositionId: 'root',
          label: 'compositions/scene-01-intro.html',
          tagName: 'div',
          trackIndex: 0,
          startSec: 0,
          durationSec: 6,
          endSec: 6,
          subCompositionSrc: 'compositions/scene-01-intro.html',
          editability: 'direct',
        },
      ],
    },
    {
      compositionId: 'scene-01-intro',
      filePath: 'compositions/scene-01-intro.html',
      isRoot: false,
      width: 1920,
      height: 1080,
      fps: 30,
      durationSec: 6,
      trackCount: 3,
      clips: [
        {
          clipId: 's1-eyebrow',
          hfId: 's1-eyebrow',
          compositionId: 'scene-01-intro',
          label: 'VIBIT MOTION',
          tagName: 'span',
          trackIndex: 0,
          startSec: 0,
          durationSec: 6,
          endSec: 6,
          textContent: 'VIBIT MOTION',
          editability: 'direct',
        },
        {
          clipId: 's1-title',
          hfId: 's1-title',
          compositionId: 'scene-01-intro',
          label: 'Vibit Test',
          tagName: 'h1',
          trackIndex: 1,
          startSec: 0.2,
          durationSec: 5.8,
          endSec: 6,
          textContent: 'Vibit Test',
          editability: 'direct',
        },
        {
          clipId: 's1-subtitle',
          hfId: 's1-subtitle',
          compositionId: 'scene-01-intro',
          label: 'Ready for frame-accurate timeline editing and visual',
          tagName: 'p',
          trackIndex: 2,
          startSec: 0.5,
          durationSec: 5.5,
          endSec: 6,
          textContent: 'Ready for frame-accurate timeline editing and visual choreography.',
          editability: 'direct',
        },
      ],
    },
  ];

  it('resolves "clip-scene-01/s1-title", "scene-01-intro/s1-title", and "s1-title" from Root to owning "scene-01-intro"', () => {
    for (const rawHitId of [
      'clip-scene-01/s1-title',
      'scene-01-intro/s1-title',
      's1-title',
    ]) {
      const resolved = resolveStageTargetAcrossOutline({
        rawHitId,
        activeCompositionId: 'root',
        outline: DEFAULT_6S_STARTER_OUTLINE,
        currentTimeSec: 1.4,
      });
      expect(resolved).not.toBeNull();
      expect(resolved).toMatchObject({
        owningCompositionId: 'scene-01-intro',
        owningFilePath: 'compositions/scene-01-intro.html',
        sceneStartSec: 0,
        previewSelectId: rawHitId,
      });
      expect(resolved?.clip.hfId).toBe('s1-title');
      expect(resolved?.clip.compositionId).toBe('scene-01-intro');
      expect(resolved?.clip.textContent).toBe('Vibit Test');
    }

    // Non-editable layout container divs inside the sub-composition return null rather than opening a broken editor
    expect(
      resolveStageTargetAcrossOutline({
        rawHitId: 's1-content',
        activeCompositionId: 'root',
        outline: DEFAULT_6S_STARTER_OUTLINE,
        currentTimeSec: 1.4,
      }),
    ).toBeNull();

    // Unambiguous vs disambiguated multi-scene findClipAcrossOutline
    const foundByUnambiguous = findClipAcrossOutline({
      outline: DEFAULT_6S_STARTER_OUTLINE,
      hfId: 's1-title',
    });
    expect(foundByUnambiguous?.owningComposition.compositionId).toBe('scene-01-intro');
    expect(foundByUnambiguous?.clip.textContent).toBe('Vibit Test');

    const duplicateOutline: MotionCompositionOutline[] = [
      {
        ...DEFAULT_6S_STARTER_OUTLINE[0]!,
        durationSec: 12,
        clips: [
          { ...DEFAULT_6S_STARTER_OUTLINE[0]!.clips[0]!, startSec: 0, durationSec: 6, endSec: 6 },
          {
            clipId: 'clip-scene-02',
            hfId: 'clip-scene-02',
            compositionId: 'root',
            label: 'Scene 2',
            subCompositionSrc: 'compositions/scene-02-outro.html',
            trackIndex: 0,
            startSec: 6,
            durationSec: 6,
            endSec: 12,
            editability: 'direct',
          },
        ],
      },
      {
        ...DEFAULT_6S_STARTER_OUTLINE[1]!,
        clips: [
          {
            clipId: 'shared-title',
            hfId: 'shared-title',
            compositionId: 'scene-01-intro',
            label: 'Intro Shared Title',
            tagName: 'h1',
            trackIndex: 0,
            startSec: 0,
            durationSec: 6,
            endSec: 6,
            textContent: 'Intro Shared Title',
            editability: 'direct',
          },
        ],
      },
      {
        compositionId: 'scene-02-outro',
        filePath: 'compositions/scene-02-outro.html',
        isRoot: false,
        width: 1920,
        height: 1080,
        fps: 30,
        durationSec: 6,
        trackCount: 1,
        clips: [
          {
            clipId: 'shared-title',
            hfId: 'shared-title',
            compositionId: 'scene-02-outro',
            label: 'Outro Shared Title',
            tagName: 'h1',
            trackIndex: 0,
            startSec: 0,
            durationSec: 6,
            endSec: 6,
            textContent: 'Outro Shared Title',
            editability: 'direct',
          },
        ],
      },
    ];

    expect(findClipAcrossOutline({ outline: duplicateOutline, hfId: 'shared-title' })).toBeNull();
    expect(
      findClipAcrossOutline({
        outline: duplicateOutline,
        compositionId: 'scene-02-outro',
        hfId: 'shared-title',
      })?.clip.textContent,
    ).toBe('Outro Shared Title');
    expect(
      resolveStageTargetAcrossOutline({
        rawHitId: 'shared-title',
        activeCompositionId: 'root',
        outline: duplicateOutline,
        currentTimeSec: 8.2,
      }),
    ).toMatchObject({
      owningCompositionId: 'scene-02-outro',
      sceneStartSec: 6,
    });
  });

  it('pre-populates "Vibit Test" in inline editor and targets "scene-01-intro" across text edit, drag move, style, lock, Undo/Redo, and stage note', () => {
    const resolved = resolveStageTargetAcrossOutline({
      rawHitId: 'clip-scene-01/s1-title',
      activeCompositionId: 'root',
      outline: DEFAULT_6S_STARTER_OUTLINE,
      currentTimeSec: 1.4,
    })!;
    const prefilledText = resolved.clip.textContent ?? resolved.clip.label ?? '';
    expect(prefilledText).toBe('Vibit Test');

    // (a) Inline stage editor SSR renders pre-populated "Vibit Test" inside FloatingDismissLayer
    const transportHtml = renderWithProviders(
      React.createElement(MotionStageTransportBar, {
        isPlaying: false,
        currentTimeSec: 1.4,
        safeDuration: 6,
        fps: 30,
        safeWidth: 1920,
        safeHeight: 1080,
        playbackRate: 1,
        muted: false,
        volume: 1,
        checkerboard: false,
        showSafeArea: false,
        addNoteMode: false,
        locked: false,
        busy: false,
        inlineEditor: {
          hfId: resolved.clip.hfId,
          compositionId: resolved.owningCompositionId,
          text: prefilledText,
          clientX: 480,
          clientY: 320,
        },
        noteComposer: null,
        onTogglePlayPause: () => {},
        onSeekTo: () => {},
        onChangePlaybackRate: () => {},
        onToggleMute: () => {},
        onChangeVolume: () => {},
        onToggleCheckerboard: () => {},
        onToggleSafeArea: () => {},
        onToggleAddNoteMode: () => {},
        onChangeInlineEditor: () => {},
        onCommitInlineText: async () => {},
        onChangeNoteComposer: () => {},
        onSubmitStageNote: () => {},
      }),
    );
    expect(transportHtml).toContain('Vibit Test</textarea>');
    expect(transportHtml).toContain('ae-no-drag');

    // Commit inline text -> forward & inverse set-text both target "scene-01-intro" with real previous text "Vibit Test"
    const textPair = buildStageTextPatchPair({
      rawTargetId: 'clip-scene-01/s1-title',
      nextText: 'New Title',
      activeCompositionId: 'root',
      outline: DEFAULT_6S_STARTER_OUTLINE,
      currentTimeSec: 1.4,
    });
    expect(textPair.forwardPatch).toEqual({
      op: 'set-text',
      compositionId: 'scene-01-intro',
      hfId: 's1-title',
      text: 'New Title',
    });
    expect(textPair.inversePatch).toEqual({
      op: 'set-text',
      compositionId: 'scene-01-intro',
      hfId: 's1-title',
      text: 'Vibit Test',
    });

    // (b) Stage drag move -> targets "scene-01-intro" and records accurate previous translate style in Undo
    const initialSceneHtml =
      '<template><div id="scene-01-root" data-composition-id="scene-01-intro"><h1 id="s1-title" data-hf-id="s1-title">Vibit Test</h1></div></template>';
    const move1 = buildStageMovePatchPair({
      rawTargetId: 'clip-scene-01/s1-title',
      dx: 48,
      dy: -24,
      activeCompositionId: 'root',
      outline: DEFAULT_6S_STARTER_OUTLINE,
      currentTimeSec: 1.4,
      previousHtml: initialSceneHtml,
    });
    expect(move1.forwardPatch).toEqual({
      op: 'set-style',
      compositionId: 'scene-01-intro',
      hfId: 's1-title',
      styles: { translate: '48px -24px' },
    });
    expect(move1.inversePatch).toEqual({
      op: 'set-style',
      compositionId: 'scene-01-intro',
      hfId: 's1-title',
      styles: { translate: null },
    });

    const movedSceneHtml =
      '<template><div id="scene-01-root" data-composition-id="scene-01-intro"><h1 style="translate: 48px -24px; color: #ff5500" id="s1-title" data-hf-id="s1-title">Vibit Test</h1></div></template>';
    expect(readElementInlineStyleValue(movedSceneHtml, 's1-title', 'translate')).toBe('48px -24px');
    expect(
      resolveCompositionHtmlFromState(
        {
          html: '<div>root</div>',
          compositionHtmlMap: { 'scene-01-intro': movedSceneHtml },
        } as unknown as { html?: string; preparedPreviewHtml?: string },
        'scene-01-intro',
        'root',
      ),
    ).toBe(movedSceneHtml);

    const move2 = buildStageMovePatchPair({
      rawTargetId: 's1-title',
      dx: 12,
      dy: 14,
      activeCompositionId: 'root',
      outline: DEFAULT_6S_STARTER_OUTLINE,
      currentTimeSec: 1.4,
      previousHtml: movedSceneHtml,
    });
    expect(move2.forwardPatch).toEqual({
      op: 'set-style',
      compositionId: 'scene-01-intro',
      hfId: 's1-title',
      styles: { translate: '60px -10px' },
    });
    expect(move2.inversePatch).toEqual({
      op: 'set-style',
      compositionId: 'scene-01-intro',
      hfId: 's1-title',
      styles: { translate: '48px -24px' },
    });

    // (c) & (e) Inspector from Root displays "scene-01-intro · #s1-title" and respects "scene-01-intro:s1-title" & owningComposition locks
    const inspectorFromRootHtml = renderWithProviders(
      React.createElement(MotionInspectorPanel, {
        activeTab: 'inspector',
        composition: DEFAULT_6S_STARTER_OUTLINE[0]!,
        outline: DEFAULT_6S_STARTER_OUTLINE,
        selectedClip: resolved.clip,
        selectedClipHtml: movedSceneHtml,
        motionLocks: { compositions: [], elements: [], tracks: [] },
        artifactLocked: false,
        brandDiffPreview: null,
        pins: [],
        currentTimeSec: 1.4,
        fps: 30,
        busy: false,
        onApplyPatch: async () => {},
        onUpdateMotionLocks: async () => {},
        onPreviewBrandSync: async () => {},
        onApplyBrandSync: async () => {},
        onSeek: () => {},
        onAddNoteAtPlayhead: async () => {},
      }),
    );
    expect(inspectorFromRootHtml).toContain('scene-01-intro · #s1-title');
    expect(inspectorFromRootHtml).toContain('value="Vibit Test"');
    expect(inspectorFromRootHtml).toContain('value="#ff5500"');

    const elementLocks: MotionLocks = {
      compositions: [],
      elements: ['scene-01-intro:s1-title'],
      tracks: [],
    };
    expect(
      isStageTargetLocked({
        clip: resolved.clip,
        owningCompositionId: resolved.owningCompositionId,
        owningFilePath: resolved.owningFilePath,
        outline: DEFAULT_6S_STARTER_OUTLINE,
        locks: elementLocks,
      }),
    ).toBe(true);

    const subCompLocks: MotionLocks = {
      compositions: ['scene-01-intro'],
      elements: [],
      tracks: [],
    };
    expect(
      isStageTargetLocked({
        clip: resolved.clip,
        owningCompositionId: resolved.owningCompositionId,
        owningFilePath: resolved.owningFilePath,
        outline: DEFAULT_6S_STARTER_OUTLINE,
        locks: subCompLocks,
      }),
    ).toBe(true);

    const lockedSynced = syncOutlineWithMotionLocks(DEFAULT_6S_STARTER_OUTLINE, elementLocks);
    expect(lockedSynced[1]?.clips.find((c) => c.hfId === 's1-title')?.locked).toBe(true);
    const unlockedSynced = syncOutlineWithMotionLocks(lockedSynced, {
      compositions: [],
      elements: [],
      tracks: [],
    });
    expect(unlockedSynced[1]?.clips.find((c) => c.hfId === 's1-title')?.locked).toBe(false);

    // (f) Stage spatiotemporal comment from Root at 1.4s targets "scene-01-intro" & "compositions/scene-01-intro.html"
    const stageNoteAnchor = buildStageNoteCommentAnchor({
      xRatio: 0.42,
      yRatio: 0.36,
      hfId: 'clip-scene-01/s1-title',
      timeSec: 1.4,
      activeCompositionId: 'root',
      outline: DEFAULT_6S_STARTER_OUTLINE,
    });
    expect(stageNoteAnchor).toMatchObject({
      kind: 'motion',
      itemKey: 'scene-01-intro:s1-title',
      label: 'Vibit Test',
      motion: {
        compositionId: 'scene-01-intro',
        compositionSrc: 'compositions/scene-01-intro.html',
        clipId: 's1-title',
        hfId: 's1-title',
        trackIndex: 1,
        createdGlobalTimeSec: 1.4,
        localOffsetSec: 1.2,
      },
    });
    const [resolvedPin] = resolveMotionCommentPins({
      comments: [
        {
          id: 'cmt-root-s1-title',
          artifactId: 'demo',
          body: 'Make hero title bolder',
          status: 'open',
          createdAt: '2026-12-29T00:00:00Z',
          updatedAt: '2026-12-29T00:00:00Z',
          anchor: stageNoteAnchor,
        },
      ],
      resolvedComments: [],
      outline: DEFAULT_6S_STARTER_OUTLINE,
    });
    expect(resolvedPin).toMatchObject({
      resolutionStatus: 'resolved-live',
      compositionId: 'scene-01-intro',
      hfId: 's1-title',
      pinTimeSec: 1.4,
      driftSec: 0,
    });
  });

  it('executes end-to-end Root stage text edit, drag move, style edit, lock guard, Undo/Redo, and reopen against real Daemon starter files in tmpdir', async () => {
    const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'vibit-p1-3-stage-'));
    try {
      await createProject({ id: 'proj-p1-3', name: 'P1-3 Stage Verification' }, tmpHome);
      await upsertMotionArtifact({
        projectId: 'proj-p1-3',
        artifactId: 'demo',
        input: { title: 'Vibit Test' },
        driver: {
          inspectProject: async () => ({
            ok: true,
            revision: 1,
            issues: [],
            editabilitySummary: { directCount: 0, splittableCount: 0, scriptBoundCount: 0 },
          }),
        } as never,
        homeDir: tmpHome,
      });

      const initial = await getMotionArtifactState({
        projectId: 'proj-p1-3',
        artifactId: 'demo',
        baseUrl: 'http://127.0.0.1:29315',
        compositionId: 'root',
        includeHtml: true,
        homeDir: tmpHome,
        resolveAnchorFn: resolveMotionCommentAnchor,
      });

      // Viewing Root: root.clips only contains clip-scene-01, while s1-title lives in scene-01-intro
      const rootOutline = initial.outline.find((c) => c.isRoot)!;
      expect(rootOutline.compositionId).toBe('root');
      expect(rootOutline.clips.map((c) => c.hfId)).toEqual(['clip-scene-01']);

      const hitFromRoot = resolveStageTargetAcrossOutline({
        rawHitId: 's1-title',
        activeCompositionId: 'root',
        outline: initial.outline,
        currentTimeSec: 1.4,
      });
      expect(hitFromRoot?.owningCompositionId).toBe('scene-01-intro');
      expect(hitFromRoot?.clip.textContent).toBe('Vibit Test');

      // 1. Commit double-click inline text edit from Root ("Vibit Test" -> "New Title")
      let undoStack = { past: [] as ReturnType<typeof pushMotionUndoEntry>['past'], future: [] as ReturnType<typeof pushMotionUndoEntry>['future'] };
      const textEdit = buildStageTextPatchPair({
        rawTargetId: 's1-title',
        nextText: 'New Title',
        activeCompositionId: 'root',
        outline: initial.outline,
        currentTimeSec: 1.4,
      });
      const afterText = await patchMotionArtifact({
        projectId: 'proj-p1-3',
        artifactId: 'demo',
        input: { patches: [textEdit.forwardPatch], expectedRevision: initial.revision, author: 'user' },
        defaultAuthor: 'user',
        homeDir: tmpHome,
      });
      undoStack = pushMotionUndoEntry(undoStack, {
        label: 'Edit text s1-title',
        forwardPatches: [textEdit.forwardPatch],
        inversePatches: [textEdit.inversePatch],
      });
      expect(afterText.revision).toBe(initial.revision + 1);
      expect(afterText.touchedFiles).toEqual(['compositions/scene-01-intro.html']);

      // Reopen from Root and verify persisted title is "New Title"
      const reopenedAfterText = await getMotionArtifactState({
        projectId: 'proj-p1-3',
        artifactId: 'demo',
        baseUrl: 'http://127.0.0.1:29315',
        compositionId: 'root',
        includeHtml: true,
        homeDir: tmpHome,
        resolveAnchorFn: resolveMotionCommentAnchor,
      });
      expect(
        findClipAcrossOutline({
          outline: reopenedAfterText.outline,
          compositionId: 'scene-01-intro',
          hfId: 's1-title',
        })?.clip.textContent,
      ).toBe('New Title');

      // 2. Commit two sequential stage drag moves from Root + verify Undo restores intermediate translate
      const move1 = buildStageMovePatchPair({
        rawTargetId: 'clip-scene-01/s1-title',
        dx: 40,
        dy: 24,
        activeCompositionId: 'root',
        outline: reopenedAfterText.outline,
        currentTimeSec: 1.4,
        previousHtml: resolveCompositionHtmlFromState(reopenedAfterText, 'scene-01-intro', 'root'),
      });
      const afterMove1 = await patchMotionArtifact({
        projectId: 'proj-p1-3',
        artifactId: 'demo',
        input: { patches: [move1.forwardPatch], expectedRevision: reopenedAfterText.revision, author: 'user' },
        defaultAuthor: 'user',
        homeDir: tmpHome,
      });
      undoStack = pushMotionUndoEntry(undoStack, {
        label: 'Move s1-title #1',
        forwardPatches: [move1.forwardPatch],
        inversePatches: [move1.inversePatch],
      });

      const stateAfterMove1 = await getMotionArtifactState({
        projectId: 'proj-p1-3',
        artifactId: 'demo',
        baseUrl: 'http://127.0.0.1:29315',
        compositionId: 'root',
        includeHtml: true,
        homeDir: tmpHome,
        resolveAnchorFn: resolveMotionCommentAnchor,
      });
      const move2 = buildStageMovePatchPair({
        rawTargetId: 's1-title',
        dx: 10,
        dy: -4,
        activeCompositionId: 'root',
        outline: stateAfterMove1.outline,
        currentTimeSec: 1.4,
        previousHtml: resolveCompositionHtmlFromState(stateAfterMove1, 'scene-01-intro', 'root'),
      });
      expect(move2.forwardPatch).toEqual({
        op: 'set-style',
        compositionId: 'scene-01-intro',
        hfId: 's1-title',
        styles: { translate: '50px 20px' },
      });
      expect(move2.inversePatch).toEqual({
        op: 'set-style',
        compositionId: 'scene-01-intro',
        hfId: 's1-title',
        styles: { translate: '40px 24px' },
      });
      const afterMove2 = await patchMotionArtifact({
        projectId: 'proj-p1-3',
        artifactId: 'demo',
        input: { patches: [move2.forwardPatch], expectedRevision: afterMove1.revision, author: 'user' },
        defaultAuthor: 'user',
        homeDir: tmpHome,
      });
      undoStack = pushMotionUndoEntry(undoStack, {
        label: 'Move s1-title #2',
        forwardPatches: [move2.forwardPatch],
        inversePatches: [move2.inversePatch],
      });

      // 3. Undo move #2 -> move #1 -> text edit, then Redo text edit
      const u1 = popMotionUndo(undoStack);
      undoStack = u1.nextStack;
      const revU1 = await patchMotionArtifact({
        projectId: 'proj-p1-3',
        artifactId: 'demo',
        input: { patches: u1.entry!.inversePatches, expectedRevision: afterMove2.revision, author: 'user' },
        defaultAuthor: 'user',
        homeDir: tmpHome,
      });
      const stateAfterU1 = await getMotionArtifactState({
        projectId: 'proj-p1-3',
        artifactId: 'demo',
        baseUrl: 'http://127.0.0.1:29315',
        compositionId: 'root',
        includeHtml: true,
        homeDir: tmpHome,
        resolveAnchorFn: resolveMotionCommentAnchor,
      });
      expect(
        readElementInlineStyleValue(
          resolveCompositionHtmlFromState(stateAfterU1, 'scene-01-intro', 'root'),
          's1-title',
          'translate',
        ),
      ).toBe('40px 24px');

      const u2 = popMotionUndo(undoStack);
      undoStack = u2.nextStack;
      const revU2 = await patchMotionArtifact({
        projectId: 'proj-p1-3',
        artifactId: 'demo',
        input: { patches: u2.entry!.inversePatches, expectedRevision: revU1.revision, author: 'user' },
        defaultAuthor: 'user',
        homeDir: tmpHome,
      });
      const u3 = popMotionUndo(undoStack);
      undoStack = u3.nextStack;
      const revU3 = await patchMotionArtifact({
        projectId: 'proj-p1-3',
        artifactId: 'demo',
        input: { patches: u3.entry!.inversePatches, expectedRevision: revU2.revision, author: 'user' },
        defaultAuthor: 'user',
        homeDir: tmpHome,
      });
      expect(
        findClipAcrossOutline({
          outline: revU3.outline,
          compositionId: 'scene-01-intro',
          hfId: 's1-title',
        })?.clip.textContent,
      ).toBe('Vibit Test');

      const r1 = popMotionRedo(undoStack);
      const revR1 = await patchMotionArtifact({
        projectId: 'proj-p1-3',
        artifactId: 'demo',
        input: { patches: r1.entry!.forwardPatches, expectedRevision: revU3.revision, author: 'user' },
        defaultAuthor: 'user',
        homeDir: tmpHome,
      });
      expect(
        findClipAcrossOutline({
          outline: revR1.outline,
          compositionId: 'scene-01-intro',
          hfId: 's1-title',
        })?.clip.textContent,
      ).toBe('New Title');

      // 4. Inspector style edit from Root ("scene-01-intro", "s1-title") + Daemon spatiotemporal comment resolution
      const afterColor = await patchMotionArtifact({
        projectId: 'proj-p1-3',
        artifactId: 'demo',
        input: {
          patches: [
            {
              op: 'set-style',
              compositionId: 'scene-01-intro',
              hfId: 's1-title',
              styles: { color: '#ff5500' },
            },
          ],
          expectedRevision: revR1.revision,
          author: 'user',
        },
        defaultAuthor: 'user',
        homeDir: tmpHome,
      });
      const stateAfterColor = await getMotionArtifactState({
        projectId: 'proj-p1-3',
        artifactId: 'demo',
        baseUrl: 'http://127.0.0.1:29315',
        compositionId: 'root',
        includeHtml: true,
        homeDir: tmpHome,
        resolveAnchorFn: resolveMotionCommentAnchor,
      });
      expect(
        readElementInlineStyleValue(
          resolveCompositionHtmlFromState(stateAfterColor, 'scene-01-intro', 'root'),
          's1-title',
          'color',
        ),
      ).toBe('#ff5500');

      const rootStageAnchor = buildStageNoteCommentAnchor({
        xRatio: 0.5,
        yRatio: 0.35,
        hfId: 's1-title',
        timeSec: 1.4,
        activeCompositionId: 'root',
        outline: stateAfterColor.outline,
      });
      expect(
        resolveMotionCommentAnchor('cmt-live-root', rootStageAnchor.motion!, stateAfterColor.outline),
      ).toMatchObject({
        status: 'resolved-live',
        effectiveGlobalTimeSec: 1.4,
      });

      // 5. Lock "scene-01-intro:s1-title" -> blocks stage & Daemon rejects with 423 ELEMENT_LOCKED
      const lockRes = await updateMotionArtifactLocks({
        projectId: 'proj-p1-3',
        artifactId: 'demo',
        input: { compositions: [], elements: ['scene-01-intro:s1-title'], tracks: [] },
        homeDir: tmpHome,
      });
      const syncedLockedOutline = syncOutlineWithMotionLocks(
        stateAfterColor.outline,
        lockRes.motionLocks,
      );
      const lockedResolved = resolveStageTargetAcrossOutline({
        rawHitId: 's1-title',
        activeCompositionId: 'root',
        outline: syncedLockedOutline,
        currentTimeSec: 1.4,
      })!;
      expect(
        isStageTargetLocked({
          clip: lockedResolved.clip,
          owningCompositionId: lockedResolved.owningCompositionId,
          owningFilePath: lockedResolved.owningFilePath,
          outline: syncedLockedOutline,
          locks: lockRes.motionLocks,
        }),
      ).toBe(true);
      await expect(
        patchMotionArtifact({
          projectId: 'proj-p1-3',
          artifactId: 'demo',
          input: {
            patches: [
              {
                op: 'set-text',
                compositionId: 'scene-01-intro',
                hfId: 's1-title',
                text: 'Blocked',
              },
            ],
            expectedRevision: afterColor.revision,
            author: 'user',
          },
          defaultAuthor: 'user',
          homeDir: tmpHome,
        }),
      ).rejects.toMatchObject({ statusCode: 423, code: 'ELEMENT_LOCKED' });
    } finally {
      await fs.rm(tmpHome, { recursive: true, force: true });
    }
  });
});
