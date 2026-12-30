import { getVideoMotionArtifactApiPrefix } from '@antielement/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MotionUserPatchSummary } from './errors.js';
import {
  apiJson,
  buildTwoSceneGsapFixtureFiles,
  createMotionTestHarness,
  type MotionTestHarness,
} from './testUtils.js';

describe('Gate 5 — Multi-Layer 423 Locks, 403 MCP Lock Guard & 409 VERSION_CONFLICT Optimistic Concurrency', () => {
  let harness: MotionTestHarness;
  const prefix = getVideoMotionArtifactApiPrefix('proj-locks', 'locked-film');

  beforeEach(async () => {
    harness = await createMotionTestHarness();
    await apiJson(harness, 'POST', '/api/projects', {
      id: 'proj-locks',
      name: 'Locks & Concurrency Project',
    });
    const init = await apiJson(
      harness,
      'PUT',
      prefix,
      {
        title: 'Locked Film',
        files: buildTwoSceneGsapFixtureFiles(),
      },
      { 'X-Antielement-Mutation-Id': 'mut-init-1' },
    );
    expect(init.status).toBe(200);
  });

  afterEach(async () => {
    await harness.cleanup();
  });

  it('rejects MCP lock mutations with 403 and enforces 423 across element, track, composition, and artifact scopes', async () => {
    // 1. MCP clients MUST be rejected with 403 when attempting to modify motion locks
    const mcpLockAttempt = await apiJson(
      harness,
      'PUT',
      `${prefix}/locks`,
      { artifact: false, compositions: [], elements: [], tracks: [] },
      { 'X-Antielement-Client': 'antigravity-mcp' },
    );
    expect(mcpLockAttempt.status).toBe(403);

    const codexLockAttempt = await apiJson(
      harness,
      'PUT',
      `${prefix}/locks`,
      { artifact: false, compositions: [], elements: [], tracks: [] },
      { 'X-Antielement-Host': 'codex' },
    );
    expect(codexLockAttempt.status).toBe(403);

    // 2. Lock element `scene-01:s1-title` and track `2` from Desktop UI
    const setLocks1 = await apiJson(harness, 'PUT', `${prefix}/locks`, {
      compositions: [],
      elements: ['scene-01:s1-title'],
      tracks: [2],
    });
    expect(setLocks1.status).toBe(200);

    // Patching locked element `s1-title` -> 423 ELEMENT_LOCKED
    const lockedElPatch = await apiJson<{ code: string }>(harness, 'PATCH', prefix, {
      patches: [
        {
          op: 'set-text',
          compositionId: 'scene-01',
          hfId: 's1-title',
          text: 'Attempt overwrite locked title',
        },
      ],
    });
    expect(lockedElPatch.status).toBe(423);
    expect(lockedElPatch.data.code).toBe('ELEMENT_LOCKED');

    // Full-file PUT mutating locked `s1-title` -> 423 ELEMENT_LOCKED
    const mutatedFiles = buildTwoSceneGsapFixtureFiles();
    mutatedFiles['compositions/scene-01.html'] = mutatedFiles['compositions/scene-01.html']!.replace(
      'Intro Hook',
      'Tampered Locked Title',
    );
    const lockedElPut = await apiJson<{ code: string }>(harness, 'PUT', prefix, {
      files: { 'compositions/scene-01.html': mutatedFiles['compositions/scene-01.html']! },
    });
    expect(lockedElPut.status).toBe(423);
    expect(lockedElPut.data.code).toBe('ELEMENT_LOCKED');

    // Patching unlocked `s1-sub` in the same composition succeeds!
    const unlockedElPatch = await apiJson(harness, 'PATCH', prefix, {
      patches: [
        {
          op: 'set-text',
          compositionId: 'scene-01',
          hfId: 's1-sub',
          text: 'Unlocked subtitle edit succeeds',
        },
      ],
    });
    expect(unlockedElPatch.status).toBe(200);

    // Patching clip on locked track 2 (`hf-shared-b` is on track 2) -> 423 TRACK_LOCKED
    const lockedTrackPatch = await apiJson<{ code: string }>(harness, 'PATCH', prefix, {
      patches: [
        {
          op: 'set-text',
          compositionId: 'scene-02',
          hfId: 'hf-shared-b',
          text: 'Track 2 is locked',
        },
      ],
    });
    expect(lockedTrackPatch.status).toBe(423);
    expect(lockedTrackPatch.data.code).toBe('TRACK_LOCKED');

    // 3. Lock entire sub-composition `scene-01` -> any edit to scene-01 returns 423 COMPOSITION_LOCKED
    await apiJson(harness, 'PUT', `${prefix}/locks`, {
      compositions: ['scene-01'],
      elements: [],
      tracks: [],
    });
    const lockedCompPatch = await apiJson<{ code: string }>(harness, 'PATCH', prefix, {
      patches: [
        {
          op: 'set-text',
          compositionId: 'scene-01',
          hfId: 's1-sub',
          text: 'Blocked by composition lock',
        },
      ],
    });
    expect(lockedCompPatch.status).toBe(423);
    expect(lockedCompPatch.data.code).toBe('COMPOSITION_LOCKED');

    // 4. Lock entire artifact -> PUT, PATCH, archive, and delete all return 423
    await apiJson(harness, 'PUT', `${prefix}/locks`, {
      artifact: true,
      compositions: [],
      elements: [],
      tracks: [],
    });
    const lockedArtPatch = await apiJson<{ code: string }>(harness, 'PATCH', prefix, {
      patches: [
        {
          op: 'set-text',
          compositionId: 'scene-02',
          hfId: 'hf-s2-title',
          text: 'Blocked by artifact lock',
        },
      ],
    });
    expect(lockedArtPatch.status).toBe(423);
    expect(lockedArtPatch.data.code).toBe('ARTIFACT_LOCKED');

    const lockedArchive = await apiJson(
      harness,
      'POST',
      '/api/projects/proj-locks/artifacts/locked-film/archive',
      {},
    );
    expect(lockedArchive.status).toBe(423);
  });

  it('enforces 409 VERSION_CONFLICT returning currentRevision + recentUserPatches summary and preserves X-Antielement-Mutation-Id', async () => {
    // Initial revision is 1. User makes two manual edits on the Desktop workbench (revisions 2 and 3).
    const userEdit1 = await apiJson<{ revision: number }>(
      harness,
      'PATCH',
      prefix,
      {
        expectedRevision: 1,
        author: 'user',
        patches: [
          {
            op: 'set-text',
            compositionId: 'scene-01',
            hfId: 's1-title',
            text: 'User Hand-Edited Headline',
          },
        ],
      },
      { 'X-Antielement-Mutation-Id': 'mut-user-rev2' },
    );
    expect(userEdit1.status).toBe(200);
    expect(userEdit1.data.revision).toBe(2);

    const userEdit2 = await apiJson<{ revision: number }>(harness, 'PATCH', prefix, {
      expectedRevision: 2,
      author: 'user',
      patches: [
        {
          op: 'set-timing',
          compositionId: 'scene-02',
          hfId: 'hf-s2-title',
          startSec: 1.5,
        },
      ],
    });
    expect(userEdit2.status).toBe(200);
    expect(userEdit2.data.revision).toBe(3);

    // Agent attempts stale PATCH with expectedRevision: 1 -> 409 VERSION_CONFLICT with user delta summaries!
    const stalePatch = await apiJson<{
      code: string;
      expectedRevision: number;
      currentRevision: number;
      recentUserPatches: MotionUserPatchSummary[];
    }>(
      harness,
      'PATCH',
      prefix,
      {
        expectedRevision: 1,
        author: 'agent',
        patches: [
          {
            op: 'set-text',
            compositionId: 'scene-01',
            hfId: 's1-sub',
            text: 'Agent stale edit',
          },
        ],
      },
      { 'X-Antielement-Client': 'codex-mcp' },
    );
    expect(stalePatch.status).toBe(409);
    expect(stalePatch.data.code).toBe('VERSION_CONFLICT');
    expect(stalePatch.data.expectedRevision).toBe(1);
    expect(stalePatch.data.currentRevision).toBe(3);
    expect(stalePatch.data.recentUserPatches).toHaveLength(2);
    expect(stalePatch.data.recentUserPatches[0]?.revision).toBe(2);
    expect(stalePatch.data.recentUserPatches[1]?.revision).toBe(3);

    // Agent also gets 409 VERSION_CONFLICT on stale PUT
    const stalePut = await apiJson<{
      code: string;
      currentRevision: number;
      recentUserPatches: MotionUserPatchSummary[];
    }>(harness, 'PUT', prefix, {
      expectedRevision: 1,
      files: buildTwoSceneGsapFixtureFiles(),
    });
    expect(stalePut.status).toBe(409);
    expect(stalePut.data.code).toBe('VERSION_CONFLICT');
    expect(stalePut.data.currentRevision).toBe(3);
    expect(stalePut.data.recentUserPatches).toHaveLength(2);

    // Verify X-Antielement-Mutation-Id was preserved on motion.updated & artifact.updated WS broadcasts
    await new Promise((r) => setTimeout(r, 30));
    const motionWs = harness.wsEvents.find(
      (ev) => ev.type === 'motion.updated' && ev.mutationId === 'mut-user-rev2',
    );
    const artifactWs = harness.wsEvents.find(
      (ev) => ev.type === 'artifact.updated' && ev.mutationId === 'mut-user-rev2',
    );
    expect(motionWs).toBeDefined();
    expect(artifactWs).toBeDefined();
  });
});
