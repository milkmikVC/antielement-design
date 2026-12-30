import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import type { MotionRenderFormat } from '@antielement/shared';
import { renderedCompositionSize } from '@hyperframes/parsers';
import type { RenderConfigInput } from '@hyperframes/producer';
import { probeMediaWithFfprobe } from './mediaTools.js';

const execFileAsync = promisify(execFile);

export function assertSafeProjectRelativeEntry(realProjectDir: string, entryRel: string): string {
  const normalized = entryRel.replace(/\\/g, '/').replace(/^\/+/, '');
  const abs = path.resolve(realProjectDir, normalized);
  if (abs !== realProjectDir && !abs.startsWith(`${realProjectDir}${path.sep}`)) {
    throw new Error(`Entry file "${entryRel}" escapes project directory ${realProjectDir}`);
  }
  if (!fsSync.existsSync(abs) || !fsSync.statSync(abs).isFile()) {
    throw new Error(`Entry file "${entryRel}" does not exist in ${realProjectDir}`);
  }
  return path.relative(realProjectDir, abs).split(path.sep).join('/');
}

export async function resolveCompositionEntryFile(
  realProjectDir: string,
  compositionId?: string,
  explicitEntryFile?: string,
): Promise<string> {
  if (explicitEntryFile && explicitEntryFile.trim().length > 0) {
    return assertSafeProjectRelativeEntry(realProjectDir, explicitEntryFile.trim());
  }
  if (!compositionId || compositionId.trim().length === 0) {
    return assertSafeProjectRelativeEntry(realProjectDir, 'index.html');
  }

  const targetId = compositionId.trim();
  if (targetId.endsWith('.html') || targetId.endsWith('.htm')) {
    return assertSafeProjectRelativeEntry(realProjectDir, targetId);
  }

  const indexPath = path.join(realProjectDir, 'index.html');
  if (fsSync.existsSync(indexPath)) {
    const indexHtml = await fs.readFile(indexPath, 'utf8');
    const rootTagMatch = indexHtml.match(/<div\b[^>]*data-composition-id=["']([^"']+)["'][^>]*>/i);
    if (rootTagMatch?.[1] === targetId && !rootTagMatch[0].includes('data-composition-src')) {
      return 'index.html';
    }

    const hostTagRegex = /<div\b[^>]*data-composition-src=["']([^"']+)["'][^>]*>/gi;
    let hostMatch: RegExpExecArray | null;
    while ((hostMatch = hostTagRegex.exec(indexHtml)) !== null) {
      const fullTag = hostMatch[0];
      const srcAttr = hostMatch[1]!;
      const idMatch = fullTag.match(/data-composition-id=["']([^"']+)["']/i);
      const baseNoExt = path.posix.basename(srcAttr.replace(/\\/g, '/'), '.html');
      if (idMatch?.[1] === targetId || baseNoExt === targetId) {
        return assertSafeProjectRelativeEntry(realProjectDir, srcAttr);
      }
    }
  }

  const compsDir = path.join(realProjectDir, 'compositions');
  if (fsSync.existsSync(compsDir)) {
    const stack = [compsDir];
    while (stack.length > 0) {
      const dir = stack.pop()!;
      for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          stack.push(full);
        } else if (entry.isFile() && entry.name.endsWith('.html')) {
          const content = await fs.readFile(full, 'utf8');
          const idMatch = content.match(/data-composition-id=["']([^"']+)["']/i);
          if (idMatch?.[1] === targetId || path.basename(entry.name, '.html') === targetId) {
            return assertSafeProjectRelativeEntry(realProjectDir, path.relative(realProjectDir, full));
          }
        }
      }
    }
  }

  throw new Error(`Composition "${targetId}" was not found in project ${realProjectDir}`);
}

