import fs from 'node:fs/promises';
import path from 'node:path';
import { getArtifactDir, getVideoMotionArtifactApiPrefix } from '@antielement/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MotionArtifactStateResponse } from './videoMotionService.js';
import {
  apiJson,
  buildTwoSceneGsapFixtureFiles,
  createMotionTestHarness,
  type MotionTestHarness,
} from './testUtils.js';

describe('Gate 1 — Spatiotemporal Motion Comment Anchors (3-State Resolution)', () => {
  let harness: MotionTestHarness;

  beforeEach(async () => {
    harness = await createMotionTestHarness();
    await apiJson(harness, 'POST', '/api/projects', {
      id: 'proj-comments',
      name: 'Spatiotemporal Project',
    });
  });

  afterEach(async () => {
    await harness.cleanup();
  });

  it('tracks +2s intro shift from 8.0s to 10.0s (resolved-live), detects element-missing, and detects scene-orphaned', async () => {
    const prefix = getVideoMotionArtifactApiPrefix('proj-comments', 'launch-video');

    // 1. Create 2-scene project: scene-01 [0..5s], scene-02 [5..12s], hf-s2-title starts at local 1s (global 6s)
    const putInit = await apiJson(harness, 'PUT', prefix, {
      title: 'Launch Video',
      files: buildTwoSceneGsapFixtureFiles({
        introDurationSec: 5,
        scene2StartSec: 5,
      }),
    });
    expect(putInit.status).toBe(200);

    // 2. Pin spatiotemporal comment at global 8.0s on hf-s2-title (clip starts globally at 5 + 1 = 6s -> localOffsetSec = 2.0s)
    const createCommentRes = await apiJson<{ comment: { id: string } }>(
      harness,
      'POST',
      '/api/projects/proj-comments/artifacts/launch-video/comments',
      {
        body: '把这个标题字号加大并提前半秒入场',
        anchor: {
          kind: 'motion',
          xRatio: 0.42,
          yRatio: 0.28,
          motion: {
            compositionId: 'scene-02',
            compositionSrc: 'compositions/scene-02.html',
            clipId: 's2-title',
            hfId: 'hf-s2-title',
            createdGlobalTimeSec: 8.0,
            createdGlobalEndTimeSec: 9.5,
            localOffsetSec: 2.0,
            targetLabelSnapshot: '标题《三秒筛出核心资产》',
          },
        },
      },
    );
    expect(createCommentRes.status).toBe(201);
    const commentId = createCommentRes.data.comment.id;

    // Verify initial resolution at 8.0s
    const initialState = await apiJson<MotionArtifactStateResponse>(harness, 'GET', prefix);
    expect(initialState.status).toBe(200);
    expect(initialState.data.resolvedComments).toHaveLength(1);
    expect(initialState.data.resolvedComments[0]).toMatchObject({
      commentId,
      status: 'resolved-live',
      effectiveGlobalTimeSec: 8.0,
      effectiveGlobalEndTimeSec: 9.5,
      currentClipStartSec: 6.0,
    });

    // 3. Shift intro by +2.0s (scene-01 becomes 7s, scene-02 moves from 5.0s -> 7.0s)
    const shiftIntroRes = await apiJson(harness, 'PUT', prefix, {
      files: buildTwoSceneGsapFixtureFiles({
        introDurationSec: 7,
        scene2StartSec: 7,
      }),
    });
    expect(shiftIntroRes.status).toBe(200);

    // Comment automatically shifts from 8.0s -> 10.0s!
    const shiftedState = await apiJson<MotionArtifactStateResponse>(harness, 'GET', prefix);
    expect(shiftedState.data.resolvedComments[0]).toMatchObject({
      commentId,
      status: 'resolved-live',
      effectiveGlobalTimeSec: 10.0,
      effectiveGlobalEndTimeSec: 11.5,
      currentClipStartSec: 8.0,
    });

    // Also verify GET /comments enriches comments with resolvedMotionAnchor
    const listCommentsRes = await apiJson<{
      comments: Array<{ id: string; resolvedMotionAnchor?: { status: string; effectiveGlobalTimeSec: number } }>;
    }>(
      harness,
      'GET',
      '/api/projects/proj-comments/artifacts/launch-video/comments',
    );
    expect(listCommentsRes.status).toBe(200);
    expect(listCommentsRes.data.comments[0]?.resolvedMotionAnchor).toMatchObject({
      status: 'resolved-live',
      effectiveGlobalTimeSec: 10.0,
    });

    // 4. Delete target element hf-s2-title while keeping scene-02 -> yields 'element-missing' with targetLabelSnapshot
    const deleteElRes = await apiJson(harness, 'PUT', prefix, {
      files: buildTwoSceneGsapFixtureFiles({
        introDurationSec: 7,
        scene2StartSec: 7,
        includeScene2Title: false,
      }),
    });
    expect(deleteElRes.status).toBe(200);

    const missingElState = await apiJson<MotionArtifactStateResponse>(harness, 'GET', prefix);
    expect(missingElState.data.resolvedComments[0]).toMatchObject({
      commentId,
      status: 'element-missing',
      resolvedLabel: '标题《三秒筛出核心资产》',
      currentClipStartSec: 7.0,
    });

    // 5. Delete scene-02 (unmount from index.html AND remove file) -> yields 'scene-orphaned' at createdGlobalTimeSec (8.0s)
    const artifactDir = getArtifactDir('proj-comments', 'launch-video', harness.tmpHome);
    await fs.rm(path.join(artifactDir, 'compositions', 'scene-02.html'), { force: true });
    const deleteSceneRes = await apiJson(harness, 'PUT', prefix, {
      files: buildTwoSceneGsapFixtureFiles({
        introDurationSec: 7,
        includeScene2: false,
      }),
    });
    expect(deleteSceneRes.status).toBe(200);

    const orphanedState = await apiJson<MotionArtifactStateResponse>(harness, 'GET', prefix);
    expect(orphanedState.data.resolvedComments[0]).toMatchObject({
      commentId,
      status: 'scene-orphaned',
      effectiveGlobalTimeSec: 8.0,
      effectiveGlobalEndTimeSec: 9.5,
      resolvedLabel: '标题《三秒筛出核心资产》',
    });
  });
});
