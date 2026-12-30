import fs from 'node:fs/promises';
import path from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import {
  getArtifactArchivePath,
  getArtifactDir,
  getProjectArchivesDir,
  getProjectArtifactsDir,
  type ArtifactMeta,
  type CommentItem,
  type DuplicateArtifactInput,
  type MoveArtifactInput,
  type ProjectManifest,
} from '@antielement/shared';
import {
  ARCHIVE_ALREADY_COMPRESSED_EXTS,
  findInboundReferencingArtifacts,
} from './archiveOps.js';
import {
  StoreError,
  assertSafeIdOrThrow,
  findArtifactIdConflict,
  isDesignSystemArtifactLocked,
  normalizeSafeRelPath,
  pruneArtifactThumbnailCache,
  readManifestOrThrow,
  withProjectLock,
  withSortedProjectLocks,
  writeFileAtomic,
  writeManifest,
} from './shared.js';
import {
  assertNoActiveMotionRender,
  copyFileIsolatedCow,
  MOTION_RENDER_SNAPSHOTS_DIRNAME,
  MotionStreamArchiveService,
  readMotionLocksForArtifact,
} from '../videoMotion/index.js';

export * from './archiveOps.js';

async function copyDirectoryRecursive(
  sourceDir: string,
  targetDir: string,
  skipMotionSnapshots = false,
): Promise<void> {
  await fs.mkdir(targetDir, { recursive: true });
  const entries = await fs.readdir(sourceDir, { withFileTypes: true });
  for (const entry of entries) {
    if (
      entry.name === '.DS_Store' ||
      entry.name.endsWith('.tmp') ||
      (skipMotionSnapshots && entry.name === MOTION_RENDER_SNAPSHOTS_DIRNAME)
    ) {
      continue;
    }
    const srcPath = path.join(sourceDir, entry.name);
    const dstPath = path.join(targetDir, entry.name);
    if (entry.isDirectory()) {
      await copyDirectoryRecursive(srcPath, dstPath, skipMotionSnapshots);
    } else if (entry.isFile()) {
      if (skipMotionSnapshots) {
        await copyFileIsolatedCow(srcPath, dstPath);
      } else {
        await fs.copyFile(srcPath, dstPath);
      }
    }
  }
}

function rewriteCommentsJsonContent(rawJson: string, nextArtifactId: string): string | null {
  try {
    const parsed = JSON.parse(rawJson) as unknown;
    if (!Array.isArray(parsed)) {
      return null;
    }
    const updated = (parsed as CommentItem[]).map((item) => ({
      ...item,
      artifactId: nextArtifactId,
    }));
    return JSON.stringify(updated, null, 2) + '\n';
  } catch {
    return null;
  }
}

function rewriteArtifactFontsJsonContent(rawJson: string, nextArtifactId: string): string | null {
  try {
    const parsed = JSON.parse(rawJson) as {
      version?: number;
      updatedAt?: string;
      fonts?: Array<Record<string, unknown>>;
    };
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.fonts)) {
      return null;
    }
    const fonts = parsed.fonts.map((f) =>
      f && typeof f === 'object' && 'artifactId' in f
        ? { ...f, artifactId: nextArtifactId }
        : f,
    );
    return JSON.stringify({ ...parsed, fonts }, null, 2) + '\n';
  } catch {
    return null;
  }
}

async function rewriteCopiedArtifactMetadataFiles(
  artifactDir: string,
  nextArtifactId: string,
): Promise<void> {
  const commentsPath = path.join(artifactDir, 'comments.json');
  const rawComments = await fs.readFile(commentsPath, 'utf8').catch(() => null);
  if (rawComments !== null) {
    const rewritten = rewriteCommentsJsonContent(rawComments, nextArtifactId);
    if (rewritten !== null) {
      await writeFileAtomic(commentsPath, rewritten);
    }
  }

  const fontsManifestPath = path.join(artifactDir, 'fonts', 'fonts.json');
  const rawFonts = await fs.readFile(fontsManifestPath, 'utf8').catch(() => null);
  if (rawFonts !== null) {
    const rewrittenFonts = rewriteArtifactFontsJsonContent(rawFonts, nextArtifactId);
    if (rewrittenFonts !== null) {
      await writeFileAtomic(fontsManifestPath, rewrittenFonts);
    }
  }
}

