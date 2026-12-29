import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { unzipSync, zipSync, type Zippable } from 'fflate';
import {
  getArtifactArchivePath,
  getArtifactDir,
  getProjectArchivesDir,
  getProjectArtifactsDir,
  type ArchiveArtifactResult,
  type ArtifactMeta,
  type ProjectManifest,
} from '@antielement/shared';
import {
  StoreError,
  assertSafeIdOrThrow,
  isDesignSystemArtifactLocked,
  normalizeSafeRelPath,
  pruneArtifactThumbnailCache,
  readManifestOrThrow,
  withProjectLock,
  writeBufferAtomic,
  writeManifest,
} from './shared.js';
import {
  assertNoActiveMotionRender,
  cancelAndAwaitMotionRenderCleanup,
  MotionStreamArchiveService,
  readMotionLocksForArtifact,
} from '../videoMotion/index.js';

export const ARCHIVE_ALREADY_COMPRESSED_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.woff',
  '.woff2',
  '.zip',
  '.gz',
  '.br',
  '.mp4',
  '.webm',
]);

export const MAX_ARCHIVE_BYTES = 256 * 1024 * 1024;
export const MAX_ARCHIVE_FILES = 2000;
const MAX_ARCHIVE_DIR_DEPTH = 10;

/**
 * Finds ALL artifacts in `manifest.artifacts` (both active AND `archived: true`)
 * that still reference `targetArtifactId` via `refs` or legacy `designSystemId`.
 */
export function findInboundReferencingArtifacts(
  manifest: ProjectManifest,
  targetArtifactId: string,
): ArtifactMeta[] {
  return manifest.artifacts.filter((other) => {
    if (other.id === targetArtifactId) {
      return false;
    }
    const viaRefs = (other.refs ?? []).some((r) => r.artifactId === targetArtifactId);
    const viaLegacyDs = other.designSystemId === targetArtifactId;
    return viaRefs || viaLegacyDs;
  });
}

export function assertNoInboundReferences(
  manifest: ProjectManifest,
  targetArtifactId: string,
  action: 'delete' | 'archive',
): void {
  const referencing = findInboundReferencingArtifacts(manifest, targetArtifactId);
  if (referencing.length > 0) {
    const labels = referencing
      .map((a) => `"${a.title}" (${a.id}${a.archived ? ', archived' : ''})`)
      .join(', ');
    throw new StoreError(
      409,
      `Cannot ${action} artifact "${targetArtifactId}" because it is referenced by: ${labels}. Unlink those references first.`,
      'ARTIFACT_REFERENCED_BY_OTHERS',
    );
  }
}

async function collectArtifactFilesForArchive(
  artifactDir: string,
): Promise<{ entries: Zippable; originalBytes: number; fileCount: number }> {
  const entries: Zippable = {};
  let originalBytes = 0;
  let fileCount = 0;

  async function walk(currentDir: string, relDir: string, depth: number): Promise<void> {
    if (depth > MAX_ARCHIVE_DIR_DEPTH) {
      throw new StoreError(400, 'Artifact directory nesting exceeds archive depth limit.');
    }
    const dirEntries = await fs.readdir(currentDir, { withFileTypes: true });
    for (const entry of dirEntries) {
      if (entry.name === '.DS_Store' || entry.name.endsWith('.tmp')) {
        continue;
      }
      const absPath = path.join(currentDir, entry.name);
      const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await walk(absPath, relPath, depth + 1);
      } else if (entry.isFile()) {
        fileCount += 1;
        if (fileCount > MAX_ARCHIVE_FILES) {
          throw new StoreError(
            400,
            `Artifact exceeds ${MAX_ARCHIVE_FILES} file archive limit.`,
            'ARCHIVE_QUOTA_EXCEEDED',
          );
        }
        const stat = await fs.stat(absPath);
        if (originalBytes + stat.size > MAX_ARCHIVE_BYTES) {
          throw new StoreError(
            400,
            `Artifact exceeds ${MAX_ARCHIVE_BYTES} bytes (256 MiB) archive size limit.`,
            'ARCHIVE_QUOTA_EXCEEDED',
          );
        }
        const buf = await fs.readFile(absPath);
        originalBytes += buf.byteLength;
        if (originalBytes > MAX_ARCHIVE_BYTES) {
          throw new StoreError(
            400,
            `Artifact exceeds ${MAX_ARCHIVE_BYTES} bytes (256 MiB) archive size limit.`,
            'ARCHIVE_QUOTA_EXCEEDED',
          );
        }
        const ext = path.posix.extname(entry.name).toLowerCase();
        const level = ARCHIVE_ALREADY_COMPRESSED_EXTS.has(ext) ? 0 : 9;
        entries[relPath] = [new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), { level }];
      }
    }
  }

  await walk(artifactDir, '', 0);
  return { entries, originalBytes, fileCount };
}

