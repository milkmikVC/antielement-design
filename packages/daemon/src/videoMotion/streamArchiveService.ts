import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Zip, ZipDeflate, ZipPassThrough } from 'fflate';
import { StoreError, writeFileAtomic } from '../store/shared.js';
import {
  copyFileIsolatedCow,
  MOTION_RENDER_SNAPSHOTS_DIRNAME,
  MOTION_VIBIT_META_FILENAME,
} from './storageAndLocks.js';
import {
  checkAvailableDiskSpace,
  closeWriteStream,
  extractEntryStreamToFile,
  MOTION_MAX_ARCHIVE_BYTES,
  MOTION_MAX_ARCHIVE_FILES,
  MOTION_MAX_DIR_DEPTH,
  MOTION_MAX_SINGLE_FILE_BYTES,
  readZipCentralDirectory,
  shouldExcludeFromMotionArchive,
  STREAM_CHUNK_BYTES,
  writeChunkWithBackpressure,
  type CentralDirEntry,
  type MotionArchiveOptions,
} from './zipCentralDirReader.js';

export {
  MOTION_MAX_ARCHIVE_BYTES,
  MOTION_MAX_ARCHIVE_FILES,
  MOTION_MAX_SINGLE_FILE_BYTES,
  type MotionArchiveOptions,
};

export const MOTION_STORE_PASSTHROUGH_EXTS = new Set([
  '.mp4',
  '.webm',
  '.mov',
  '.mkv',
  '.m4v',
  '.wav',
  '.mp3',
  '.m4a',
  '.aac',
  '.ogg',
  '.flac',
  '.woff',
  '.woff2',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.avif',
  '.zip',
  '.gz',
  '.br',
]);

export interface MotionArchiveWriteResult {
  originalBytes: number;
  compressedBytes: number;
  fileCount: number;
}

interface DiscoveredArchiveEntry {
  absPath: string;
  relPath: string;
  size: number;
}

async function collectMotionArchiveFileList(
  artifactDir: string,
  options: MotionArchiveOptions,
): Promise<{ files: DiscoveredArchiveEntry[]; totalBytes: number }> {
  const maxTotalBytes = options.maxTotalBytes ?? MOTION_MAX_ARCHIVE_BYTES;
  const maxSingleFileBytes = options.maxSingleFileBytes ?? MOTION_MAX_SINGLE_FILE_BYTES;
  const maxFileCount = options.maxFileCount ?? MOTION_MAX_ARCHIVE_FILES;

  const files: DiscoveredArchiveEntry[] = [];
  let totalBytes = 0;

  async function walk(curDir: string, relDir: string, depth: number): Promise<void> {
    if (depth > MOTION_MAX_DIR_DEPTH) {
      throw new StoreError(400, 'Motion artifact directory nesting exceeds archive depth limit.');
    }
    const dirEntries = await fs.readdir(curDir, { withFileTypes: true });
    for (const entry of dirEntries) {
      const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (shouldExcludeFromMotionArchive(relPath, options.excludeRenders)) {
        continue;
      }
      const absPath = path.join(curDir, entry.name);
      const lstat = await fs.lstat(absPath);
      if (lstat.isSymbolicLink()) {
        throw new StoreError(
          400,
          `Symbolic links are not allowed inside Motion artifact archives ("${relPath}").`,
          'UNSAFE_ARCHIVE_SYMLINK',
        );
      }
      if (lstat.isDirectory()) {
        await walk(absPath, relPath, depth + 1);
      } else if (lstat.isFile()) {
        if (files.length + 1 > maxFileCount) {
          throw new StoreError(
            400,
            `Motion artifact exceeds ${maxFileCount} file archive limit.`,
            'ARCHIVE_QUOTA_EXCEEDED',
          );
        }
        if (lstat.size > maxSingleFileBytes) {
          throw new StoreError(
            400,
            `File "${relPath}" exceeds ${maxSingleFileBytes} bytes single-file archive limit.`,
            'ARCHIVE_QUOTA_EXCEEDED',
          );
        }
        totalBytes += lstat.size;
        if (totalBytes > maxTotalBytes) {
          throw new StoreError(
            400,
            `Motion artifact exceeds ${maxTotalBytes} bytes archive limit.`,
            'ARCHIVE_QUOTA_EXCEEDED',
          );
        }
        files.push({ absPath, relPath, size: lstat.size });
      }
    }
  }

  await walk(artifactDir, '', 0);
  files.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return { files, totalBytes };
}

/**
 * Constant-low-memory streaming ZIP archiver & restorer for `kind === 'motion'` projects
 * (Plan Section 3.3). Uses `fflate.Zip` (`ZipPassThrough` for media/compressed assets,
 * `ZipDeflate` for text/code) writing directly to an atomic disk `WriteStream`.
 */
export class MotionStreamArchiveService {
  static async archiveDirectoryToZip(
    artifactDir: string,
    archivePath: string,
    options: MotionArchiveOptions = {},
  ): Promise<MotionArchiveWriteResult> {
    const { files, totalBytes } = await collectMotionArchiveFileList(artifactDir, options);
    const archivesDir = path.dirname(archivePath);
    await fs.mkdir(archivesDir, { recursive: true });
    await checkAvailableDiskSpace(archivesDir, totalBytes + 1024 * 1024);

    const tempArchivePath = `${archivePath}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`;
    const outStream = fsSync.createWriteStream(tempArchivePath);

    let compressedBytes = 0;
    let writeChain: Promise<void> = Promise.resolve();
    let streamError: unknown = null;

    const zip = new Zip((err, data) => {
      if (err) {
        streamError = err;
        return;
      }
      if (data && data.byteLength > 0) {
        compressedBytes += data.byteLength;
        const chunkCopy = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
        writeChain = writeChain.then(() => writeChunkWithBackpressure(outStream, chunkCopy));
      }
    });

    try {
      for (const file of files) {
        const ext = path.posix.extname(file.relPath).toLowerCase();
        const entryStream = MOTION_STORE_PASSTHROUGH_EXTS.has(ext)
          ? new ZipPassThrough(file.relPath)
          : new ZipDeflate(file.relPath, { level: 6 });

        zip.add(entryStream);

        if (file.size === 0) {
          entryStream.push(new Uint8Array(0), true);
          await writeChain;
          if (streamError) throw streamError;
          continue;
        }

        const reader = fsSync.createReadStream(file.absPath, {
          highWaterMark: STREAM_CHUNK_BYTES,
        });
        for await (const chunk of reader) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          entryStream.push(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), false);
          await writeChain;
          if (streamError) throw streamError;
        }
        entryStream.push(new Uint8Array(0), true);
        await writeChain;
        if (streamError) throw streamError;
      }