async function copyArchiveWithRewrittenArtifactId(
  sourceArchivePath: string,
  targetArchivePath: string,
  nextArtifactId: string,
): Promise<{ compressedBytes: number }> {
  const zipBuf = await fs.readFile(sourceArchivePath);
  const extracted = unzipSync(new Uint8Array(zipBuf.buffer, zipBuf.byteOffset, zipBuf.byteLength));
  const outEntries: Zippable = {};
  for (const [entryName, data] of Object.entries(extracted)) {
    if (!entryName || entryName.endsWith('/')) {
      continue;
    }
    const norm = normalizeSafeRelPath(entryName, 'Archive entry path');
    let nextBytes = data;
    if (norm === 'comments.json') {
      const rewritten = rewriteCommentsJsonContent(strFromU8(data), nextArtifactId);
      if (rewritten !== null) {
        nextBytes = strToU8(rewritten);
      }
    } else if (norm === 'fonts/fonts.json') {
      const rewritten = rewriteArtifactFontsJsonContent(strFromU8(data), nextArtifactId);
      if (rewritten !== null) {
        nextBytes = strToU8(rewritten);
      }
    }
    const ext = path.posix.extname(norm).toLowerCase();
    const level = ARCHIVE_ALREADY_COMPRESSED_EXTS.has(ext) ? 0 : 9;
    outEntries[norm] = [nextBytes, { level }];
  }
  const zipped = zipSync(outEntries);
  const outBuf = Buffer.from(zipped.buffer, zipped.byteOffset, zipped.byteLength);
  await fs.writeFile(targetArchivePath, outBuf, { flag: 'wx' });
  return { compressedBytes: outBuf.byteLength };
}

// IDs travel between case-sensitive and case-insensitive volumes. Never delete an
// existing destination, even if it is missing from the manifest.
async function allocateDestination(
  manifest: ProjectManifest, base: string, requested?: string, homeDir?: string,
): Promise<string> {
  const explicit = requested?.trim();
  if (explicit) assertSafeIdOrThrow(explicit, 'targetArtifactId');
  const exists = (file: string) => fs.lstat(file).then(() => true, error => {
    if (error.code === 'ENOENT') return false;
    throw error;
  });
  for (let n = 1; ; n++) {
    const id = explicit || (n === 1 ? base : `${base}-${n}`);
    if (!findArtifactIdConflict(manifest, id) &&
        !(await exists(getArtifactDir(manifest.id, id, homeDir))) &&
        !(await exists(getArtifactArchivePath(manifest.id, id, homeDir)))) return id;
    if (explicit) throw new StoreError(409, `Artifact "${id}" already exists in "${manifest.id}".`);
  }
}

