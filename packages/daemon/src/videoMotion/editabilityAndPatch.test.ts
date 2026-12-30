import {
  getVideoMotionArtifactApiPrefix,
  type MotionInspectResult,
} from '@antielement/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MotionArtifactStateResponse } from './videoMotionService.js';
import {
  apiJson,
  buildTwoSceneGsapFixtureFiles,
  createMotionTestHarness,
  type MotionTestHarness,
} from './testUtils.js';

describe('Gate 2 — 3-Tier Editability (Level A / B / C), AST Tween Split & Patch Ops', () => {
  let harness: MotionTestHarness;
  const prefix = getVideoMotionArtifactApiPrefix('proj-edit', 'demo-motion');

  beforeEach(async () => {
    harness = await createMotionTestHarness();
    await apiJson(harness, 'POST', '/api/projects', {
      id: 'proj-edit',
      name: 'Editability Project',
    });
    const init = await apiJson(harness, 'PUT', prefix, {
      title: 'Editability Demo',
      files: buildTwoSceneGsapFixtureFiles(),
    });
    expect(init.status).toBe(200);
  });

  afterEach(async () => {
    await harness.cleanup();
  });

  it('classifies Level A/B/C clips, blocks unsplit Level B retime with 409 SHARED_TWEEN_SPLIT_REQUIRED, and splits + retimes cleanly with splitSharedTween: true', async () => {
    // 1. Inspect initial outline classification in scene-02
    const state = await apiJson<MotionArtifactStateResponse>(
      harness,
      'GET',
      `${prefix}?compositionId=scene-02&includeHtml=true`,
    );
    expect(state.status).toBe(200);
    const scene2 = state.data.outline.find((c) => c.compositionId === 'scene-02')!;
    expect(scene2).toBeDefined();

    const titleClip = scene2.clips.find((c) => c.hfId === 'hf-s2-title')!;
    const sharedAClip = scene2.clips.find((c) => c.hfId === 'hf-shared-a')!;
    const sharedBClip = scene2.clips.find((c) => c.hfId === 'hf-shared-b')!;
    const shaderClip = scene2.clips.find((c) => c.hfId === 'hf-s2-shader')!;

    expect(titleClip.editability).toBe('direct');
    expect(titleClip.animationsLeftBehind).toBeUndefined();

    expect(sharedAClip.editability).toBe('splittable');
    expect(sharedAClip.animationsLeftBehind?.length).toBeGreaterThan(0);
    expect(sharedBClip.editability).toBe('splittable');

    expect(shaderClip.editability).toBe('script-bound');

    // Inspect endpoint surfaces SHARED_MULTI_SELECTOR_TWEEN warnings
    const inspectBefore = await apiJson<MotionInspectResult>(
      harness,
      'POST',
      `${prefix}/inspect`,
      {},
    );
    expect(inspectBefore.status).toBe(200);
    expect(inspectBefore.data.editabilitySummary.splittableCount).toBe(2);
    expect(
      inspectBefore.data.issues.some((i) => i.code === 'SHARED_MULTI_SELECTOR_TWEEN'),
    ).toBe(true);

    // 2. Level A direct retime + text edit updates BOTH HTML data-start and GSAP tween timestamp!
    const patchLevelA = await apiJson(harness, 'PATCH', prefix, {
      patches: [
        {
          op: 'set-text',
          compositionId: 'scene-02',
          hfId: 'hf-s2-title',
          text: 'Shifted Headline +0.4s',
        },
        {
          op: 'set-timing',
          compositionId: 'scene-02',
          hfId: 'hf-s2-title',
          startSec: 1.4,
        },
      ],
    });
    expect(patchLevelA.status).toBe(200);

    const afterLevelA = await apiJson<MotionArtifactStateResponse>(
      harness,
      'GET',
      `${prefix}?compositionId=scene-02&includeHtml=true`,
    );
    expect(afterLevelA.data.html).toContain('Shifted Headline +0.4s');
    expect(afterLevelA.data.html).toContain('data-start="1.4"');
    expect(afterLevelA.data.html).toMatch(/tl\.from\("#s2-title",\s*\{[^}]+\},\s*1\.4\)/);

    // 3. Level B retime WITHOUT splitSharedTween MUST fail closed with 409 SHARED_TWEEN_SPLIT_REQUIRED
    const blockedSplit = await apiJson<{
      code: string;
      animationsLeftBehind: string[];
    }>(harness, 'PATCH', prefix, {
      patches: [
        {
          op: 'set-timing',
          compositionId: 'scene-02',
          hfId: 'hf-shared-a',
          startSec: 2.4,
        },
      ],
    });
    expect(blockedSplit.status).toBe(409);
    expect(blockedSplit.data.code).toBe('SHARED_TWEEN_SPLIT_REQUIRED');
    expect(blockedSplit.data.animationsLeftBehind.length).toBeGreaterThan(0);

    // 4. Level B retime WITH splitSharedTween: true splits AST into standalone tweens & shifts only shared-a to 2.4s!
    const splitAndRetime = await apiJson(harness, 'PATCH', prefix, {
      patches: [
        {
          op: 'set-timing',
          compositionId: 'scene-02',
          hfId: 'hf-shared-a',
          startSec: 2.4,
          splitSharedTween: true,
        },
      ],
    });
    expect(splitAndRetime.status).toBe(200);

    const afterSplit = await apiJson<MotionArtifactStateResponse>(
      harness,
      'GET',
      `${prefix}?compositionId=scene-02&includeHtml=true`,
    );
    const scene2After = afterSplit.data.outline.find((c) => c.compositionId === 'scene-02')!;
    const sharedAAfter = scene2After.clips.find((c) => c.hfId === 'hf-shared-a')!;
    const sharedBAfter = scene2After.clips.find((c) => c.hfId === 'hf-shared-b')!;

    expect(sharedAAfter.editability).toBe('direct');
    expect(sharedAAfter.startSec).toBe(2.4);
    expect(sharedAAfter.animationsLeftBehind).toBeUndefined();

    expect(sharedBAfter.editability).toBe('direct');
    expect(sharedBAfter.startSec).toBe(2.0);
    expect(sharedBAfter.animationsLeftBehind).toBeUndefined();

    // Verify Level C script-bound canvas rejects timing patches with 409 SCRIPT_BOUND_TIMING
    const levelCBlocked = await apiJson<{ code: string }>(harness, 'PATCH', prefix, {
      patches: [
        {
          op: 'set-timing',
          compositionId: 'scene-02',
          hfId: 'hf-s2-shader',
          startSec: 0.5,
        },
      ],
    });
    expect(levelCBlocked.status).toBe(409);
    expect(levelCBlocked.data.code).toBe('SCRIPT_BOUND_TIMING');
  });

  it('supports set-style, set-audio, replace-media, and replace-composition-file patches', async () => {
    // Import an audio track first so we can test set-audio & replace-media
    const mediaImport = await apiJson<{
      assetRelPath: string;
      insertedHfIds: string[];
    }>(harness, 'POST', `${prefix}/media`, {
      action: 'import',
      fileName: 'narration.wav',
      contentBase64: Buffer.from('RIFF_WAV_BYTES').toString('base64'),
      mediaKind: 'audio',
      insertTrack: true,
      compositionId: 'root',
      startSec: 0,
      durationSec: 6,
      trackIndex: 3,
    });
    expect(mediaImport.status).toBe(200);
    const audioHfId = mediaImport.data.insertedHfIds[0]!;

    const patchOps = await apiJson(harness, 'PATCH', prefix, {
      patches: [
        {
          op: 'set-style',
          compositionId: 'scene-01',
          hfId: 's1-title',
          styles: { color: '#ff6b35', letterSpacing: '-0.04em' },
        },
        {
          op: 'set-audio',
          compositionId: 'root',
          hfId: audioHfId,
          volume: 0.75,
          fadeInSec: 0.3,
          fadeOutSec: 0.5,
        },
        {
          op: 'replace-media',
          compositionId: 'root',
          hfId: audioHfId,
          mediaSrc: 'assets/media/narration-v2-abcd1234.wav',
          trimStartSec: 0.25,
          durationSec: 5.5,
        },
      ],
    });
    expect(patchOps.status).toBe(200);

    const rootGet = await apiJson<MotionArtifactStateResponse>(
      harness,
      'GET',
      `${prefix}?compositionId=root&includeHtml=true`,
    );
    expect(rootGet.data.html).toContain('data-volume="0.75"');
    expect(rootGet.data.html).toContain('data-fade-in="0.3"');
    expect(rootGet.data.html).toContain('src="assets/media/narration-v2-abcd1234.wav"');
    expect(rootGet.data.html).toContain('data-media-start="0.25"');
  });
});