      zip.end();
      await writeChain;
      if (streamError) throw streamError;
      await closeWriteStream(outStream);
      await fs.rename(tempArchivePath, archivePath);

      const finalStat = await fs.stat(archivePath);
      return {
        originalBytes: totalBytes,
        compressedBytes: finalStat.size || compressedBytes,
        fileCount: files.length,
      };
    } catch (err) {
      zip.terminate();
      outStream.destroy();
      await fs.rm(tempArchivePath, { force: true }).catch(() => {});
      throw err;
    }
  }

  static async restoreZipToDirectory(
    archivePath: string,
    targetArtifactDir: string,
    artifactsRootDir: string,
    options: MotionArchiveOptions = {},
  ): Promise<{ restoredFiles: number; totalBytes: number }> {
    let stat: fsSync.Stats;
    try {
      stat = await fs.stat(archivePath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new StoreError(404, `Archive file "${path.basename(archivePath)}" is missing on disk.`);
      }
      throw err;
    }

    await fs.mkdir(artifactsRootDir, { recursive: true });
    const fh = await fs.open(archivePath, 'r');
    let entries: CentralDirEntry[];
    let totalUncompressedBytes: number;
    try {
      const parsed = await readZipCentralDirectory(fh, stat.size, options);
      entries = parsed.entries;
      totalUncompressedBytes = parsed.totalUncompressedBytes;
      await checkAvailableDiskSpace(artifactsRootDir, totalUncompressedBytes + 1024 * 1024);

      const tempRestoreDir = path.join(
        artifactsRootDir,
        `.restore-motion-${process.pid}-${crypto.randomUUID().slice(0, 8)}`,
      );
      const resolvedRestoreRoot = path.resolve(tempRestoreDir);
      await fs.mkdir(resolvedRestoreRoot, { recursive: true });

      try {
        for (const entry of entries) {
          const destPath = path.resolve(resolvedRestoreRoot, ...entry.name.split('/'));
          if (
            destPath !== resolvedRestoreRoot &&
            !destPath.startsWith(resolvedRestoreRoot + path.sep)
          ) {
            throw new StoreError(400, `Unsafe archive entry path "${entry.name}".`);
          }
          await extractEntryStreamToFile(archivePath, fh, entry, destPath);
        }
        await fs.rm(targetArtifactDir, { recursive: true, force: true });
        await fs.rename(resolvedRestoreRoot, targetArtifactDir);
      } catch (err) {
        await fs.rm(resolvedRestoreRoot, { recursive: true, force: true }).catch(() => {});
        throw err;
      }
    } finally {
      await fh.close();
    }

    return {
      restoredFiles: entries.length,
      totalBytes: totalUncompressedBytes,
    };
  }

  /**
   * Copies an active Motion directory for `duplicate_artifact`, strictly excluding
   * `renders/`, `releases/`, `comments.json`, `locks.json`, and `.render-snapshots/`
   * per Plan Section 3.3.2, and resetting `renders`/`releases` in `motion.vibit.json`.
   */
  static async copyMotionDirectoryForDuplicate(
    sourceDir: string,
    targetDir: string,
  ): Promise<void> {
    const DUPLICATE_EXCLUDED_TOP_LEVEL = new Set([
      'renders',
      'releases',
      'comments.json',
      'locks.json',
      MOTION_RENDER_SNAPSHOTS_DIRNAME,
      '.DS_Store',
    ]);

    async function walk(curSrc: string, curDst: string, isRoot: boolean): Promise<void> {
      await fs.mkdir(curDst, { recursive: true });
      const entries = await fs.readdir(curSrc, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name === '.DS_Store' || entry.name.endsWith('.tmp')) {
          continue;
        }
        if (isRoot && DUPLICATE_EXCLUDED_TOP_LEVEL.has(entry.name)) {
          continue;
        }
        const srcPath = path.join(curSrc, entry.name);
        const dstPath = path.join(curDst, entry.name);
        if (entry.isDirectory()) {
          await walk(srcPath, dstPath, false);
        } else if (entry.isFile()) {
          await copyFileIsolatedCow(srcPath, dstPath);
        }
      }
    }

    await walk(sourceDir, targetDir, true);

    const motionMetaPath = path.join(targetDir, MOTION_VIBIT_META_FILENAME);
    const rawMeta = await fs.readFile(motionMetaPath, 'utf8').catch(() => null);
    if (rawMeta) {
      try {
        const parsed = JSON.parse(rawMeta) as Record<string, unknown>;
        parsed.renders = [];
        parsed.releases = [];
        parsed.recentUserPatches = [];
        parsed.updatedAt = new Date().toISOString();
        await writeFileAtomic(motionMetaPath, JSON.stringify(parsed, null, 2) + '\n');
      } catch {
        // Keep copied file if unparseable
      }
    }
  }
}
