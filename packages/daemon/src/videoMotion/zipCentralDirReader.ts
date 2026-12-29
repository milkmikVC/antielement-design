import { once } from 'node:events';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Inflate } from 'fflate';
import { normalizeSafeRelPath, StoreError } from '../store/shared.js';
import { MOTION_RENDER_SNAPSHOTS_DIRNAME } from './storageAndLocks.js';

export const MOTION_MAX_ARCHIVE_BYTES = 20 * 1024 * 1024 * 1024; // 20 GiB
export const MOTION_MAX_SINGLE_FILE_BYTES = 10 * 1024 * 1024 * 1024; // 10 GiB
export const MOTION_MAX_ARCHIVE_FILES = 20_000;
export const MOTION_MAX_DIR_DEPTH = 16;
export const STREAM_CHUNK_BYTES = 256 * 1024; // 256 KiB

export interface MotionArchiveOptions {
  excludeRenders?: boolean;
  maxTotalBytes?: number;
  maxSingleFileBytes?: number;
  maxFileCount?: number;
}

export interface CentralDirEntry {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  versionMadeBy: number;
  externalAttributes: number;
}

export function shouldExcludeFromMotionArchive(relPath: string, excludeRenders = false): boolean {
  const norm = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const base = path.posix.basename(norm);
  if (
    base === '.DS_Store' ||
    base.endsWith('.tmp') ||
    norm === MOTION_RENDER_SNAPSHOTS_DIRNAME ||
    norm.startsWith(`${MOTION_RENDER_SNAPSHOTS_DIRNAME}/`) ||
    norm.startsWith('assets/waveforms/')
  ) {
    return true;
  }
  if (excludeRenders && (norm === 'renders' || norm.startsWith('renders/'))) {
    return true;
  }
  return false;
}

export async function writeChunkWithBackpressure(
  stream: fsSync.WriteStream,
  chunk: Uint8Array,
): Promise<void> {
  if (!stream.write(chunk)) {
    await once(stream, 'drain');
  }
}

export async function closeWriteStream(stream: fsSync.WriteStream): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    stream.once('error', reject);
    stream.end(() => resolve());
  });
}

export async function checkAvailableDiskSpace(
  targetDir: string,
  requiredBytes: number,
): Promise<void> {
  if (typeof fs.statfs !== 'function') {
    return;
  }
  try {
    const stats = await fs.statfs(targetDir);
    const available = Number(stats.bavail) * Number(stats.bsize);
    if (Number.isFinite(available) && available > 0 && requiredBytes > available) {
      throw new StoreError(
        400,
        `Insufficient disk space to write Motion archive (${requiredBytes} bytes required, ${available} bytes available).`,
        'ARCHIVE_QUOTA_EXCEEDED',
      );
    }
  } catch (err) {
    if (err instanceof StoreError) throw err;
  }
}

function readU64Number(buf: Buffer, offset: number): number {
  return Number(buf.readBigUInt64LE(offset));
}

/**
 * Parses the ZIP Central Directory from the end of `archivePath` using < 1 MiB RAM,
 * enforcing Zip-Slip path safety, Unix symlink mode rejection (`0o120000`), and quotas
 * BEFORE extracting a single byte to disk.
 */
