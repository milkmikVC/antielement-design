import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { stampHfIdsInPlace } from '@hyperframes/parsers';
import {
  getArtifactDir,
  type ArtifactMeta,
  type ArtifactRef,
  type MotionCompositionOutline,
  type MotionInspectResult,
  type MotionLocks,
  type MotionPatchOp,
  type MotionVibitMeta,
  type ProjectManifest,
} from '@antielement/shared';
import { validateArtifactRefs } from '../store/refsValidator.js';
import {
  assertArtifactIdAvailable,
  assertArtifactNotArchived,
  assertSafeIdOrThrow,
  normalizeSafeRelPath,
  readManifestOrThrow,
  StoreError,
  withProjectLock,
  writeArtifactComments,
  writeFileAtomic,
  writeManifest,
} from '../store/shared.js';
import { materializeMotionBrandAssets } from './brandMaterializer.js';
import type { MotionEngineDriver } from './engineDriver.js';
import {
  createRevisionRequiredError,
  createVersionConflictError,
  type MotionUserPatchSummary,
} from './errors.js';
import { runMotionInspect } from './inspectAndPatch.js';
export {
  patchMotionArtifact,
  type PatchMotionArtifactInput,
} from './motionPatchController.js';
import {
  buildMotionSummary,
  ensureStarterInitializedUnderLock,
} from './motionReadAndStarter.js';
import { parseMotionProjectOutline } from './outlineParser.js';
import {
  buildMotionStarterFiles,
  DEFAULT_HYPERFRAMES_CONFIG_JSON,
  inferAspectPreset,
} from './starterTemplate.js';
import {
  assertCompositionUnlocked,
  assertLockedElementsPreservedInCompositionHtml,
  assertMotionArtifactUnlocked,
  isReservedMotionSidecarPath,
  isTextSourceExtension,
  listMotionProjectFiles,
  readMotionLocksForArtifact,
  readMotionVibitMeta,
  type StoredMotionVibitMeta,
  writeMotionVibitMeta,
} from './storageAndLocks.js';

export interface UpsertMotionArtifactInput {
  title?: string;
  description?: string;
  pinned?: boolean;
  width?: number;
  height?: number;
  fps?: number;
  aspectPreset?: string;
  files?: Record<string, string>;
  refs?: ArtifactRef[];
  expectedRevision?: number;
  author?: 'user' | 'agent';
}

