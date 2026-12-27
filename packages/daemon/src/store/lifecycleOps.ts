import crypto from 'node:crypto';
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
  isDesignSystemArtifactLocked,
  normalizeSafeRelPath,
  pruneArtifactThumbnailCache,
  readManifestOrThrow,
  withProjectLock,
  withSortedProjectLocks,
  writeBufferAtomic,
  writeFileAtomic,
  writeManifest,
} from './shared.js';

export * from './archiveOps.js';

async function copyDirectoryRecursive(sourceDir: string, targetDir: string): Promise<void> {
  await fs.mkdir(targetDir, { recursive: true });
  const entries = await fs.readdir(sourceDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === '.DS_Store' || entry.name.endsWith('.tmp')) {
      continue;
    }
    const srcPath = path.join(sourceDir, entry.name);
    const dstPath = path.join(targetDir, entry.name);
    if (entry.isDirectory()) {
      await copyDirectoryRecursive(srcPath, dstPath);
    } else if (entry.isFile()) {
      await fs.copyFile(srcPath, dstPath);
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
  await writeBufferAtomic(targetArchivePath, outBuf);
  return { compressedBytes: outBuf.byteLength };
}

function allocateDuplicateArtifactId(baseId: string, existingIds: Set<string>): string {
  const firstCandidate = `${baseId}-copy`;
  if (!existingIds.has(firstCandidate)) {
    return firstCandidate;
  }
  let suffix = 2;
  while (existingIds.has(`${baseId}-copy-${suffix}`)) {
    suffix += 1;
  }
  return `${baseId}-copy-${suffix}`;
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

    const existingIds = new Set(manifest.artifacts.map((a) => a.id));
    let newArtifactId: string;
    if (input.targetArtifactId !== undefined && input.targetArtifactId.trim().length > 0) {
      newArtifactId = input.targetArtifactId.trim();
      assertSafeIdOrThrow(newArtifactId, 'targetArtifactId');
      if (existingIds.has(newArtifactId)) {
        throw new StoreError(
          409,
          `Artifact "${newArtifactId}" already exists in project "${projectId}".`,
        );
      }
    } else {
      newArtifactId = allocateDuplicateArtifactId(artifactId, existingIds);
    }

    const now = new Date().toISOString();
    const newTitle = input.title?.trim() || `${sourceMeta.title} (Copy)`;
    let nextCompressedBytes = sourceMeta.archiveCompressedBytes;

    if (sourceMeta.archived) {
      const sourceArchivePath = getArtifactArchivePath(projectId, artifactId, homeDir);
      const stat = await fs.stat(sourceArchivePath).catch(() => null);
      if (!stat || !stat.isFile()) {
        throw new StoreError(404, `Archive file for "${artifactId}" is missing on disk.`);
      }
      const targetArchivePath = getArtifactArchivePath(projectId, newArtifactId, homeDir);
      await fs.mkdir(getProjectArchivesDir(projectId, homeDir), { recursive: true });
      const copied = await copyArchiveWithRewrittenArtifactId(
        sourceArchivePath,
        targetArchivePath,
        newArtifactId,
      );
      nextCompressedBytes = copied.compressedBytes;
    } else {
      const sourceDir = getArtifactDir(projectId, artifactId, homeDir);
      const stat = await fs.stat(sourceDir).catch(() => null);
      if (!stat || !stat.isDirectory()) {
        throw new StoreError(404, `Artifact directory for "${artifactId}" is missing.`);
      }
      const artifactsRoot = getProjectArtifactsDir(projectId, homeDir);
      const targetDir = getArtifactDir(projectId, newArtifactId, homeDir);
      const tempDir = path.join(
        artifactsRoot,
        `.dup-${newArtifactId}-${process.pid}-${crypto.randomUUID().slice(0, 8)}`,
      );
      try {
        await copyDirectoryRecursive(sourceDir, tempDir);
        await rewriteCopiedArtifactMetadataFiles(tempDir, newArtifactId);
        await fs.rm(targetDir, { recursive: true, force: true });
        await fs.rename(tempDir, targetDir);
      } catch (error) {
        await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
        throw error;
      }
    }

    const duplicatedMeta: ArtifactMeta = {
      ...structuredClone(sourceMeta),
      id: newArtifactId,
      title: newTitle,
      ...(nextCompressedBytes !== undefined
        ? { archiveCompressedBytes: nextCompressedBytes }
        : {}),
      createdAt: now,
      updatedAt: now,
    };
    delete duplicatedMeta.locked;
    delete duplicatedMeta.primaryDesignSystem;

    manifest.artifacts.push(duplicatedMeta);
    manifest.updatedAt = now;
    await writeManifest(manifest, homeDir);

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

    const targetIds = new Set(targetManifest.artifacts.map((a) => a.id));
    let destArtifactId: string;
    if (input.targetArtifactId !== undefined && input.targetArtifactId.trim().length > 0) {
      destArtifactId = input.targetArtifactId.trim();
      assertSafeIdOrThrow(destArtifactId, 'targetArtifactId');
      if (targetIds.has(destArtifactId)) {
        throw new StoreError(
          409,
          `Artifact "${destArtifactId}" already exists in target project "${targetProjectId}".`,
        );
      }
    } else if (!targetIds.has(artifactId)) {
      destArtifactId = artifactId;
    } else {
      let suffix = 2;
      while (targetIds.has(`${artifactId}-${suffix}`)) {
        suffix += 1;
      }
      destArtifactId = `${artifactId}-${suffix}`;
    }

    const now = new Date().toISOString();
    let committedTargetPath: string | null = null;
    let nextCompressedBytes = sourceMeta.archiveCompressedBytes;

    try {
      if (sourceMeta.archived) {
        const sourceArchivePath = getArtifactArchivePath(sourceProjectId, artifactId, homeDir);
        const stat = await fs.stat(sourceArchivePath).catch(() => null);
        if (!stat || !stat.isFile()) {
          throw new StoreError(404, `Archive file for "${artifactId}" is missing on disk.`);
        }
        await fs.mkdir(getProjectArchivesDir(targetProjectId, homeDir), { recursive: true });
        const targetArchivePath = getArtifactArchivePath(targetProjectId, destArtifactId, homeDir);
        const copied = await copyArchiveWithRewrittenArtifactId(
          sourceArchivePath,
          targetArchivePath,
          destArtifactId,
        );
        committedTargetPath = targetArchivePath;
        nextCompressedBytes = copied.compressedBytes;
      } else {
        const sourceDir = getArtifactDir(sourceProjectId, artifactId, homeDir);
        const stat = await fs.stat(sourceDir).catch(() => null);
        if (!stat || !stat.isDirectory()) {
          throw new StoreError(404, `Artifact directory for "${artifactId}" is missing.`);
        }
        const targetArtifactsRoot = getProjectArtifactsDir(targetProjectId, homeDir);
        await fs.mkdir(targetArtifactsRoot, { recursive: true });
        const targetDir = getArtifactDir(targetProjectId, destArtifactId, homeDir);
        const tempDir = path.join(
          targetArtifactsRoot,
          `.move-${destArtifactId}-${process.pid}-${crypto.randomUUID().slice(0, 8)}`,
        );
        try {
          await copyDirectoryRecursive(sourceDir, tempDir);
          await rewriteCopiedArtifactMetadataFiles(tempDir, destArtifactId);
          await fs.rm(targetDir, { recursive: true, force: true });
          await fs.rename(tempDir, targetDir);
          committedTargetPath = targetDir;
        } catch (error) {
          await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
          throw error;
        }
      }

      const movedMeta: ArtifactMeta = {
        ...structuredClone(sourceMeta),
        id: destArtifactId,
        ...(nextCompressedBytes !== undefined
          ? { archiveCompressedBytes: nextCompressedBytes }
          : {}),
        updatedAt: now,
      };
      delete movedMeta.primaryDesignSystem;

      targetManifest.artifacts.push(movedMeta);
      targetManifest.updatedAt = now;
      await writeManifest(targetManifest, homeDir);

      // Commit target first, then remove from source manifest and source directory/archive.
      sourceManifest.artifacts.splice(sourceIndex, 1);
      if (sourceManifest.primaryDesignSystemId === artifactId) {
        delete sourceManifest.primaryDesignSystemId;
      }
      sourceManifest.updatedAt = now;
      await writeManifest(sourceManifest, homeDir);

      await fs.rm(getArtifactDir(sourceProjectId, artifactId, homeDir), {
        recursive: true,
        force: true,
      });
      await fs.rm(getArtifactArchivePath(sourceProjectId, artifactId, homeDir), { force: true });
      await pruneArtifactThumbnailCache(sourceProjectId, artifactId, homeDir);

      return {
        meta: movedMeta,
        sourceProjectId,
        targetProjectId,
        sourceManifest,
        targetManifest,
      };
    } catch (error) {
      if (committedTargetPath) {
        await fs.rm(committedTargetPath, { recursive: true, force: true }).catch(() => {});
      }
      throw error;
    }
  });
}
