import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { MotionRenderFormat } from '@antielement/shared';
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
