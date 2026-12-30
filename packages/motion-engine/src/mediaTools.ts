import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { discoverSystemCliCandidates } from './toolchainProbe.js';
import {
  verifyWebmAlphaPixels,
  type VerifyWebmAlphaOptions,
  type WebmAlphaVerificationResult,
} from './webmAlphaVerifier.js';

const execFileAsync = promisify(execFile);

export interface MotionMediaProbeResult {
  durationSec: number;
  width?: number;
  height?: number;
  fps?: number;
  hasVideo: boolean;
  hasAudio: boolean;
  videoCodec?: string;
  audioCodec?: string;
  pixFmt?: string;
  sampleRate?: number;
  channels?: number;
  sizeBytes: number;
}

export interface TrimOrTranscodeMediaOptions {
  inputPath: string;
  outputPath: string;
  ffmpegPath?: string;
  ffprobePath?: string;
  trimStartSec?: number;
  durationSec?: number;
  normalizeH264Aac?: boolean;
  loudnorm?:
    | boolean
    | {
        targetI?: number;
        targetTp?: number;
        targetLra?: number;
      };
  muteAudio?: boolean;
  crf?: number;
  preset?: string;
  signal?: AbortSignal;
}

export interface TrimOrTranscodeMediaResult {
  outputPath: string;
  outputBytes: number;
  durationSec: number;
  width?: number;
  height?: number;
  hasAudio: boolean;
  videoCodec?: string;
  audioCodec?: string;
}

function resolveBinaryOrDiscover(
  explicitPath: string | undefined,
  name: 'ffmpeg' | 'ffprobe',
): string {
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

function parseRationalFps(raw: string | undefined): number | undefined {
  if (!raw || raw === '0/0') return undefined;
  const parts = raw.split('/');
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0 && num > 0) {
      return Math.round((num / den) * 1000) / 1000;
    }
    return undefined;
  }
  const direct = Number(raw);
  return Number.isFinite(direct) && direct > 0 ? direct : undefined;
}

/**
 * Probes media metadata (`durationSec`, `width`, `height`, `fps`, `hasAudio`, `videoCodec`, `audioCodec`)
 * via `ffprobe -show_format -show_streams -of json`.
 */
export async function probeMediaWithFfprobe(
  filePath: string,
  ffprobePath?: string,
): Promise<MotionMediaProbeResult> {
  const resolvedFile = path.resolve(filePath);
  const stat = await fs.stat(resolvedFile);
  const ffprobeBin = resolveBinaryOrDiscover(ffprobePath, 'ffprobe');

  const { stdout } = await execFileAsync(
    ffprobeBin,
    ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', '--', resolvedFile],
    { maxBuffer: 8 * 1024 * 1024, timeout: 30_000 },
  );

  const parsed = JSON.parse(stdout) as {
    streams?: Array<Record<string, unknown>>;
    format?: Record<string, unknown>;
  };
  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  const audioStream = streams.find((s) => s.codec_type === 'audio');

  const durationSec =
    [Number(parsed.format?.duration), Number(videoStream?.duration), Number(audioStream?.duration)].find(
      (d) => Number.isFinite(d) && d >= 0,
    ) ?? 0;

  const width =
    typeof videoStream?.width === 'number' && videoStream.width > 0 ? videoStream.width : undefined;
  const height =
    typeof videoStream?.height === 'number' && videoStream.height > 0 ? videoStream.height : undefined;
  const fps =
    parseRationalFps(
      typeof videoStream?.avg_frame_rate === 'string' ? videoStream.avg_frame_rate : undefined,
    ) ??
    parseRationalFps(
      typeof videoStream?.r_frame_rate === 'string' ? videoStream.r_frame_rate : undefined,
    );

  return {
    durationSec,
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(fps !== undefined ? { fps } : {}),
    hasVideo: Boolean(videoStream),
    hasAudio: Boolean(audioStream),
    ...(typeof videoStream?.codec_name === 'string' ? { videoCodec: videoStream.codec_name } : {}),
    ...(typeof audioStream?.codec_name === 'string' ? { audioCodec: audioStream.codec_name } : {}),
    ...(typeof videoStream?.pix_fmt === 'string' ? { pixFmt: videoStream.pix_fmt } : {}),
    ...(audioStream?.sample_rate ? { sampleRate: Number(audioStream.sample_rate) } : {}),
    ...(typeof audioStream?.channels === 'number' ? { channels: audioStream.channels } : {}),
    sizeBytes: stat.size,
  };
}

/**
 * Extracts a deterministic normalized `[0..1]` audio waveform peak array of length `bucketCount`
 * by decoding mono 8 kHz 16-bit PCM samples via FFmpeg. Returns all zeros when the file has no audio.
 */
