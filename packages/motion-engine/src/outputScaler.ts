import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { MotionRenderFormat, MotionRenderQuality } from '@antielement/shared';
import { probeMediaWithFfprobe } from './mediaTools.js';

const execFileAsync = promisify(execFile);

export const MIN_RENDER_DIMENSION = 64;
export const MAX_RENDER_DIMENSION = 7680;
export const MAX_RENDER_ASPECT_RATIO_REL_DIFF = 0.02;

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_IHDR_TAG = Buffer.from('IHDR', 'ascii');
const PNG_SCALE_CONCURRENCY = 4;

export type RenderDimensionErrorCode =
  | 'INVALID_RENDER_DIMENSIONS'
  | 'RENDER_ASPECT_RATIO_MISMATCH'
  | 'RENDER_DIMENSION_MISMATCH';

export class RenderDimensionValidationError extends Error {
  readonly code: RenderDimensionErrorCode;
  readonly statusCode: 400 | 500;

  constructor(code: RenderDimensionErrorCode, statusCode: 400 | 500, message: string) {
    super(`[${code}] ${message}`);
    this.name = 'RenderDimensionValidationError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface ValidateRenderDimensionsInput {
  width: unknown;
  height: unknown;
  format: MotionRenderFormat;
  authoredWidth?: number;
  authoredHeight?: number;
}

/**
 * Validates requested render dimensions upfront before launching headless browser or FFmpeg:
 * 1. Finite integers within `[64, 7680]`;
 * 2. Even integers (`% 2 === 0`) for 4:2:0 formats (`mp4` `yuv420p` and `webm-alpha` `yuva420p`);
 * 3. Aspect ratio within 2% of authored composition `(authoredWidth, authoredHeight)`.
 */
export function validateRenderDimensions(
  input: ValidateRenderDimensionsInput,
): { width: number; height: number } {
  const { width, height, format, authoredWidth, authoredHeight } = input;

  if (
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < MIN_RENDER_DIMENSION ||
    width > MAX_RENDER_DIMENSION ||
    height < MIN_RENDER_DIMENSION ||
    height > MAX_RENDER_DIMENSION
  ) {
    throw new RenderDimensionValidationError(
      'INVALID_RENDER_DIMENSIONS',
      400,
      `Invalid render dimensions ${String(width)}×${String(height)}: width and height must be finite integers within [${MIN_RENDER_DIMENSION}, ${MAX_RENDER_DIMENSION}].`,
    );
  }

  if ((format === 'mp4' || format === 'webm-alpha') && (width % 2 !== 0 || height % 2 !== 0)) {
    throw new RenderDimensionValidationError(
      'INVALID_RENDER_DIMENSIONS',
      400,
      `Invalid render dimensions ${width}×${height} for format "${format}": H.264 (yuv420p) and VP9+Alpha (yuva420p) 4:2:0 encoding require even width and height.`,
    );
  }

  if (
    typeof authoredWidth === 'number' &&
    typeof authoredHeight === 'number' &&
    Number.isFinite(authoredWidth) &&
    Number.isFinite(authoredHeight) &&
    authoredWidth > 0 &&
    authoredHeight > 0
  ) {
    const authoredAspect = authoredWidth / authoredHeight;
    const requestedAspect = width / height;
    const relDiff = Math.abs(requestedAspect - authoredAspect) / authoredAspect;
    if (relDiff > MAX_RENDER_ASPECT_RATIO_REL_DIFF) {
      throw new RenderDimensionValidationError(
        'RENDER_ASPECT_RATIO_MISMATCH',
        400,
        `Output aspect ratio (${width}×${height}) does not match authored composition dimensions (${authoredWidth}×${authoredHeight}). Update the composition layout dimensions first or request an output size matching the ${authoredWidth}×${authoredHeight} aspect ratio.`,
      );
    }
  }

  return { width, height };
}

export function qualityEncodingParams(quality: MotionRenderQuality): {
  crf: number;
  x264Preset: 'ultrafast' | 'faster' | 'fast';
} {
  switch (quality) {
    case 'draft':
      return { crf: 28, x264Preset: 'ultrafast' };
    case 'high':
      return { crf: 15, x264Preset: 'fast' };
    case 'standard':
    default:
      return { crf: 18, x264Preset: 'faster' };
  }
}

export function readPngDimensionsFromBuffer(
  buf: Buffer,
  label = 'PNG buffer',
): { width: number; height: number } {
  if (
    buf.length < 24 ||
    !buf.subarray(0, 8).equals(PNG_MAGIC) ||
    !buf.subarray(12, 16).equals(PNG_IHDR_TAG)
  ) {
    throw new Error(`Invalid PNG IHDR header in ${label}`);
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (width <= 0 || height <= 0) {
    throw new Error(`Non-positive PNG dimensions (${width}×${height}) in ${label}`);
  }
  return { width, height };
}

export async function readPngFileDimensions(
  pngPath: string,
): Promise<{ width: number; height: number }> {
  const fh = await fs.open(pngPath, 'r');
  try {
    const header = Buffer.alloc(24);
    const { bytesRead } = await fh.read(header, 0, 24, 0);
    return readPngDimensionsFromBuffer(header.subarray(0, bytesRead), pngPath);
  } finally {
    await fh.close();
  }
}

async function listSortedPngFiles(directoryPath: string): Promise<string[]> {
  const relPngs: string[] = [];
  const walk = async (dir: string) => {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.png')) {
        relPngs.push(full);
      }
    }
  };
  await walk(directoryPath);
  relPngs.sort();
  return relPngs;
}

