import { execFile } from 'node:child_process';
import fsSync from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { probeMediaWithFfprobe } from './mediaTools.js';
import { discoverSystemCliCandidates } from './toolchainProbe.js';

const execFileAsync = promisify(execFile);

export interface VerifyWebmAlphaOptions {
  width?: number;
  height?: number;
  sampleTimeSec?: number;
  ffprobePath?: string;
  transparentPoints?: Array<{ x: number; y: number }>;
  opaquePoints?: Array<{ x: number; y: number }>;
  signal?: AbortSignal;
}

export interface WebmAlphaVerificationResult {
  ok: boolean;
  width: number;
  height: number;
  rgbaBytesDecoded: number;
  hasTransparentPixels: boolean;
  hasVisibleForegroundPixels: boolean;
  backgroundAlpha: number;
  foregroundAlpha: number;
  alphaExtractVerified: boolean;
  pixelHistogram: {
    totalPixels: number;
    transparentPixels: number;
    semiTransparentPixels: number;
    fullyOpaquePixels: number;
  };
}

function resolveToolBinary(explicitPath: string | undefined, name: 'ffmpeg' | 'ffprobe'): string {
  if (explicitPath && explicitPath.trim().length > 0) {
    const resolved = path.resolve(explicitPath);
    if (!fsSync.existsSync(resolved)) {
      throw new Error(`Configured ${name} binary does not exist: ${resolved}`);
    }
    return resolved;
  }
  const envVar = name === 'ffmpeg' ? process.env.VIBIT_FFMPEG_PATH : process.env.VIBIT_FFPROBE_PATH;
  if (envVar && envVar.trim().length > 0) {
    const resolved = path.resolve(envVar.trim());
    if (!fsSync.existsSync(resolved)) {
      throw new Error(`Configured ${name} env binary does not exist: ${resolved}`);
    }
    return resolved;
  }
  const candidates = discoverSystemCliCandidates(name);
  if (candidates.length > 0) return candidates[0]!;
  throw new Error(`Unable to locate ${name} binary. Install Tier B Motion toolchain first.`);
}

function inferSiblingFfprobe(ffmpegBin: string, explicitFfprobe?: string): string | undefined {
  if (explicitFfprobe) return explicitFfprobe;
  const candidate = path.join(path.dirname(ffmpegBin), `ffprobe${path.extname(ffmpegBin)}`);
  return fsSync.existsSync(candidate) ? candidate : undefined;
}

/**
 * Verifies WebM VP9+Alpha true pixel transparency using explicit `-c:v libvpx-vp9` raw `rgba`
 * frame decoding and `-vf alphaextract` cross-checking (Stage 0.5 Gate 3 recipe).
 * Never relies on `ffprobe` `pix_fmt` strings (which report `yuv420p` on VP9 alpha streams).
 */