export async function archiveArtifact(
  projectId: string,
  artifactId: string,
  homeDir?: string,
): Promise<ArchiveArtifactResult & { manifest: ProjectManifest }> {
  assertSafeIdOrThrow(artifactId, 'artifactId');

  return withProjectLock(projectId, homeDir, async () => {
    const manifest = await readManifestOrThrow(projectId, homeDir);
    const index = manifest.artifacts.findIndex((a) => a.id === artifactId);
    if (index < 0) {
      throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
    }
    const existing = manifest.artifacts[index]!;
    if (isDesignSystemArtifactLocked(manifest, existing)) {
      throw new StoreError(
        423,
        `Artifact "${artifactId}" is locked. Unlock it before archiving.`,
      );
    }
    if (existing.kind === 'motion') {
      const { motionLocks } = await readMotionLocksForArtifact(
        projectId,
        artifactId,
        manifest,
        existing,
        homeDir,
      );
      if (motionLocks.artifact) {
        throw new StoreError(
          423,
          `Artifact "${artifactId}" is locked. Unlock it before archiving.`,
        );
      }
      assertNoActiveMotionRender(projectId, artifactId, 'archive', homeDir);
    }

    const archivePath = getArtifactArchivePath(projectId, artifactId, homeDir);
    if (existing.archived) {
      const stat = await fs.stat(archivePath).catch(() => null);
      if (!stat || !stat.isFile()) {
        throw new StoreError(
          404,
          `Archive file for artifact "${artifactId}" is missing on disk.`,
        );
      }
      const originalBytes = existing.archiveOriginalBytes ?? stat.size;
      const compressedBytes = existing.archiveCompressedBytes ?? stat.size;
      return {
        meta: existing,
        manifest,
        originalBytes,
        compressedBytes,
        savedBytes: Math.max(0, originalBytes - compressedBytes),
      };
    }

    assertNoInboundReferences(manifest, artifactId, 'archive');

    const artifactDir = getArtifactDir(projectId, artifactId, homeDir);
    const dirStat = await fs.stat(artifactDir).catch(() => null);
    if (!dirStat || !dirStat.isDirectory()) {
      throw new StoreError(404, `Artifact directory for "${artifactId}" is missing.`);
    }

    await fs.mkdir(getProjectArchivesDir(projectId, homeDir), { recursive: true });
    let originalBytes = 0;
    let compressedBytes = 0;
    if (existing.kind === 'motion') {
      const streamed = await MotionStreamArchiveService.archiveDirectoryToZip(
        artifactDir,
        archivePath,
      );
      originalBytes = streamed.originalBytes;
      compressedBytes = streamed.compressedBytes;
    } else {
      // Enforce symmetric MAX_ARCHIVE_FILES & MAX_ARCHIVE_BYTES BEFORE modifying manifest or deleting artifactDir!
      const collected = await collectArtifactFilesForArchive(artifactDir);
      const zipped = zipSync(collected.entries);
      const zipBuffer = Buffer.from(zipped.buffer, zipped.byteOffset, zipped.byteLength);
      originalBytes = collected.originalBytes;
      compressedBytes = zipBuffer.byteLength;
      await writeBufferAtomic(archivePath, zipBuffer);
    }

    const now = new Date().toISOString();
    const updated: ArtifactMeta = {
      ...existing,
      archived: true,
      archivedAt: now,
      archiveOriginalBytes: originalBytes,
      archiveCompressedBytes: compressedBytes,
    };

    manifest.artifacts[index] = updated;
    manifest.updatedAt = now;
    await writeManifest(manifest, homeDir);

    await fs.rm(artifactDir, { recursive: true, force: true });
    await pruneArtifactThumbnailCache(projectId, artifactId, homeDir);

    return {
      meta: updated,
      manifest,
      originalBytes,
      compressedBytes,
      savedBytes: Math.max(0, originalBytes - compressedBytes),
    };
  });
}