export async function readZipCentralDirectory(
  fh: fs.FileHandle,
  fileSize: number,
  options: MotionArchiveOptions,
): Promise<{ entries: CentralDirEntry[]; totalUncompressedBytes: number }> {
  const maxTotalBytes = options.maxTotalBytes ?? MOTION_MAX_ARCHIVE_BYTES;
  const maxSingleFileBytes = options.maxSingleFileBytes ?? MOTION_MAX_SINGLE_FILE_BYTES;
  const maxFileCount = options.maxFileCount ?? MOTION_MAX_ARCHIVE_FILES;

  if (fileSize < 22) {
    throw new StoreError(400, 'Invalid Motion ZIP archive (too small).');
  }

  const tailLen = Math.min(fileSize, 65_558 + 98);
  const tailBuf = Buffer.allocUnsafe(tailLen);
  await fh.read(tailBuf, 0, tailLen, fileSize - tailLen);

  let eocdPos = -1;
  for (let i = tailLen - 22; i >= 0; i -= 1) {
    if (tailBuf.readUInt32LE(i) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) {
    throw new StoreError(400, 'Invalid Motion ZIP archive (missing End of Central Directory).');
  }

  let cdSize = tailBuf.readUInt32LE(eocdPos + 12);
  let cdOffset = tailBuf.readUInt32LE(eocdPos + 16);

  if (eocdPos >= 20 && tailBuf.readUInt32LE(eocdPos - 20) === 0x07064b50) {
    const zip64EocdOffset = readU64Number(tailBuf, eocdPos - 12);
    const z64Buf = Buffer.allocUnsafe(56);
    await fh.read(z64Buf, 0, 56, zip64EocdOffset);
    if (z64Buf.readUInt32LE(0) !== 0x06064b50) {
      throw new StoreError(400, 'Invalid ZIP64 End of Central Directory record.');
    }
    cdSize = readU64Number(z64Buf, 40);
    cdOffset = readU64Number(z64Buf, 48);
  }

  if (cdOffset < 0 || cdSize < 0 || cdOffset + cdSize > fileSize) {
    throw new StoreError(400, 'Corrupt ZIP Central Directory bounds.');
  }

  const cdBuf = Buffer.allocUnsafe(cdSize);
  let readSoFar = 0;
  while (readSoFar < cdSize) {
    const { bytesRead } = await fh.read(
      cdBuf,
      readSoFar,
      cdSize - readSoFar,
      cdOffset + readSoFar,
    );
    if (bytesRead === 0) break;
    readSoFar += bytesRead;
  }

  const entries: CentralDirEntry[] = [];
  let totalUncompressedBytes = 0;
  let pos = 0;

  while (pos < cdSize) {
    if (pos + 46 > cdSize || cdBuf.readUInt32LE(pos) !== 0x02014b50) {
      throw new StoreError(400, 'Corrupt ZIP Central Directory entry signature.');
    }
    const versionMadeBy = cdBuf.readUInt16LE(pos + 4);
    const compressionMethod = cdBuf.readUInt16LE(pos + 10);
    let compressedSize = cdBuf.readUInt32LE(pos + 20);
    let uncompressedSize = cdBuf.readUInt32LE(pos + 24);
    const nameLen = cdBuf.readUInt16LE(pos + 28);
    const extraLen = cdBuf.readUInt16LE(pos + 30);
    const commentLen = cdBuf.readUInt16LE(pos + 32);
    const externalAttributes = cdBuf.readUInt32LE(pos + 38);
    let localHeaderOffset = cdBuf.readUInt32LE(pos + 42);

    const headerEnd = pos + 46 + nameLen + extraLen + commentLen;
    if (headerEnd > cdSize) {
      throw new StoreError(400, 'Truncated ZIP Central Directory entry.');
    }

    const rawName = cdBuf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');

    if (
      uncompressedSize === 0xffffffff ||
      compressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      let ePos = pos + 46 + nameLen;
      const eEnd = ePos + extraLen;
      while (ePos + 4 <= eEnd) {
        const tag = cdBuf.readUInt16LE(ePos);
        const sz = cdBuf.readUInt16LE(ePos + 2);
        let cursor = ePos + 4;
        if (tag === 0x0001) {
          if (uncompressedSize === 0xffffffff && cursor + 8 <= ePos + 4 + sz) {
            uncompressedSize = readU64Number(cdBuf, cursor);
            cursor += 8;
          }
          if (compressedSize === 0xffffffff && cursor + 8 <= ePos + 4 + sz) {
            compressedSize = readU64Number(cdBuf, cursor);
            cursor += 8;
          }
          if (localHeaderOffset === 0xffffffff && cursor + 8 <= ePos + 4 + sz) {
            localHeaderOffset = readU64Number(cdBuf, cursor);
            cursor += 8;
          }
          break;
        }
        ePos += 4 + sz;
      }
    }

    pos = headerEnd;

    const unixModeType = (externalAttributes >>> 16) & 0o170000;
    if (unixModeType === 0o120000) {
      throw new StoreError(
        400,
        `Archive contains a rejected symbolic link entry ("${rawName}").`,
        'UNSAFE_ARCHIVE_SYMLINK',
      );
    }

    if (!rawName || rawName.endsWith('/')) {
      continue;
    }

    const safeRel = normalizeSafeRelPath(rawName, 'Archive entry path');
    if (shouldExcludeFromMotionArchive(safeRel, false)) {
      continue;
    }
    if (compressionMethod !== 0 && compressionMethod !== 8) {
      throw new StoreError(
        400,
        `Unsupported ZIP compression method ${compressionMethod} on "${safeRel}".`,
      );
    }

    if (entries.length + 1 > maxFileCount) {
      throw new StoreError(
        400,
        `Archive exceeds ${maxFileCount} file limit.`,
        'ARCHIVE_QUOTA_EXCEEDED',
      );
    }
    if (uncompressedSize > maxSingleFileBytes) {
      throw new StoreError(
        400,
        `Archive entry "${safeRel}" exceeds ${maxSingleFileBytes} bytes single-file limit.`,
        'ARCHIVE_QUOTA_EXCEEDED',
      );
    }
    totalUncompressedBytes += uncompressedSize;
    if (totalUncompressedBytes > maxTotalBytes) {
      throw new StoreError(
        400,
        `Archive exceeds ${maxTotalBytes} bytes uncompressed size limit.`,
        'ARCHIVE_QUOTA_EXCEEDED',
      );
    }

    entries.push({
      name: safeRel,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      versionMadeBy,
      externalAttributes,
    });
  }

  return { entries, totalUncompressedBytes };
}

export async function extractEntryStreamToFile(
  archivePath: string,
  fh: fs.FileHandle,
  entry: CentralDirEntry,
  destPath: string,
): Promise<void> {
  const localHdr = Buffer.allocUnsafe(30);
  await fh.read(localHdr, 0, 30, entry.localHeaderOffset);
  if (localHdr.readUInt32LE(0) !== 0x04034b50) {
    throw new StoreError(400, `Corrupt ZIP Local File Header for "${entry.name}".`);
  }
  const fnLen = localHdr.readUInt16LE(26);
  const extraLen = localHdr.readUInt16LE(28);
  const dataStart = entry.localHeaderOffset + 30 + fnLen + extraLen;

  await fs.mkdir(path.dirname(destPath), { recursive: true });
  if (entry.compressedSize === 0) {
    await fs.writeFile(destPath, Buffer.alloc(0));
    return;
  }

  const outStream = fsSync.createWriteStream(destPath);
  const inStream = fsSync.createReadStream(archivePath, {
    start: dataStart,
    end: dataStart + entry.compressedSize - 1,
    highWaterMark: STREAM_CHUNK_BYTES,
  });

  let writtenBytes = 0;
  try {
    if (entry.compressionMethod === 0) {
      for await (const chunk of inStream) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        writtenBytes += buf.byteLength;
        if (writtenBytes > entry.uncompressedSize) {
          throw new StoreError(400, `Archive entry "${entry.name}" exceeded declared size.`);
        }
        await writeChunkWithBackpressure(outStream, buf);
      }
    } else {
      let pendingWrites: Promise<void> = Promise.resolve();
      let inflateErr: unknown = null;
      const inflator = new Inflate((chunk) => {
        writtenBytes += chunk.byteLength;
        if (writtenBytes > entry.uncompressedSize) {
          inflateErr = new StoreError(400, `Archive entry "${entry.name}" exceeded declared size.`);
          return;
        }
        const copy = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
        pendingWrites = pendingWrites.then(() => writeChunkWithBackpressure(outStream, copy));
      });

      for await (const chunk of inStream) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        inflator.push(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), false);
        await pendingWrites;
        if (inflateErr) throw inflateErr;
      }
      inflator.push(new Uint8Array(0), true);
      await pendingWrites;
      if (inflateErr) throw inflateErr;
    }
    await closeWriteStream(outStream);
  } catch (err) {
    outStream.destroy();
    inStream.destroy();
    throw err;
  }

  if (writtenBytes !== entry.uncompressedSize) {
    throw new StoreError(
      400,
      `Archive entry "${entry.name}" size mismatch (expected ${entry.uncompressedSize}, got ${writtenBytes}).`,
    );
  }
}
