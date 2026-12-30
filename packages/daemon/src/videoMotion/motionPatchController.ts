import fsSync from 'node:fs';
import path from 'node:path';
import {
  getArtifactDir,
  type ArtifactMeta,
  type MotionCompositionOutline,
  type MotionPatchOp,
  type MotionVibitMeta,
  type ProjectManifest,
} from '@antielement/shared';
import {
  assertArtifactNotArchived,
  assertSafeIdOrThrow,
  readManifestOrThrow,
  StoreError,
  withProjectLock,
  writeManifest,
} from '../store/shared.js';
import {
  createRevisionRequiredError,
  createVersionConflictError,
  type MotionUserPatchSummary,
} from './errors.js';
import { applyMotionPatchOperations } from './inspectAndPatch.js';
import {
  buildMotionSummary,
  ensureStarterInitializedUnderLock,
} from './motionReadAndStarter.js';
import { parseMotionProjectOutline } from './outlineParser.js';
import {
  assertMotionArtifactUnlocked,
  readMotionLocksForArtifact,
  readMotionVibitMeta,
  writeMotionVibitMeta,
} from './storageAndLocks.js';

export interface PatchMotionArtifactInput {
  patches?: MotionPatchOp[];
  compositionSrc?: { path: string; html: string };
  expectedRevision?: number;
  author?: 'user' | 'agent';
}

export async function patchMotionArtifact(params: {
  projectId: string;
  artifactId: string;
  input: PatchMotionArtifactInput;
  defaultAuthor: 'user' | 'agent';
  homeDir?: string;
}): Promise<{
  meta: ArtifactMeta;
  manifest: ProjectManifest;
  motionMeta: MotionVibitMeta;
  revision: number;
  outline: MotionCompositionOutline[];
  touchedFiles: string[];
}> {
  assertSafeIdOrThrow(params.projectId, 'projectId');
  assertSafeIdOrThrow(params.artifactId, 'artifactId');

  const normalizedPatches: MotionPatchOp[] = [...(params.input.patches ?? [])];
  if (
    params.input.compositionSrc &&
    typeof params.input.compositionSrc.path === 'string' &&
    typeof params.input.compositionSrc.html === 'string'
  ) {
    normalizedPatches.push({
      op: 'replace-composition-file',
      filePath: params.input.compositionSrc.path,
      html: params.input.compositionSrc.html,
    });
  }

  return withProjectLock(params.projectId, params.homeDir, async () => {
    const manifest = await readManifestOrThrow(params.projectId, params.homeDir);
    const metaIdx = manifest.artifacts.findIndex((a) => a.id === params.artifactId);
    if (metaIdx < 0) {
      throw new StoreError(
        404,
        `Artifact "${params.artifactId}" not found in project "${params.projectId}".`,
      );
    }
    const meta = manifest.artifacts[metaIdx]!;
    assertArtifactNotArchived(meta, 'edit');
    if (meta.kind !== 'motion') {
      throw new StoreError(
        400,
        `Artifact "${params.artifactId}" has kind "${String(meta.kind)}" (expected "motion").`,
        'UNSUPPORTED_ARTIFACT_KIND',
      );
    }

    const effectiveAuthor: 'user' | 'agent' =
      params.defaultAuthor === 'agent'
        ? 'agent'
        : params.input.author ?? params.defaultAuthor;

    const artifactDir = getArtifactDir(params.projectId, params.artifactId, params.homeDir);
    let motionMeta = await readMotionVibitMeta(artifactDir);

    if (
      effectiveAuthor === 'agent' &&
      (params.input.expectedRevision === undefined ||
        typeof params.input.expectedRevision !== 'number' ||
        !Number.isInteger(params.input.expectedRevision))
    ) {
      throw createRevisionRequiredError({
        artifactId: params.artifactId,
        currentRevision: motionMeta?.revision ?? 0,
        recentUserPatches: motionMeta?.recentUserPatches ?? [],
      });
    }

    if (!fsSync.existsSync(path.join(artifactDir, 'index.html')) || !motionMeta) {
      motionMeta = await ensureStarterInitializedUnderLock({
        projectId: params.projectId,
        artifactId: params.artifactId,
        manifest,
        metaIndex: metaIdx,
        artifactDir,
        homeDir: params.homeDir,
      });
    }

    if (
      params.input.expectedRevision !== undefined &&
      params.input.expectedRevision !== motionMeta.revision
    ) {
      const deltas = (motionMeta.recentUserPatches ?? []).filter(
        (p) => p.revision > params.input.expectedRevision!,
      );
      throw createVersionConflictError({
        artifactId: params.artifactId,
        expectedRevision: params.input.expectedRevision,
        currentRevision: motionMeta.revision,
        recentUserPatches: deltas,
      });
    }

    const { motionLocks } = await readMotionLocksForArtifact(
      params.projectId,
      params.artifactId,
      manifest,
      meta,
      params.homeDir,
    );
    assertMotionArtifactUnlocked(manifest, meta, motionLocks);

    const beforeOutline = await parseMotionProjectOutline({
      artifactDir,
      motionMeta,
      motionLocks,
    });

    const { touchedFiles, patchSummaries } = await applyMotionPatchOperations({
      artifactDir,
      patches: normalizedPatches,
      outline: beforeOutline.outline,
      motionLocks,
    });

    const now = new Date().toISOString();
    const nextRevision = motionMeta.revision + 1;

    motionMeta.revision = nextRevision;
    motionMeta.updatedAt = now;
    if (effectiveAuthor === 'user') {
      const nextEntries: MotionUserPatchSummary[] = patchSummaries.map((p) => ({
        revision: nextRevision,
        at: now,
        author: 'user',
        op: p.op,
        summary: p.summary,
      }));
      motionMeta.recentUserPatches = [...(motionMeta.recentUserPatches ?? []), ...nextEntries];
    }

    const afterOutline = await parseMotionProjectOutline({
      artifactDir,
      motionMeta,
      motionLocks,
    });
    motionMeta.rootCompositionId = afterOutline.rootCompositionId;
    motionMeta.width = afterOutline.width;
    motionMeta.height = afterOutline.height;
    motionMeta.durationSec = afterOutline.durationSec;

    await writeMotionVibitMeta(artifactDir, motionMeta);

    meta.updatedAt = now;
    meta.summary = buildMotionSummary({ motionMeta, parsedOutline: afterOutline });
    manifest.updatedAt = now;
    await writeManifest(manifest, params.homeDir);

    return {
      meta,
      manifest,
      motionMeta,
      revision: nextRevision,
      outline: afterOutline.outline,
      touchedFiles,
    };
  });
}