export function unwrapTemplateSubCompositionHtml(entryHtml: string): string | null {
  const trimmed = entryHtml.trim();
  const tplMatch = /^<template\b[^>]*>([\s\S]*)<\/template>$/i.exec(trimmed);
  if (!tplMatch) {
    return null;
  }
  const inner = tplMatch[1]!.trim();
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <link rel="stylesheet" href="../assets/brand/brand-tokens.css" />
    <style>
      html, body {
        margin: 0;
        padding: 0;
        background: transparent;
        overflow: hidden;
      }
    </style>
  </head>
  <body>
    ${inner}
  </body>
</html>
`;
}

export function resolveAuthoredCompositionSize(
  entryHtml: string,
  unwrappedHtml?: string | null,
): { width: number; height: number } {
  const effectiveHtml = unwrappedHtml ?? unwrapTemplateSubCompositionHtml(entryHtml) ?? entryHtml;
  return renderedCompositionSize(effectiveHtml);
}

export function mapRenderFormat(format: MotionRenderFormat): {
  producerFormat: NonNullable<RenderConfigInput['format']>;
  proresProfile?: RenderConfigInput['proresProfile'];
} {
  switch (format) {
    case 'mp4':
      return { producerFormat: 'mp4' };
    case 'webm-alpha':
      return { producerFormat: 'webm' };
    case 'mov-prores4444':
      return { producerFormat: 'mov', proresProfile: '4444' };
    case 'gif':
      return { producerFormat: 'gif' };
    case 'png-sequence':
      return { producerFormat: 'png-sequence' };
  }
}

export function toEngineConfigFps(fps: number): 24 | 25 | 30 | 60 {
  if (fps === 24 || fps === 25 || fps === 30 || fps === 60) {
    return fps;
  }
  return 30;
}

export async function computeOutputBytes(outputPath: string): Promise<number> {
  const stat = await fs.stat(outputPath);
  if (stat.isFile()) return stat.size;
  let total = 0;
  const walk = async (dir: string) => {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) total += (await fs.stat(full)).size;
    }
  };
  await walk(outputPath);
  return total;
}

function toDosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, Math.min(2107, date.getFullYear()));
  const dosDate = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const dosTime =
    (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  return { dosTime, dosDate };
}

/**
 * Packs all files inside `sourceDir` into a standard PKZIP Store (`method = 0`) archive
 * at `outputZipPath` via an atomic temporary file rename. Ideal for pre-compressed
 * `png-sequence` outputs (`frame_000001.png`, ..., `audio.m4a`) expected as a single `.zip` file.
 */
export async function packDirectoryToStoreZip(
  sourceDir: string,
  outputZipPath: string,
): Promise<void> {
  const relFiles: string[] = [];
  const walk = async (dir: string) => {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        relFiles.push(path.relative(sourceDir, full).split(path.sep).join('/'));
      }
    }
  };
  await walk(sourceDir);
  relFiles.sort();

  await fs.mkdir(path.dirname(outputZipPath), { recursive: true });
  const tempZipPath = path.join(
    path.dirname(outputZipPath),
    `.tmp-pngseq-${crypto.randomUUID()}.zip`,
  );

  const outStream = fsSync.createWriteStream(tempZipPath, { mode: 0o644 });
  const writeChunk = (buf: Buffer) =>
    new Promise<void>((resolve, reject) => {
      if (!outStream.write(buf)) {
        outStream.once('drain', resolve);
        outStream.once('error', reject);
      } else {
        resolve();
      }
    });

  try {
    const centralDirHeaders: Buffer[] = [];
    let offset = 0;

    for (const relPosix of relFiles) {
      const absFile = path.join(sourceDir, ...relPosix.split('/'));
      const [stat, data] = await Promise.all([fs.stat(absFile), fs.readFile(absFile)]);
      const nameBytes = Buffer.from(relPosix, 'utf8');
      const crc = zlib.crc32(data) >>> 0;
      const { dosTime, dosDate } = toDosDateTime(stat.mtime);

      const localHeader = Buffer.alloc(30 + nameBytes.length);
      localHeader.writeUInt32LE(0x04034b50, 0);
      localHeader.writeUInt16LE(20, 4);
      localHeader.writeUInt16LE(0x0800, 6);
      localHeader.writeUInt16LE(0, 8);
      localHeader.writeUInt16LE(dosTime, 10);
      localHeader.writeUInt16LE(dosDate, 12);
      localHeader.writeUInt32LE(crc, 14);
      localHeader.writeUInt32LE(data.length, 18);
      localHeader.writeUInt32LE(data.length, 22);
      localHeader.writeUInt16LE(nameBytes.length, 26);
      localHeader.writeUInt16LE(0, 28);
      nameBytes.copy(localHeader, 30);

      const centralHeader = Buffer.alloc(46 + nameBytes.length);
      centralHeader.writeUInt32LE(0x02014b50, 0);
      centralHeader.writeUInt16LE(20, 4);
      centralHeader.writeUInt16LE(20, 6);
      centralHeader.writeUInt16LE(0x0800, 8);
      centralHeader.writeUInt16LE(0, 10);
      centralHeader.writeUInt16LE(dosTime, 12);
      centralHeader.writeUInt16LE(dosDate, 14);
      centralHeader.writeUInt32LE(crc, 16);
      centralHeader.writeUInt32LE(data.length, 20);
      centralHeader.writeUInt32LE(data.length, 24);
      centralHeader.writeUInt16LE(nameBytes.length, 28);
      centralHeader.writeUInt16LE(0, 30);
      centralHeader.writeUInt16LE(0, 32);
      centralHeader.writeUInt16LE(0, 34);
      centralHeader.writeUInt16LE(0, 36);
      centralHeader.writeUInt32LE(0, 38);
      centralHeader.writeUInt32LE(offset, 42);
      nameBytes.copy(centralHeader, 46);
      centralDirHeaders.push(centralHeader);

      await writeChunk(localHeader);
      await writeChunk(data);
      offset += localHeader.length + data.length;
    }

    const centralDirOffset = offset;
    let centralDirSize = 0;
    for (const cd of centralDirHeaders) {
      await writeChunk(cd);
      centralDirSize += cd.length;
    }

    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(centralDirHeaders.length, 8);
    eocd.writeUInt16LE(centralDirHeaders.length, 10);
    eocd.writeUInt32LE(centralDirSize, 12);
    eocd.writeUInt32LE(centralDirOffset, 16);
    eocd.writeUInt16LE(0, 20);
    await writeChunk(eocd);

    await new Promise<void>((resolve, reject) => {
      outStream.once('error', reject);
      outStream.end(() => resolve());
    });
    await fs.rename(tempZipPath, outputZipPath);
  } catch (err) {
    outStream.destroy();
    await fs.rm(tempZipPath, { force: true }).catch(() => {});
    throw err;
  }
}

export async function maybeRemuxAudioTrack(options: {
  outputFilePath: string;
  format: MotionRenderFormat;
  audioCodec?: 'aac' | 'pcm_s24le' | 'none';
  ffmpegPath: string;
  ffprobePath: string;
  signal: AbortSignal;
}): Promise<void> {
  const needsPcmRemux =
    options.format === 'mov-prores4444' && options.audioCodec === 'pcm_s24le';
  const needsAudioStrip =
    options.audioCodec === 'none' &&
    (options.format === 'mp4' ||
      options.format === 'webm-alpha' ||
      options.format === 'mov-prores4444');

  if (!needsPcmRemux && !needsAudioStrip) return;

  const probe = await probeMediaWithFfprobe(options.outputFilePath, options.ffprobePath);
  if (!probe.hasAudio) return;

  const ext = path.extname(options.outputFilePath) || '.mov';
  const tempRemuxPath = path.join(
    path.dirname(options.outputFilePath),
    `.remux-${crypto.randomUUID()}${ext}`,
  );

  const ffmpegArgs = needsPcmRemux
    ? [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        options.outputFilePath,
        '-map',
        '0:v:0',
        '-map',
        '0:a:0',
        '-c:v',
        'copy',
        '-c:a',
        'pcm_s24le',
        tempRemuxPath,
      ]
    : [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        options.outputFilePath,
        '-map',
        '0:v:0',
        '-c:v',
        'copy',
        '-an',
        tempRemuxPath,
      ];

  try {
    await execFileAsync(options.ffmpegPath, ffmpegArgs, {
      maxBuffer: 16 * 1024 * 1024,
      signal: options.signal,
    });
    await fs.rename(tempRemuxPath, options.outputFilePath);
  } catch (err) {
    await fs.rm(tempRemuxPath, { force: true }).catch(() => {});
    throw err;
  }
}