/**
 * Scales PNG sequence frames in `directoryPath` in-place via atomic temp files when
 * `@hyperframes/producer` rendered at authored dimensions rather than `(targetWidth, targetHeight)`.
 */
export async function rescalePngSequenceDirectoryIfNeeded(options: {
  directoryPath: string;
  targetWidth: number;
  targetHeight: number;
  ffmpegPath: string;
  signal?: AbortSignal;
}): Promise<{ scaled: boolean; frameCount: number }> {
  const pngFiles = await listSortedPngFiles(options.directoryPath);
  if (pngFiles.length === 0) {
    throw new Error(`PNG sequence output directory contains zero PNG frames: ${options.directoryPath}`);
  }

  const firstDims = await readPngFileDimensions(pngFiles[0]!);
  if (firstDims.width === options.targetWidth && firstDims.height === options.targetHeight) {
    return { scaled: false, frameCount: pngFiles.length };
  }

  const scaleFilter = `scale=${options.targetWidth}:${options.targetHeight}:flags=lanczos`;
  let cursor = 0;

  const runWorker = async (): Promise<void> => {
    while (cursor < pngFiles.length) {
      options.signal?.throwIfAborted();
      const idx = cursor;
      cursor += 1;
      const framePath = pngFiles[idx]!;
      const tempFramePath = path.join(
        path.dirname(framePath),
        `.tmp-scale-${crypto.randomUUID()}.png`,
      );
      try {
        await execFileAsync(
          options.ffmpegPath,
          [
            '-y',
            '-hide_banner',
            '-loglevel',
            'error',
            '-i',
            framePath,
            '-vf',
            scaleFilter,
            '-pix_fmt',
            'rgba',
            '-frames:v',
            '1',
            tempFramePath,
          ],
          { maxBuffer: 16 * 1024 * 1024, signal: options.signal },
        );
        await fs.rename(tempFramePath, framePath);
      } catch (err) {
        await fs.rm(tempFramePath, { force: true }).catch(() => {});
        throw err;
      }
    }
  };

  const workers = Array.from(
    { length: Math.min(PNG_SCALE_CONCURRENCY, pngFiles.length) },
    () => runWorker(),
  );
  await Promise.all(workers);

  return { scaled: true, frameCount: pngFiles.length };
}

/**
 * Format-preserving Lanczos FFmpeg rescaler for `mp4`, `webm-alpha`, `mov-prores4444`, and `gif`
 * when `@hyperframes/producer` rendered at authored dimensions instead of `(targetWidth, targetHeight)`.
 *
 * Writes into an atomic sibling temporary file and replaces `outputFilePath` via `fs.rename`.
 */
export async function rescaleRenderedMediaIfNeeded(options: {
  outputFilePath: string;
  format: Exclude<MotionRenderFormat, 'png-sequence'>;
  quality: MotionRenderQuality;
  targetWidth: number;
  targetHeight: number;
  audioCodec?: 'aac' | 'pcm_s24le' | 'none';
  ffmpegPath: string;
  ffprobePath: string;
  signal?: AbortSignal;
}): Promise<{ scaled: boolean }> {
  options.signal?.throwIfAborted();
  const initialProbe = await probeMediaWithFfprobe(options.outputFilePath, options.ffprobePath);
  if (
    initialProbe.hasVideo &&
    initialProbe.width === options.targetWidth &&
    initialProbe.height === options.targetHeight
  ) {
    return { scaled: false };
  }

  const ext = path.extname(options.outputFilePath) || '.mp4';
  const tempScaledPath = path.join(
    path.dirname(options.outputFilePath),
    `.tmp-scale-${crypto.randomUUID()}${ext}`,
  );

  const scaleExpr = `scale=${options.targetWidth}:${options.targetHeight}:flags=lanczos`;
  const keepAudio = initialProbe.hasAudio && options.audioCodec !== 'none';
  const { crf, x264Preset } = qualityEncodingParams(options.quality);

  let args: string[];
  switch (options.format) {
    case 'mp4':
      args = [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        options.outputFilePath,
        '-map',
        '0:v:0',
        ...(keepAudio ? ['-map', '0:a:0'] : []),
        '-vf',
        scaleExpr,
        '-c:v',
        'libx264',
        '-preset',
        x264Preset,
        '-crf',
        String(crf),
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        ...(keepAudio ? ['-c:a', 'copy'] : ['-an']),
        tempScaledPath,
      ];
      break;

    case 'webm-alpha':
      // CRITICAL: Pass `-c:v libvpx-vp9` BEFORE `-i` so FFmpeg decodes the VP9 Alpha plane!
      args = [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-c:v',
        'libvpx-vp9',
        '-i',
        options.outputFilePath,
        '-map',
        '0:v:0',
        ...(keepAudio ? ['-map', '0:a:0'] : []),
        '-vf',
        scaleExpr,
        '-c:v',
        'libvpx-vp9',
        '-b:v',
        '0',
        '-crf',
        String(crf),
        '-row-mt',
        '1',
        '-pix_fmt',
        'yuva420p',
        '-auto-alt-ref',
        '0',
        '-metadata:s:v:0',
        'alpha_mode=1',
        ...(keepAudio ? ['-c:a', 'copy'] : ['-an']),
        tempScaledPath,
      ];
      break;

    case 'mov-prores4444':
      args = [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        options.outputFilePath,
        '-map',
        '0:v:0',
        ...(keepAudio ? ['-map', '0:a:0'] : []),
        '-vf',
        scaleExpr,
        '-c:v',
        'prores_ks',
        '-profile:v',
        '4444',
        '-pix_fmt',
        'yuva444p10le',
        ...(keepAudio ? ['-c:a', 'copy'] : ['-an']),
        tempScaledPath,
      ];
      break;

    case 'gif':
      args = [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        options.outputFilePath,
        '-vf',
        `${scaleExpr},split[s0][s1];[s0]palettegen=reserve_transparent=1[p];[s1][p]paletteuse`,
        '-loop',
        '0',
        tempScaledPath,
      ];
      break;
  }

  try {
    await execFileAsync(options.ffmpegPath, args, {
      maxBuffer: 16 * 1024 * 1024,
      signal: options.signal,
    });
    await fs.rename(tempScaledPath, options.outputFilePath);
  } catch (err) {
    await fs.rm(tempScaledPath, { force: true }).catch(() => {});
    throw err;
  }

  return { scaled: true };
}