export async function unarchiveArtifact(
  projectId: string,
  artifactId: string,
  homeDir?: string,
): Promise<{ meta: ArtifactMeta; manifest: ProjectManifest }> {
  assertSafeIdOrThrow(artifactId, 'artifactId');

  return withProjectLock(projectId, homeDir, async () => {
    const manifest = await readManifestOrThrow(projectId, homeDir);
    const index = manifest.artifacts.findIndex((a) => a.id === artifactId);
    if (index < 0) {
      throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
    }
    const existing = manifest.artifacts[index]!;
    if (!existing.archived) {
      return { meta: existing, manifest };
    }

    const archivePath = getArtifactArchivePath(projectId, artifactId, homeDir);
    const artifactsRoot = getProjectArtifactsDir(projectId, homeDir);
    const artifactDir = getArtifactDir(projectId, artifactId, homeDir);

    if (existing.kind === 'motion') {
      await MotionStreamArchiveService.restoreZipToDirectory(
        archivePath,
        artifactDir,
        artifactsRoot,
      );
    } else {
      let zipBuf: Buffer;
      try {
        zipBuf = await fs.readFile(archivePath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          throw new StoreError(
            404,
            `Archive file for artifact "${artifactId}" is missing on disk.`,
          );
        }
        throw error;
      }

      let extracted: Record<string, Uint8Array>;
      try {
        extracted = unzipSync(new Uint8Array(zipBuf.buffer, zipBuf.byteOffset, zipBuf.byteLength));
      } catch (error) {
        throw new StoreError(
          400,
          `Failed to decompress archive for "${artifactId}": ${error instanceof Error ? error.message : String(error)}`,
        );
      }

      const fileEntries: Array<{ relPath: string; data: Uint8Array }> = [];
      let totalBytes = 0;
      for (const [rawName, data] of Object.entries(extracted)) {
        if (!rawName || rawName.endsWith('/')) {
          continue;
        }
        const safeRel = normalizeSafeRelPath(rawName, 'Archive entry path');
        totalBytes += data.byteLength;
        if (fileEntries.length + 1 > MAX_ARCHIVE_FILES) {
          throw new StoreError(
            400,
            `Archive exceeds ${MAX_ARCHIVE_FILES} file limit.`,
            'ARCHIVE_QUOTA_EXCEEDED',
          );
        }
        if (totalBytes > MAX_ARCHIVE_BYTES) {
          throw new StoreError(
            400,
            `Archive exceeds ${MAX_ARCHIVE_BYTES} bytes (256 MiB) maximum uncompressed size limit.`,
            'ARCHIVE_QUOTA_EXCEEDED',
          );
        }
        fileEntries.push({ relPath: safeRel, data });
      }

      const tempRestoreDir = path.join(
        artifactsRoot,
        `.restore-${artifactId}-${process.pid}-${crypto.randomUUID().slice(0, 8)}`,
      );

      await fs.mkdir(tempRestoreDir, { recursive: true });
      try {
        for (const item of fileEntries) {
          const destPath = path.join(tempRestoreDir, ...item.relPath.split('/'));
          await fs.mkdir(path.dirname(destPath), { recursive: true });
          await fs.writeFile(destPath, item.data);
        }
        await fs.rm(artifactDir, { recursive: true, force: true });
        await fs.rename(tempRestoreDir, artifactDir);
      } catch (error) {
        await fs.rm(tempRestoreDir, { recursive: true, force: true }).catch(() => {});
        throw error;
      }
    }

    const now = new Date().toISOString();
    const updated: ArtifactMeta = { ...existing };
    delete updated.archived;
    delete updated.archivedAt;
    delete updated.archiveOriginalBytes;
    delete updated.archiveCompressedBytes;

    manifest.artifacts[index] = updated;
    manifest.updatedAt = now;
    await writeManifest(manifest, homeDir);
    await fs.rm(archivePath, { force: true }).catch(() => {});

    return { meta: updated, manifest };
  });
}

export async function deleteArtifact(
  projectId: string,
  artifactId: string,
  homeDir?: string,
): Promise<ProjectManifest> {
  assertSafeIdOrThrow(artifactId, 'artifactId');

  return withProjectLock(projectId, homeDir, async () => {
    const manifest = await readManifestOrThrow(projectId, homeDir);
    const target = manifest.artifacts.find((a) => a.id === artifactId);
    if (!target) {
      throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
    }
    if (isDesignSystemArtifactLocked(manifest, target)) {
      throw new StoreError(
        423,
        `Artifact "${artifactId}" is locked. Unlock it before deleting.`,
      );
    }
    if (target.kind === 'motion') {
      const { motionLocks } = await readMotionLocksForArtifact(
        projectId,
        artifactId,
        manifest,
        target,
        homeDir,
      );
      if (motionLocks.artifact) {
        throw new StoreError(
          423,
          `Artifact "${artifactId}" is locked. Unlock it before deleting.`,
        );
      }
    }

    assertNoInboundReferences(manifest, artifactId, 'delete');

    if (target.kind === 'motion') {
      await cancelAndAwaitMotionRenderCleanup(projectId, artifactId, homeDir);
    }

    manifest.artifacts = manifest.artifacts.filter((a) => a.id !== artifactId);
    if (manifest.primaryDesignSystemId === artifactId) {
      delete manifest.primaryDesignSystemId;
    }
    manifest.updatedAt = new Date().toISOString();
    await writeManifest(manifest, homeDir);
    await fs.rm(getArtifactDir(projectId, artifactId, homeDir), { recursive: true, force: true });
    await fs.rm(getArtifactArchivePath(projectId, artifactId, homeDir), { force: true });
    await pruneArtifactThumbnailCache(projectId, artifactId, homeDir);

    return manifest;
  });
}