export async function verifyWebmAlphaPixels(
  webmPath: string,
  ffmpegPath?: string,
  options: VerifyWebmAlphaOptions = {},
): Promise<WebmAlphaVerificationResult> {
  const resolvedWebm = path.resolve(webmPath);
  const ffmpegBin = resolveToolBinary(ffmpegPath, 'ffmpeg');

  let width = options.width;
  let height = options.height;
  let durationSec = 0;
  if (!width || !height) {
    const ffprobeBin = resolveToolBinary(
      inferSiblingFfprobe(ffmpegBin, options.ffprobePath),
      'ffprobe',
    );
    const probe = await probeMediaWithFfprobe(resolvedWebm, ffprobeBin);
    width = probe.width;
    height = probe.height;
    durationSec = probe.durationSec;
  }
  if (!width || !height) {
    throw new Error(`Could not determine video dimensions for WebM alpha check: ${resolvedWebm}`);
  }

  const sampleTimeSec =
    options.sampleTimeSec ??
    (durationSec > 0 ? Math.min(1.0, Math.max(0, durationSec * 0.5)) : 0);
  const expectedRgbaBytes = width * height * 4;

  const [rgbaRes, grayRes] = await Promise.all([
    execFileAsync(
      ffmpegBin,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-c:v',
        'libvpx-vp9',
        ...(sampleTimeSec > 0 ? ['-ss', String(sampleTimeSec)] : []),
        '-i',
        resolvedWebm,
        '-frames:v',
        '1',
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgba',
        'pipe:1',
      ],
      { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, signal: options.signal },
    ),
    execFileAsync(
      ffmpegBin,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-c:v',
        'libvpx-vp9',
        ...(sampleTimeSec > 0 ? ['-ss', String(sampleTimeSec)] : []),
        '-i',
        resolvedWebm,
        '-vf',
        'alphaextract',
        '-frames:v',
        '1',
        '-f',
        'rawvideo',
        '-pix_fmt',
        'gray',
        'pipe:1',
      ],
      { encoding: 'buffer', maxBuffer: 32 * 1024 * 1024, signal: options.signal },
    ),
  ]);

  const rgbaBuf = rgbaRes.stdout;
  const grayBuf = grayRes.stdout;
  if (rgbaBuf.length !== expectedRgbaBytes) {
    throw new Error(
      `Expected ${expectedRgbaBytes} raw RGBA bytes for ${width}x${height} WebM frame, got ${rgbaBuf.length}`,
    );
  }

  let transparentPixels = 0;
  let semiTransparentPixels = 0;
  let fullyOpaquePixels = 0;
  for (let i = 3; i < rgbaBuf.length; i += 4) {
    const a = rgbaBuf[i]!;
    if (a === 0) transparentPixels += 1;
    else if (a === 255) fullyOpaquePixels += 1;
    else semiTransparentPixels += 1;
  }

  const alphaAt = (x: number, y: number): number => {
    const cx = Math.max(0, Math.min(width - 1, Math.floor(x)));
    const cy = Math.max(0, Math.min(height - 1, Math.floor(y)));
    return rgbaBuf[(cy * width + cx) * 4 + 3]!;
  };

  const defaultCorners = [
    { x: 2, y: 2 },
    { x: width - 3, y: 2 },
    { x: 2, y: height - 3 },
    { x: width - 3, y: height - 3 },
  ];
  const transparentPts = options.transparentPoints ?? defaultCorners;
  const opaquePts =
    options.opaquePoints ?? [{ x: Math.floor(width / 2), y: Math.floor(height / 2) }];

  const backgroundAlpha = Math.max(...transparentPts.map((pt) => alphaAt(pt.x, pt.y)));
  const foregroundAlpha = Math.max(...opaquePts.map((pt) => alphaAt(pt.x, pt.y)));

  const alphaExtractVerified =
    grayBuf.length === width * height &&
    transparentPts.every((pt) => {
      const idx = Math.floor(pt.y) * width + Math.floor(pt.x);
      return grayBuf[idx] === alphaAt(pt.x, pt.y);
    });

  const hasTransparentPixels = transparentPixels > 0;
  const hasVisibleForegroundPixels = fullyOpaquePixels + semiTransparentPixels > 0;
  const pointsSatisfied =
    (options.transparentPoints ? backgroundAlpha === 0 : hasTransparentPixels) &&
    (options.opaquePoints ? foregroundAlpha > 0 : hasVisibleForegroundPixels);

  return {
    ok:
      hasTransparentPixels &&
      hasVisibleForegroundPixels &&
      pointsSatisfied &&
      alphaExtractVerified,
    width,
    height,
    rgbaBytesDecoded: rgbaBuf.length,
    hasTransparentPixels,
    hasVisibleForegroundPixels,
    backgroundAlpha,
    foregroundAlpha,
    alphaExtractVerified,
    pixelHistogram: {
      totalPixels: width * height,
      transparentPixels,
      semiTransparentPixels,
      fullyOpaquePixels,
    },
  };
}