async function stageArtifact(
  projectId: string,
  source: ArtifactMeta,
  targetProject: string,
  id: string,
  mode: 'duplicate' | 'move',
  homeDir?: string,
) {
  if (source.archived) {
    const sourcePath = getArtifactArchivePath(projectId, source.id, homeDir);
    const dest = getArtifactArchivePath(targetProject, id, homeDir);
    await fs.mkdir(getProjectArchivesDir(targetProject, homeDir), { recursive: true });
    if (source.kind === 'motion') {
      const targetRoot = getProjectArtifactsDir(targetProject, homeDir);
      await fs.mkdir(targetRoot, { recursive: true });
      const workRoot = await fs.mkdtemp(path.join(targetRoot, '.motion-arch-'));
      const unpackedDir = path.join(workRoot, 'unpacked');
      const filteredDir = path.join(workRoot, 'filtered');
      try {
        await MotionStreamArchiveService.restoreZipToDirectory(sourcePath, unpackedDir, workRoot);
        let dirToZip = unpackedDir;
        if (mode === 'duplicate') {
          await MotionStreamArchiveService.copyMotionDirectoryForDuplicate(
            unpackedDir,
            filteredDir,
          );
          dirToZip = filteredDir;
        } else {
          await rewriteCopiedArtifactMetadataFiles(unpackedDir, id);
        }
        const { compressedBytes } = await MotionStreamArchiveService.archiveDirectoryToZip(
          dirToZip,
          dest,
        );
        return { dest, compressedBytes };
      } finally {
        await fs.rm(workRoot, { recursive: true, force: true }).catch(() => {});
      }
    }
    const { compressedBytes } = await copyArchiveWithRewrittenArtifactId(sourcePath, dest, id);
    return { dest, compressedBytes };
  }
  const root = getProjectArtifactsDir(targetProject, homeDir);
  await fs.mkdir(root, { recursive: true });
  const temp = await fs.mkdtemp(path.join(root, '.copy-'));
  const dest = getArtifactDir(targetProject, id, homeDir);
  try {
    if (source.kind === 'motion' && mode === 'duplicate') {
      await MotionStreamArchiveService.copyMotionDirectoryForDuplicate(
        getArtifactDir(projectId, source.id, homeDir),
        temp,
      );
    } else {
      await copyDirectoryRecursive(
        getArtifactDir(projectId, source.id, homeDir),
        temp,
        source.kind === 'motion',
      );
      await rewriteCopiedArtifactMetadataFiles(temp, id);
    }
    await fs.rename(temp, dest);
    return { dest, compressedBytes: undefined };
  } catch (error) {
    await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

async function publishCopy(
  manifest: ProjectManifest,
  meta: ArtifactMeta,
  sourceProjectId: string,
  source: ArtifactMeta,
  mode: 'duplicate' | 'move',
  homeDir?: string,
) {
  const { dest, compressedBytes } = await stageArtifact(
    sourceProjectId,
    source,
    manifest.id,
    meta.id,
    mode,
    homeDir,
  );
  if (compressedBytes !== undefined) meta.archiveCompressedBytes = compressedBytes;
  manifest.artifacts.push(meta);
  manifest.updatedAt = meta.updatedAt;
  try {
    await writeManifest(manifest, homeDir);
  } catch (error) {
    // Roll back only our unpublished copy. After publication it can be the sole copy.
    await fs.rm(dest, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

export async function duplicateArtifact(
  projectId: string,
  artifactId: string,
  input: DuplicateArtifactInput = {},
  homeDir?: string,
): Promise<{ meta: ArtifactMeta; manifest: ProjectManifest }> {
  assertSafeIdOrThrow(artifactId, 'artifactId');

  return withProjectLock(projectId, homeDir, async () => {
    const manifest = await readManifestOrThrow(projectId, homeDir);
    const sourceMeta = manifest.artifacts.find((a) => a.id === artifactId);
    if (!sourceMeta) {
      throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
    }

    const newArtifactId = await allocateDestination(
      manifest, artifactId + '-copy', input.targetArtifactId, homeDir,
    );
    const now = new Date().toISOString();
    const newTitle = input.title?.trim() || sourceMeta.title + ' (Copy)';
    const duplicatedMeta: ArtifactMeta = {
      ...structuredClone(sourceMeta),
      id: newArtifactId,
      title: newTitle,
      createdAt: now,
      updatedAt: now,
    };
    delete duplicatedMeta.locked;
    delete duplicatedMeta.primaryDesignSystem;
    if (duplicatedMeta.kind === 'motion' && duplicatedMeta.summary?.kind === 'motion') {
      delete duplicatedMeta.summary.latestRenderPath;
      duplicatedMeta.summary.releaseCount = 0;
    }

    await publishCopy(manifest, duplicatedMeta, projectId, sourceMeta, 'duplicate', homeDir);
    return { meta: duplicatedMeta, manifest };
  });
}

export async function moveArtifact(
  sourceProjectId: string,
  artifactId: string,
  input: MoveArtifactInput,
  homeDir?: string,
): Promise<{
  meta: ArtifactMeta;
  sourceProjectId: string;
  targetProjectId: string;
  sourceManifest: ProjectManifest;
  targetManifest: ProjectManifest;
}> {
  assertSafeIdOrThrow(sourceProjectId, 'projectId');
  assertSafeIdOrThrow(artifactId, 'artifactId');
  const targetProjectId =
    typeof input?.targetProjectId === 'string' ? input.targetProjectId.trim() : '';
  if (!targetProjectId) {
    throw new StoreError(400, 'targetProjectId is required.');
  }
  assertSafeIdOrThrow(targetProjectId, 'targetProjectId');
  if (sourceProjectId === targetProjectId) {
    throw new StoreError(400, 'targetProjectId must be different from source projectId.');
  }

  return withSortedProjectLocks([sourceProjectId, targetProjectId], homeDir, async () => {
    const [sourceManifest, targetManifest] = await Promise.all([
      readManifestOrThrow(sourceProjectId, homeDir),
      readManifestOrThrow(targetProjectId, homeDir),
    ]);

    const sourceIndex = sourceManifest.artifacts.findIndex((a) => a.id === artifactId);
    if (sourceIndex < 0) {
      throw new StoreError(
        404,
        `Artifact "${artifactId}" not found in project "${sourceProjectId}".`,
      );
    }
    const sourceMeta = sourceManifest.artifacts[sourceIndex]!;

    if (isDesignSystemArtifactLocked(sourceManifest, sourceMeta)) {
      throw new StoreError(
        423,
        `Artifact "${artifactId}" is locked. Unlock it before moving to another project.`,
      );
    }
    if (sourceMeta.kind === 'motion') {
      const { motionLocks } = await readMotionLocksForArtifact(
        sourceProjectId,
        artifactId,
        sourceManifest,
        sourceMeta,
        homeDir,
      );
      if (motionLocks.artifact) {
        throw new StoreError(
          423,
          `Artifact "${artifactId}" is locked. Unlock it before moving to another project.`,
        );
      }
      assertNoActiveMotionRender(sourceProjectId, artifactId, 'move', homeDir);
    }

    const hasOutboundRefs =
      (sourceMeta.refs?.length ?? 0) > 0 || Boolean(sourceMeta.designSystemId);
    const inboundRefs = findInboundReferencingArtifacts(sourceManifest, artifactId);
    if (hasOutboundRefs || inboundRefs.length > 0) {
      const reasons: string[] = [];
      if (hasOutboundRefs) {
        reasons.push('it still has outbound artifact references');
      }
      if (inboundRefs.length > 0) {
        const titles = inboundRefs
          .map((a) => `"${a.title}" (${a.id}${a.archived ? ', archived' : ''})`)
          .join(', ');
        reasons.push(`it is referenced by ${titles}`);
      }
      throw new StoreError(
        409,
        `Cannot move artifact "${artifactId}" out of project "${sourceProjectId}" because ${reasons.join(' and ')}. Unlink references first.`,
        'ARTIFACT_HAS_REFERENCES',
      );
    }

    const destArtifactId = await allocateDestination(
      targetManifest, artifactId, input.targetArtifactId, homeDir,
    );
    const now = new Date().toISOString();
    const movedMeta = { ...structuredClone(sourceMeta), id: destArtifactId, updatedAt: now };
    delete movedMeta.primaryDesignSystem;
    await publishCopy(targetManifest, movedMeta, sourceProjectId, sourceMeta, 'move', homeDir);

    sourceManifest.artifacts.splice(sourceIndex, 1);
    if (sourceManifest.primaryDesignSystemId === artifactId) delete sourceManifest.primaryDesignSystemId;
    sourceManifest.updatedAt = now;
    await writeManifest(sourceManifest, homeDir);

    // Both manifests have committed. A cleanup failure must never undo the move.
    const oldPath = sourceMeta.archived
      ? getArtifactArchivePath(sourceProjectId, artifactId, homeDir)
      : getArtifactDir(sourceProjectId, artifactId, homeDir);
    await fs.rm(oldPath, { recursive: true, force: true }).catch(error => {
      console.warn('Moved artifact retained its old files:', error);
    });
    await pruneArtifactThumbnailCache(sourceProjectId, artifactId, homeDir);
    return { meta: movedMeta, sourceProjectId, targetProjectId, sourceManifest, targetManifest };
  });
}