export interface VerifiedRenderedOutputDimensions {
  width: number;
  height: number;
  fps?: number;
  durationSec?: number;
}

/**
 * Mandatory post-render truth gate: probes the final artifact on disk (`ffprobe` for video/gif,
 * PNG IHDR + `ffprobe` on `png-sequence` frames) and hard-asserts exact `(expectedWidth, expectedHeight)`.
 */
export async function verifyRenderedOutputTruthGate(options: {
  outputFilePath: string;
  pngSequenceDir?: string | null;
  format: MotionRenderFormat;
  expectedWidth: number;
  expectedHeight: number;
  expectedFps: number;
  ffprobePath: string;
}): Promise<VerifiedRenderedOutputDimensions> {
  if (options.format === 'png-sequence') {
    const seqDir = options.pngSequenceDir ?? options.outputFilePath;
    const pngFiles = await listSortedPngFiles(seqDir);
    if (pngFiles.length === 0) {
      throw new RenderDimensionValidationError(
        'RENDER_DIMENSION_MISMATCH',
        500,
        `Post-render truth gate failed: PNG sequence directory has zero frames (${seqDir}).`,
      );
    }
    const firstProbe = await probeMediaWithFfprobe(pngFiles[0]!, options.ffprobePath);
    for (const frameFile of pngFiles) {
      const dims = await readPngFileDimensions(frameFile);
      if (dims.width !== options.expectedWidth || dims.height !== options.expectedHeight) {
        throw new RenderDimensionValidationError(
          'RENDER_DIMENSION_MISMATCH',
          500,
          `Post-render PNG frame truth gate failed on ${path.basename(frameFile)}: expected ${options.expectedWidth}×${options.expectedHeight}, got ${dims.width}×${dims.height}.`,
        );
      }
    }
    if (
      firstProbe.width !== options.expectedWidth ||
      firstProbe.height !== options.expectedHeight
    ) {
      throw new RenderDimensionValidationError(
        'RENDER_DIMENSION_MISMATCH',
        500,
        `Post-render ffprobe truth gate failed on PNG frame: expected ${options.expectedWidth}×${options.expectedHeight}, got ${String(firstProbe.width)}×${String(firstProbe.height)}.`,
      );
    }
    return {
      width: options.expectedWidth,
      height: options.expectedHeight,
      fps: options.expectedFps,
      durationSec:
        options.expectedFps > 0
          ? Math.round((pngFiles.length / options.expectedFps) * 1_000_000) / 1_000_000
          : 0,
    };
  }

  const probed = await probeMediaWithFfprobe(options.outputFilePath, options.ffprobePath);
  if (
    !probed.hasVideo ||
    probed.width !== options.expectedWidth ||
    probed.height !== options.expectedHeight
  ) {
    throw new RenderDimensionValidationError(
      'RENDER_DIMENSION_MISMATCH',
      500,
      `Post-render ffprobe truth gate failed for ${options.outputFilePath}: expected ${options.expectedWidth}×${options.expectedHeight}, but ffprobe measured ${String(probed.width)}×${String(probed.height)}.`,
    );
  }

  return {
    width: probed.width,
    height: probed.height,
    ...(probed.fps !== undefined ? { fps: probed.fps } : {}),
    durationSec: probed.durationSec,
  };
}
