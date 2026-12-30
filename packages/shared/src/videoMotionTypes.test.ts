import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { resolveMotionCommentAnchor } from '../../daemon/src/videoMotion/index.js';
import {
  ALL_ARTIFACT_KINDS,
  ALLOWED_REF_LIMITS,
  ARTIFACT_KIND_TIER,
  buildMotionArtifactSummary,
  createDefaultMotionVibitMeta,
  CUSTOM_WORKBENCH_ARTIFACT_KINDS,
  DAEMON_PROTOCOL_VERSION,
  getMotionReleasesDir,
  getMotionRenderSnapshotsDir,
  getMotionRendersDir,
  getMotionVibitMetaPath,
  getVideoMotionArtifactApiPrefix,
  isArtifactKind,
  isCustomWorkbenchArtifactKind,
  isHtmlArtifactKind,
  isMotionArtifactKind,
  isMotionCompositionLocked,
  isMotionElementLocked,
  isMotionTrackLocked,
  isTypedArtifactKind,
  TYPED_ARTIFACT_KINDS,
  VIDEO_MOTION_GLOBAL_API_PREFIX,
  type CommentAnchorKind,
  type MotionCompositionOutline,
  type MotionLocks,
} from './index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');

describe('Stage 0.3 videoMotion shared contracts & physical isolation', () => {
  it('registers motion as Tier 4 consumer artifact kind with Protocol v6 and non-JSON custom workbench routing', () => {
    expect(DAEMON_PROTOCOL_VERSION).toBe(6);
    expect(ALL_ARTIFACT_KINDS).toContain('motion');
    expect(CUSTOM_WORKBENCH_ARTIFACT_KINDS).toContain('motion');
    expect(TYPED_ARTIFACT_KINDS).not.toContain('motion');

    expect(isArtifactKind('motion')).toBe(true);
    expect(isMotionArtifactKind('motion')).toBe(true);
    expect(isCustomWorkbenchArtifactKind('motion')).toBe(true);
    expect(isTypedArtifactKind('motion')).toBe(false);
    expect(isHtmlArtifactKind('motion')).toBe(false);

    expect(ARTIFACT_KIND_TIER.motion).toBe(4);
    expect(ARTIFACT_KIND_TIER.motion).toBe(ARTIFACT_KIND_TIER.design);
    expect(ALLOWED_REF_LIMITS.motion).toEqual(ALLOWED_REF_LIMITS.design);

    const anchorKind: CommentAnchorKind = 'motion';
    expect(anchorKind).toBe('motion');
  });

  it('builds MotionArtifactSummary, default motion.vibit.json meta, and directory paths', () => {
    const { meta, summary } = createDefaultMotionVibitMeta({
      width: 1080,
      height: 1920,
      fps: 60,
      durationSec: 15,
      aspectPreset: '9:16',
      now: '2026-12-29T00:00:00.000Z',
    });

    expect(meta.schemaVersion).toBe(1);
    expect(meta.revision).toBe(0);
    expect(summary).toEqual(
      buildMotionArtifactSummary({
        width: 1080,
        height: 1920,
        fps: 60,
        durationSec: 15,
        sceneCount: 1,
        revision: 0,
        aspectPreset: '9:16',
      }),
    );

    expect(getMotionVibitMetaPath('proj', 'intro', '/tmp/vh')).toBe(
      path.join(path.resolve('/tmp/vh'), 'projects', 'proj', 'artifacts', 'intro', 'motion.vibit.json'),
    );
    expect(getMotionRendersDir('proj', 'intro', '/tmp/vh')).toContain(
      path.join('artifacts', 'intro', 'renders'),
    );
    expect(getMotionReleasesDir('proj', 'intro', '/tmp/vh')).toContain(
      path.join('artifacts', 'intro', 'releases'),
    );
    expect(getMotionRenderSnapshotsDir('proj', 'intro', '/tmp/vh')).toContain(
      path.join('artifacts', 'intro', '.render-snapshots'),
    );
  });

  it('evaluates multi-layer MotionLocks across artifact, composition, track, and scoped hfId', () => {
    const locks: MotionLocks = {
      compositions: ['scene-01-intro'],
      elements: ['scene-02-feature:brand-logo', 'global-watermark'],
      tracks: [2],
    };

    expect(isMotionCompositionLocked('scene-01-intro', locks)).toBe(true);
    expect(isMotionCompositionLocked('scene-02-feature', locks)).toBe(false);
    expect(isMotionTrackLocked(2, locks)).toBe(true);
    expect(isMotionTrackLocked(0, locks)).toBe(false);
    expect(isMotionElementLocked('scene-01-intro', 'any-el', locks)).toBe(true);
    expect(isMotionElementLocked('scene-02-feature', 'brand-logo', locks)).toBe(true);
    expect(isMotionElementLocked('scene-03-outro', 'brand-logo', locks)).toBe(false);
    expect(isMotionElementLocked('scene-03-outro', 'global-watermark', locks)).toBe(true);
  });

  it('resolves spatiotemporal Motion comment anchors across resolved-live, element-missing, and scene-orphaned', () => {
    const compositions: MotionCompositionOutline[] = [
      {
        compositionId: 'scene-02',
        filePath: 'compositions/scene-02.html',
        isRoot: false,
        width: 1920,
        height: 1080,
        fps: 30,
        durationSec: 6,
        trackCount: 2,
        clips: [
          {
            clipId: 'clip-hero',
            hfId: 'hero-title',
            compositionId: 'scene-02',
            label: 'Hero Title',
            trackIndex: 0,
            startSec: 1.5,
            durationSec: 3,
            endSec: 4.5,
            editability: 'direct',
          },
        ],
      },
    ];
    // Suppose a 2s intro scene was inserted before scene-02 (shifting scene-02 from 6.0s to 8.0s)
    const sceneStarts = new Map<string, number>([['scene-02', 8.0]]);

    // 1. Live element: shifts dynamically to 8.0 (scene) + 1.5 (clip) + 0.5 (offset) = 10.0s
    const live = resolveMotionCommentAnchor(
      'cmt-1',
      {
        compositionId: 'scene-02',
        hfId: 'hero-title',
        createdGlobalTimeSec: 8.0,
        localOffsetSec: 0.5,
        targetLabelSnapshot: 'Hero Title',
      },
      compositions,
      sceneStarts,
    );
    expect(live.status).toBe('resolved-live');
    expect(live.effectiveGlobalTimeSec).toBe(10.0);

    // 2. Deleted element inside surviving scene -> element-missing
    const missingEl = resolveMotionCommentAnchor(
      'cmt-2',
      {
        compositionId: 'scene-02',
        hfId: 'deleted-cta',
        createdGlobalTimeSec: 8.0,
        localOffsetSec: 1.0,
        targetLabelSnapshot: 'CTA Button',
      },
      compositions,
      sceneStarts,
    );
    expect(missingEl.status).toBe('element-missing');
    expect(missingEl.effectiveGlobalTimeSec).toBe(9.0);
    expect(missingEl.resolvedLabel).toBe('CTA Button');

    // 3. Deleted scene -> scene-orphaned falling back to createdGlobalTimeSec
    const orphaned = resolveMotionCommentAnchor(
      'cmt-3',
      {
        compositionId: 'scene-99-removed',
        hfId: 'title',
        createdGlobalTimeSec: 12.4,
        localOffsetSec: 0.4,
        targetLabelSnapshot: 'Outro Title',
      },
      compositions,
      sceneStarts,
    );
    expect(orphaned.status).toBe('scene-orphaned');
    expect(orphaned.effectiveGlobalTimeSec).toBe(12.4);
  });

  it('keeps the video engine and design-canvas runtime in separate modules', async () => {
    expect(VIDEO_MOTION_GLOBAL_API_PREFIX).toBe('/api/video-motion');
    expect(getVideoMotionArtifactApiPrefix('p1', 'a1')).toBe(
      '/api/projects/p1/artifacts/a1/video-motion',
    );

    const daemon = path.join(repoRoot, 'packages/daemon/src');
    const canvas = await fs.readdir(path.join(daemon, 'motion'));
    const video = await fs.readdir(path.join(daemon, 'videoMotion'));
    expect(canvas).toEqual(expect.arrayContaining(['tweaksStore.ts', 'vendorLibs.ts']));
    expect(video).toEqual(expect.arrayContaining(['index.ts', 'engineDriver.ts']));
    expect(canvas).not.toContain('engineDriver.ts');
    expect(video).not.toContain('tweaksStore.ts');
  });
});