export async function upsertMotionArtifact(params: {
  projectId: string;
  artifactId: string;
  input: UpsertMotionArtifactInput;
  driver: MotionEngineDriver;
  homeDir?: string;
}): Promise<{
  meta: ArtifactMeta;
  manifest: ProjectManifest;
  motionMeta: MotionVibitMeta;
  revision: number;
  outline: MotionCompositionOutline[];
  inspect: MotionInspectResult;
}> {
  assertSafeIdOrThrow(params.projectId, 'projectId');
  assertSafeIdOrThrow(params.artifactId, 'artifactId');
  const { input } = params;
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new StoreError(400, 'Motion PUT request body must be a JSON object.');
  }
  if (
    input.files !== undefined &&
    (typeof input.files !== 'object' || input.files === null || Array.isArray(input.files))
  ) {
    throw new StoreError(
      400,
      'Motion PUT request requires a "files" object mapping paths to content.',
    );
  }
  let fileEntries = input.files ? Object.entries(input.files) : [];

  return withProjectLock(params.projectId, params.homeDir, async () => {
    const manifest = await readManifestOrThrow(params.projectId, params.homeDir);
    const existingIdx = manifest.artifacts.findIndex((a) => a.id === params.artifactId);
    const existing = existingIdx >= 0 ? manifest.artifacts[existingIdx] : undefined;

    if (!existing) {
      assertArtifactIdAvailable(manifest, params.artifactId);
      if (fileEntries.length === 0) {
        const starterFiles = buildMotionStarterFiles({
          title: input.title ?? params.artifactId,
          width: input.width,
          height: input.height,
          fps: input.fps,
        });
        fileEntries = Object.entries(starterFiles);
      }
    } else {
      if (fileEntries.length === 0) {
        throw new StoreError(400, 'Motion PUT "files" record cannot be empty when updating an existing artifact.');
      }
      assertArtifactNotArchived(existing, 'edit');
      if (existing.kind !== 'motion') {
        throw new StoreError(
          400,
          `Artifact "${params.artifactId}" has kind "${String(existing.kind)}" and cannot be overwritten as "motion".`,
          'UNSUPPORTED_ARTIFACT_KIND',
        );
      }
    }

    const artifactDir = getArtifactDir(params.projectId, params.artifactId, params.homeDir);
    const prevMotionMeta = existing ? await readMotionVibitMeta(artifactDir) : null;
    const currentRevision = prevMotionMeta?.revision ?? 0;

    if (
      existing &&
      prevMotionMeta &&
      prevMotionMeta.revision >= 1 &&
      input.author === 'agent' &&
      (input.expectedRevision === undefined ||
        typeof input.expectedRevision !== 'number' ||
        !Number.isInteger(input.expectedRevision))
    ) {
      throw createRevisionRequiredError({
        artifactId: params.artifactId,
        currentRevision,
        recentUserPatches: prevMotionMeta.recentUserPatches ?? [],
      });
    }

    if (
      input.expectedRevision !== undefined &&
      existing &&
      prevMotionMeta &&
      input.expectedRevision !== currentRevision
    ) {
      const deltas = (prevMotionMeta.recentUserPatches ?? []).filter(
        (p) => p.revision > input.expectedRevision!,
      );
      throw createVersionConflictError({
        artifactId: params.artifactId,
        expectedRevision: input.expectedRevision,
        currentRevision,
        recentUserPatches: deltas,
      });
    }

    const { motionLocks } = existing
      ? await readMotionLocksForArtifact(
          params.projectId,
          params.artifactId,
          manifest,
          existing,
          params.homeDir,
        )
      : {
          motionLocks: { compositions: [], elements: [], tracks: [] } satisfies MotionLocks,
        };

    if (existing) {
      assertMotionArtifactUnlocked(manifest, existing, motionLocks);
    }

    const prevOutline =
      existing && fsSync.existsSync(path.join(artifactDir, 'index.html')) && prevMotionMeta
        ? (
            await parseMotionProjectOutline({
              artifactDir,
              motionMeta: prevMotionMeta,
              motionLocks,
            })
          ).outline
        : [];

    const stagedWrites: Array<{ relPath: string; content: string }> = [];
    for (const [rawPath, rawContent] of fileEntries) {
      if (typeof rawContent !== 'string') {
        throw new StoreError(400, `File content for "${rawPath}" must be a string.`);
      }
      const safeRel = normalizeSafeRelPath(rawPath, 'Motion file path');
      if (isReservedMotionSidecarPath(safeRel)) {
        throw new StoreError(
          400,
          `Reserved Motion sidecar path "${safeRel}" cannot be written directly.`,
        );
      }
      if (!isTextSourceExtension(safeRel) && safeRel.startsWith('assets/media/')) {
        const destAbs = path.join(artifactDir, ...safeRel.split('/'));
        if (fsSync.existsSync(destAbs)) {
          throw new StoreError(
            400,
            `Media file "${safeRel}" is immutable and cannot be overwritten in-place. Use POST .../video-motion/media to import immutable assets.`,
            'IMMUTABLE_MEDIA_VIOLATION',
          );
        }
      }

      const nextContent = safeRel.endsWith('.html') ? stampHfIdsInPlace(rawContent) : rawContent;
      if (existing && safeRel.endsWith('.html')) {
        const matchingComp = prevOutline.find((c) => c.filePath === safeRel);
        const compId = matchingComp?.compositionId ?? path.posix.basename(safeRel, '.html');
        const prevContent = await fs
          .readFile(path.join(artifactDir, ...safeRel.split('/')), 'utf8')
          .catch(() => null);
        if (prevContent !== null && prevContent !== nextContent) {
          assertCompositionUnlocked(compId, safeRel, motionLocks);
          await assertLockedElementsPreservedInCompositionHtml({
            compositionId: compId,
            previousHtml: prevContent,
            nextHtml: nextContent,
            motionLocks,
          });
        }
      }
      stagedWrites.push({ relPath: safeRel, content: nextContent });
    }

    const validatedRefs =
      input.refs !== undefined
        ? validateArtifactRefs(manifest, { id: params.artifactId, kind: 'motion' }, input.refs)
        : existing?.refs;

    await fs.mkdir(artifactDir, { recursive: true });
    for (const item of stagedWrites) {
      await writeFileAtomic(path.join(artifactDir, ...item.relPath.split('/')), item.content);
    }

    if (!fsSync.existsSync(path.join(artifactDir, 'hyperframes.json'))) {
      await writeFileAtomic(
        path.join(artifactDir, 'hyperframes.json'),
        DEFAULT_HYPERFRAMES_CONFIG_JSON,
      );
    }

    if (!fsSync.existsSync(path.join(artifactDir, 'index.html'))) {
      const starter = buildMotionStarterFiles({
        title: input.title ?? existing?.title ?? params.artifactId,
        width: input.width,
        height: input.height,
        fps: input.fps,
      });
      for (const [relPath, content] of Object.entries(starter)) {
        const destAbs = path.join(artifactDir, ...relPath.split('/'));
        if (!fsSync.existsSync(destAbs)) {
          const toWrite = relPath.endsWith('.html') ? stampHfIdsInPlace(content) : content;
          await writeFileAtomic(destAbs, toWrite);
        }
      }
    }

    const now = new Date().toISOString();
    const nextRevision = prevMotionMeta ? prevMotionMeta.revision + 1 : 1;
    const width = input.width ?? prevMotionMeta?.width ?? 1920;
    const height = input.height ?? prevMotionMeta?.height ?? 1080;
    const fps = input.fps ?? prevMotionMeta?.fps ?? 30;
    const aspectPreset =
      input.aspectPreset?.trim() ||
      prevMotionMeta?.aspectPreset ||
      inferAspectPreset(width, height);

    const nextMeta: ArtifactMeta = {
      ...(existing ?? {}),
      id: params.artifactId,
      title:
        input.title !== undefined
          ? input.title.trim() || existing?.title || params.artifactId
          : existing?.title || params.artifactId,
      kind: 'motion',
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    if (input.pinned !== undefined) {
      if (input.pinned) nextMeta.pinned = true;
      else delete nextMeta.pinned;
    }
    if (input.description !== undefined) {
      if (input.description.trim()) nextMeta.description = input.description.trim();
      else delete nextMeta.description;
    }
    if (validatedRefs && validatedRefs.length > 0) {
      nextMeta.refs = validatedRefs;
    } else if (input.refs !== undefined) {
      delete nextMeta.refs;
    }

    if (existingIdx >= 0) {
      manifest.artifacts[existingIdx] = nextMeta;
    } else {
      manifest.artifacts.push(nextMeta);
    }
    manifest.updatedAt = now;
    await writeManifest(manifest, params.homeDir);

    const motionMeta: StoredMotionVibitMeta = {
      schemaVersion: 1,
      revision: nextRevision,
      rootCompositionId: prevMotionMeta?.rootCompositionId ?? 'root',
      width,
      height,
      fps,
      durationSec: prevMotionMeta?.durationSec ?? 6,
      aspectPreset,
      ...(prevMotionMeta?.brandSnapshot ? { brandSnapshot: prevMotionMeta.brandSnapshot } : {}),
      renders: prevMotionMeta?.renders ?? [],
      releases: prevMotionMeta?.releases ?? [],
      recentUserPatches: prevMotionMeta?.recentUserPatches ?? [],
      createdAt: prevMotionMeta?.createdAt ?? now,
      updatedAt: now,
    };

    const shouldMaterializeBrand =
      !existing ||
      input.refs !== undefined ||
      !fsSync.existsSync(path.join(artifactDir, 'assets', 'brand', 'brand-tokens.css'));
    if (shouldMaterializeBrand) {
      const brandRes = await materializeMotionBrandAssets({
        projectId: params.projectId,
        artifactId: params.artifactId,
        artifactDir,
        motionMeta,
        motionLocks,
        homeDir: params.homeDir,
      });
      if (brandRes.brandSnapshot) {
        motionMeta.brandSnapshot = brandRes.brandSnapshot;
      }
    }

    if (input.author === 'user') {
      const patchLog: MotionUserPatchSummary = {
        revision: nextRevision,
        at: now,
        author: 'user',
        op: 'upsert-files',
        summary: `Updated ${stagedWrites.map((w) => w.relPath).join(', ')}`,
      };
      motionMeta.recentUserPatches = [...(motionMeta.recentUserPatches ?? []), patchLog];
    }

    const parsedOutline = await parseMotionProjectOutline({
      artifactDir,
      motionMeta,
      motionLocks,
    });
    motionMeta.rootCompositionId = parsedOutline.rootCompositionId;
    motionMeta.width = input.width ?? parsedOutline.width;
    motionMeta.height = input.height ?? parsedOutline.height;
    motionMeta.durationSec = parsedOutline.durationSec;

    await writeMotionVibitMeta(artifactDir, motionMeta);
    if (!fsSync.existsSync(path.join(artifactDir, 'comments.json'))) {
      await writeArtifactComments(params.projectId, params.artifactId, [], params.homeDir);
    }

    nextMeta.summary = buildMotionSummary({ motionMeta, parsedOutline });
    manifest.updatedAt = now;
    await writeManifest(manifest, params.homeDir);

    const projectFiles = await listMotionProjectFiles(artifactDir);
    const inspect = await runMotionInspect({
      artifactDir,
      revision: nextRevision,
      outline: parsedOutline.outline,
      projectFiles,
      driver: params.driver,
    });

    return {
      meta: nextMeta,
      manifest,
      motionMeta,
      revision: nextRevision,
      outline: parsedOutline.outline,
      inspect,
    };
  });
}