export async function extractAudioWaveformPeaks(
  filePath: string,
  ffmpegPath?: string,
  bucketCount = 128,
): Promise<number[]> {
  const safeBuckets = Math.max(1, Math.min(4096, Math.floor(bucketCount)));
  const resolvedFile = path.resolve(filePath);
  await fs.access(resolvedFile);
  const ffmpegBin = resolveBinaryOrDiscover(ffmpegPath, 'ffmpeg');

  let pcmBuf: Buffer;
  try {
    const res = await execFileAsync(
      ffmpegBin,
      ['-hide_banner', '-loglevel', 'error', '-i', resolvedFile, '-vn', '-f', 's16le', '-ac', '1', '-ar', '8000', 'pipe:1'],
      { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, timeout: 60_000 },
    );
    pcmBuf = res.stdout;
  } catch (err) {
    const stderrText = String((err as { stderr?: Buffer | string })?.stderr ?? '');
    if (
      stderrText.includes('Output file does not contain any stream') ||
      stderrText.includes('matches no streams')
    ) {
      return new Array<number>(safeBuckets).fill(0);
    }
    throw err;
  }

  const totalSamples = Math.floor(pcmBuf.length / 2);
  if (totalSamples === 0) return new Array<number>(safeBuckets).fill(0);

  const rawBucketPeaks = new Array<number>(safeBuckets).fill(0);
  let globalMax = 0;

  for (let b = 0; b < safeBuckets; b += 1) {
    const startSample = Math.floor((b * totalSamples) / safeBuckets);
    const endSample = Math.max(
      startSample + 1,
      Math.min(totalSamples, Math.floor(((b + 1) * totalSamples) / safeBuckets)),
    );
    let bucketPeak = 0;
    for (let i = startSample; i < endSample; i += 1) {
      const val = Math.abs(pcmBuf.readInt16LE(i * 2));
      if (val > bucketPeak) bucketPeak = val;
    }
    rawBucketPeaks[b] = bucketPeak;
    if (bucketPeak > globalMax) globalMax = bucketPeak;
  }

  if (globalMax === 0) return new Array<number>(safeBuckets).fill(0);
  return rawBucketPeaks.map((peak) => Math.round((peak / globalMax) * 10_000) / 10_000);
}

function inferSiblingFfprobePath(ffmpegBin: string, explicitFfprobe?: string): string | undefined {
  if (explicitFfprobe) return explicitFfprobe;
  const candidate = path.join(path.dirname(ffmpegBin), `ffprobe${path.extname(ffmpegBin)}`);
  return fsSync.existsSync(candidate) ? candidate : undefined;
}

/**
 * Trims and/or transcodes media (trim start/duration, H.264 `yuv420p` + AAC normalization,
 * optional EBU R128 `loudnorm`, or audio stripping), writing atomically via a temp file.
 */
export async function trimOrTranscodeMedia(
  options: TrimOrTranscodeMediaOptions,
): Promise<TrimOrTranscodeMediaResult> {
  const inputPath = path.resolve(options.inputPath);
  const outputPath = path.resolve(options.outputPath);
  if (inputPath === outputPath) {
    throw new Error(
      `Immutable media contract violation: trimOrTranscodeMedia outputPath must not overwrite inputPath in-place (${outputPath})`,
    );
  }

  const ffmpegBin = resolveBinaryOrDiscover(options.ffmpegPath, 'ffmpeg');
  const ffprobeBin = resolveBinaryOrDiscover(
    inferSiblingFfprobePath(ffmpegBin, options.ffprobePath),
    'ffprobe',
  );

  const inputProbe = await probeMediaWithFfprobe(inputPath, ffprobeBin);
  await fs.mkdir(path.dirname(outputPath), { recursive: true });

  const outExt = path.extname(outputPath) || '.mp4';
  const tempOutputPath = path.join(
    path.dirname(outputPath),
    `.tmp-transcode-${crypto.randomUUID()}${outExt}`,
  );

  const args: string[] = ['-y', '-hide_banner', '-loglevel', 'error'];
  if (options.trimStartSec !== undefined && options.trimStartSec > 0) {
    args.push('-ss', String(options.trimStartSec));
  }
  args.push('-i', inputPath);
  if (options.durationSec !== undefined && options.durationSec > 0) {
    args.push('-t', String(options.durationSec));
  }

  const isAudioOnlyOutput = /^\.(mp3|wav|m4a|aac|flac|ogg)$/i.test(outExt);
  const normalize = options.normalizeH264Aac !== false;

  if (inputProbe.hasVideo && !isAudioOnlyOutput) {
    if (normalize) {
      args.push('-c:v', 'libx264', '-preset', options.preset ?? 'fast', '-crf', String(options.crf ?? 20), '-pix_fmt', 'yuv420p');
      if (outExt.toLowerCase() === '.mp4' || outExt.toLowerCase() === '.mov') {
        args.push('-movflags', '+faststart');
      }
    } else {
      args.push('-c:v', 'copy');
    }
  } else if (isAudioOnlyOutput) {
    args.push('-vn');
  }

  if (options.muteAudio || !inputProbe.hasAudio) {
    args.push('-an');
  } else {
    if (options.loudnorm) {
      const cfg = typeof options.loudnorm === 'object' ? options.loudnorm : {};
      args.push('-af', `loudnorm=I=${cfg.targetI ?? -16}:TP=${cfg.targetTp ?? -1.5}:LRA=${cfg.targetLra ?? 11}`);
    }
    if (outExt.toLowerCase() === '.wav') {
      args.push('-c:a', 'pcm_s16le');
    } else if (outExt.toLowerCase() === '.mp3') {
      args.push('-c:a', 'libmp3lame', '-q:a', '2');
    } else if (normalize || Boolean(options.loudnorm)) {
      args.push('-c:a', 'aac', '-b:a', '192k');
    } else {
      args.push('-c:a', 'copy');
    }
  }

  args.push(tempOutputPath);

  try {
    await execFileAsync(ffmpegBin, args, { maxBuffer: 16 * 1024 * 1024, signal: options.signal });
    await fs.rename(tempOutputPath, outputPath);
  } catch (err) {
    await fs.rm(tempOutputPath, { force: true }).catch(() => {});
    throw err;
  }

  const outProbe = await probeMediaWithFfprobe(outputPath, ffprobeBin);
  return {
    outputPath,
    outputBytes: outProbe.sizeBytes,
    durationSec: outProbe.durationSec,
    width: outProbe.width,
    height: outProbe.height,
    hasAudio: outProbe.hasAudio,
    videoCodec: outProbe.videoCodec,
    audioCodec: outProbe.audioCodec,
  };
}

export { verifyWebmAlphaPixels, type VerifyWebmAlphaOptions, type WebmAlphaVerificationResult };
