import type { MotionApiClient } from './motionApiClient';

export const DEFAULT_WAVEFORM_BUCKET_COUNT = 120;
/**
 * Maximum file size decoded inline in renderer WebAudio (`32 MiB`).
 * Larger files probe exact duration/dimensions via 0-copy `URL.createObjectURL(file)`
 * without allocating a multi-hundred-MiB `ArrayBuffer` in the Chromium renderer heap.
 */
export const MAX_INLINE_WEBAUDIO_DECODE_BYTES = 32 * 1024 * 1024;

export type DetectedMotionFileKind = 'video' | 'audio' | 'captions' | 'unsupported';

export interface ChromiumMediaProbeResult {
  supportedByChromium: boolean;
  mediaKind: 'video' | 'audio';
  durationSec: number;
  width?: number;
  height?: number;
  peaks: number[];
  requiresTierBTranscode: boolean;
  skippedInlineWaveformDecode?: boolean;
  reason?: string;
}

export interface NativeMediaImportOutcome {
  assetRelPath: string;
  mediaKind: 'video' | 'audio';
  probe: ChromiumMediaProbeResult;
  savedClientProbe: boolean;
}

export function detectMotionImportFileKind(
  fileName: string,
  mimeType = '',
): { kind: DetectedMotionFileKind; captionFormat?: 'srt' | 'vtt' | 'json' } {
  const lower = fileName.trim().toLowerCase();
  const mime = mimeType.trim().toLowerCase();

  if (lower.endsWith('.srt')) {
    return { kind: 'captions', captionFormat: 'srt' };
  }
  if (lower.endsWith('.vtt')) {
    return { kind: 'captions', captionFormat: 'vtt' };
  }
  if (lower.endsWith('.transcript.json') || lower === 'transcript.json') {
    return { kind: 'captions', captionFormat: 'json' };
  }
  if (
    mime.startsWith('video/') ||
    /\.(mp4|webm|mov|m4v|ogv)$/i.test(lower)
  ) {
    return { kind: 'video' };
  }
  if (
    mime.startsWith('audio/') ||
    /\.(mp3|wav|m4a|aac|ogg|flac|opus)$/i.test(lower)
  ) {
    return { kind: 'audio' };
  }
  return { kind: 'unsupported' };
}

/**
 * Computes deterministic normalized `[0..1]` waveform peaks across `bucketCount` buckets
 * (default 120) from decoded Web Audio PCM channel arrays. Pure & zero-FFmpeg.
 */
export function computeNormalizedWaveformPeaks(
  channels: readonly ArrayLike<number>[],
  bucketCount = DEFAULT_WAVEFORM_BUCKET_COUNT,
): number[] {
  const safeBuckets = Math.max(1, Math.min(1024, Math.floor(bucketCount)));
  const firstChannel = channels[0];
  if (!firstChannel || firstChannel.length === 0) {
    return Array.from({ length: safeBuckets }, () => 0);
  }

  const totalSamples = firstChannel.length;
  const channelCount = channels.length;
  const rawPeaks = new Array<number>(safeBuckets).fill(0);
  let globalMax = 0;

  for (let b = 0; b < safeBuckets; b += 1) {
    const startIdx = Math.floor((b * totalSamples) / safeBuckets);
    const endIdx = Math.max(startIdx + 1, Math.floor(((b + 1) * totalSamples) / safeBuckets));
    const clampedEnd = Math.min(totalSamples, endIdx);
    // Stride large buffers so 10-minute 48 kHz files compute in < 4 ms on the UI thread.
    const span = clampedEnd - startIdx;
    const step = Math.max(1, Math.floor(span / 512));

    let bucketPeak = 0;
    for (let i = startIdx; i < clampedEnd; i += step) {
      for (let ch = 0; ch < channelCount; ch += 1) {
        const sample = Math.abs(channels[ch]?.[i] ?? 0);
        if (sample > bucketPeak) {
          bucketPeak = sample;
        }
      }
    }
    rawPeaks[b] = bucketPeak;
    if (bucketPeak > globalMax) {
      globalMax = bucketPeak;
    }
  }

  if (globalMax <= 1e-7) {
    return Array.from({ length: safeBuckets }, () => 0);
  }

  return rawPeaks.map((peak) => Math.round((peak / globalMax) * 10000) / 10000);
}

async function decodeWaveformPeaksInWebAudio(
  buffer: ArrayBuffer,
  bucketCount: number,
): Promise<number[] | null> {
  if (typeof globalThis === 'undefined') return null;
  const g = globalThis as unknown as {
    OfflineAudioContext?: typeof OfflineAudioContext;
    webkitOfflineAudioContext?: typeof OfflineAudioContext;
    AudioContext?: typeof AudioContext;
  };
  const OfflineCtx = g.OfflineAudioContext ?? g.webkitOfflineAudioContext;

  try {
    if (OfflineCtx) {
      const ctx = new OfflineCtx(1, 1, 44100);
      const audioBuf = await ctx.decodeAudioData(buffer.slice(0));
      const channels: Float32Array[] = [];
      for (let ch = 0; ch < audioBuf.numberOfChannels; ch += 1) {
        channels.push(audioBuf.getChannelData(ch));
      }
      return computeNormalizedWaveformPeaks(channels, bucketCount);
    }
    if (g.AudioContext) {
      const ctx = new g.AudioContext();
      try {
        const audioBuf = await ctx.decodeAudioData(buffer.slice(0));
        const channels: Float32Array[] = [];
        for (let ch = 0; ch < audioBuf.numberOfChannels; ch += 1) {
          channels.push(audioBuf.getChannelData(ch));
        }
        return computeNormalizedWaveformPeaks(channels, bucketCount);
      } finally {
        await ctx.close().catch(() => {});
      }
    }
  } catch {
    // Silent video tracks or unsupported audio streams fall back gracefully.
  }
  return null;
}

function probeOffscreenMediaElement(
  file: File,
  mediaKind: 'video' | 'audio',
  timeoutMs: number,
): Promise<{ durationSec: number; width?: number; height?: number }> {
  return new Promise((resolve, reject) => {
    if (typeof document === 'undefined' || typeof URL === 'undefined') {
      reject(new Error('Chromium DOM media elements unavailable in current environment'));
      return;
    }

    const objectUrl = URL.createObjectURL(file);
    const el =
      mediaKind === 'video'
        ? document.createElement('video')
        : document.createElement('audio');
    el.preload = 'metadata';
    el.muted = true;
    if (mediaKind === 'video') {
      (el as HTMLVideoElement).playsInline = true;
    }

    let settled = false;
    const cleanup = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      el.removeAttribute('src');
      try {
        el.load();
      } catch {
        // Ignore teardown errors.
      }
      URL.revokeObjectURL(objectUrl);
    };

    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out probing ${file.name} metadata`));
    }, timeoutMs);

    el.addEventListener(
      'loadedmetadata',
      () => {
        const rawDuration = el.duration;
        if (!Number.isFinite(rawDuration) || rawDuration <= 0) {
          cleanup();
          reject(new Error(`Invalid or unseekable media duration for ${file.name}`));
          return;
        }
        const width =
          mediaKind === 'video' && (el as HTMLVideoElement).videoWidth > 0
            ? (el as HTMLVideoElement).videoWidth
            : undefined;
        const height =
          mediaKind === 'video' && (el as HTMLVideoElement).videoHeight > 0
            ? (el as HTMLVideoElement).videoHeight
            : undefined;
        cleanup();
        resolve({
          durationSec: Math.round(rawDuration * 1000) / 1000,
          ...(width ? { width } : {}),
          ...(height ? { height } : {}),
        });
      },
      { once: true },
    );

    el.addEventListener(
      'error',
      () => {
        const mediaErr = el.error?.message || 'Codec or container unsupported by Chromium';
        cleanup();
        reject(new Error(mediaErr));
      },
      { once: true },
    );

    el.src = objectUrl;
  });
}

/**
 * Builds lightweight tapered envelope fallback peaks when inline WebAudio decoding is
 * skipped for files `> MAX_INLINE_WEBAUDIO_DECODE_BYTES` and Daemon Tier B `ffmpeg` is absent.
 */
export function createFallbackEnvelopePeaks(
  bucketCount = DEFAULT_WAVEFORM_BUCKET_COUNT,
): number[] {
  const safeBuckets = Math.max(1, Math.min(1024, Math.floor(bucketCount)));
  return Array.from({ length: safeBuckets }, (_, idx) => {
    const ratio = safeBuckets <= 1 ? 0.5 : idx / (safeBuckets - 1);
    const edgeDistance = Math.min(ratio, 1 - ratio);
    const edgeTaper = Math.min(1, edgeDistance / 0.08);
    const ripple = 0.06 * Math.sin(idx * 0.65);
    const value = Math.max(0.18, Math.min(0.6, (0.38 + ripple) * (0.45 + 0.55 * edgeTaper)));
    return Math.round(value * 10000) / 10000;
  });
}

/**
 * Probes local `.mp4 / .webm / .mp3 / .wav` files directly in Electron's Chromium
 * renderer (`<video>`/`<audio>` + `OfflineAudioContext.decodeAudioData`) with zero
 * dependency on Tier B FFmpeg. Never throws on unsupported codecs — returns
 * `{ supportedByChromium: false, requiresTierBTranscode: true }` instead.
 */
export async function probeLocalMediaFileInChromium(
  file: File,
  options?: {
    mediaKind?: 'video' | 'audio';
    bucketCount?: number;
    timeoutMs?: number;
    maxInlineWebAudioBytes?: number;
  },
): Promise<ChromiumMediaProbeResult> {
  const detected = detectMotionImportFileKind(file.name, file.type);
  const mediaKind: 'video' | 'audio' =
    options?.mediaKind ?? (detected.kind === 'audio' ? 'audio' : 'video');
  const bucketCount = options?.bucketCount ?? DEFAULT_WAVEFORM_BUCKET_COUNT;
  const timeoutMs = options?.timeoutMs ?? 6000;
  const maxInlineBytes = options?.maxInlineWebAudioBytes ?? MAX_INLINE_WEBAUDIO_DECODE_BYTES;

  try {
    const meta = await probeOffscreenMediaElement(file, mediaKind, timeoutMs);
    if (file.size > maxInlineBytes) {
      return {
        supportedByChromium: true,
        mediaKind,
        durationSec: meta.durationSec,
        ...(meta.width ? { width: meta.width } : {}),
        ...(meta.height ? { height: meta.height } : {}),
        peaks: createFallbackEnvelopePeaks(bucketCount),
        requiresTierBTranscode: false,
        skippedInlineWaveformDecode: true,
      };
    }

    const arrayBuffer = await file.arrayBuffer();
    const decodedPeaks = await decodeWaveformPeaksInWebAudio(arrayBuffer, bucketCount);
    return {
      supportedByChromium: true,
      mediaKind,
      durationSec: meta.durationSec,
      ...(meta.width ? { width: meta.width } : {}),
      ...(meta.height ? { height: meta.height } : {}),
      peaks: decodedPeaks ?? Array.from({ length: bucketCount }, () => 0),
      requiresTierBTranscode: false,
      skippedInlineWaveformDecode: false,
    };
  } catch (err) {
    return {
      supportedByChromium: false,
      mediaKind,
      durationSec: 0,
      peaks: [],
      requiresTierBTranscode: true,
      reason: err instanceof Error ? err.message : 'Unsupported media codec',
    };
  }
}

/**
 * Full Zero-FFmpeg streaming media import pipeline:
 * 1. Probes duration & dimensions via 0-copy `URL.createObjectURL(file)` (and 120-bucket
 *    WebAudio waveform peaks only when `file.size <= 32 MiB`);
 * 2. Streams raw binary `File` directly to Daemon (`POST .../video-motion/media/upload`)
 *    without Base64 encoding or 48 MiB JSON body ceilings;
 * 3. Persists `save_client_probe` (preferring Daemon disk `ffmpeg` peaks when available for
 *    `> 32 MiB` files) so timeline waveforms and `<video muted playsinline>` + `<audio>`
 *    tracks work immediately without Tier B FFmpeg installed.
 */
export async function importMediaWithNativeProbe(params: {
  file: File;
  apiClient: MotionApiClient;
  insertToComposition?: boolean;
  compositionId?: string;
  expectedRevision?: number;
  probeOverride?: (file: File) => Promise<ChromiumMediaProbeResult>;
}): Promise<NativeMediaImportOutcome> {
  const detected = detectMotionImportFileKind(params.file.name, params.file.type);
  const mediaKind: 'video' | 'audio' = detected.kind === 'audio' ? 'audio' : 'video';
  const insertToComposition = params.insertToComposition ?? true;

  const initialProbe = params.probeOverride
    ? await params.probeOverride(params.file)
    : await probeLocalMediaFileInChromium(params.file, { mediaKind });

  const hasValidClientProbe =
    initialProbe.supportedByChromium && initialProbe.durationSec > 0;

  const uploadRes = await params.apiClient.uploadMotionMediaStream({
    file: params.file,
    fileName: params.file.name,
    mediaKind,
    insertTrack: hasValidClientProbe ? false : insertToComposition,
    ...(params.compositionId ? { compositionId: params.compositionId } : {}),
    ...(params.expectedRevision !== undefined
      ? { expectedRevision: params.expectedRevision }
      : {}),
  });

  if (typeof uploadRes.assetRelPath !== 'string' || !uploadRes.assetRelPath.trim()) {
    throw new Error('Streaming media upload response did not return a valid "assetRelPath".');
  }
  const assetRelPath = uploadRes.assetRelPath.trim();

  const daemonDiskPeaks =
    Array.isArray(uploadRes.peaks) && uploadRes.peaks.length > 0 ? uploadRes.peaks : null;
  const effectivePeaks =
    initialProbe.skippedInlineWaveformDecode && daemonDiskPeaks
      ? daemonDiskPeaks
      : initialProbe.peaks.length > 0
        ? initialProbe.peaks
        : daemonDiskPeaks ?? createFallbackEnvelopePeaks(DEFAULT_WAVEFORM_BUCKET_COUNT);

  const probe: ChromiumMediaProbeResult = {
    ...initialProbe,
    peaks: hasValidClientProbe ? effectivePeaks : daemonDiskPeaks ?? initialProbe.peaks,
  };

  if (hasValidClientProbe) {
    await params.apiClient.manageMotionMedia({
      action: 'save_client_probe',
      assetRelPath,
      durationSec: probe.durationSec,
      ...(probe.width ? { width: probe.width } : {}),
      ...(probe.height ? { height: probe.height } : {}),
      peaks: probe.peaks,
      insertToComposition,
    });
    return {
      assetRelPath,
      mediaKind,
      probe,
      savedClientProbe: true,
    };
  }

  return {
    assetRelPath,
    mediaKind,
    probe,
    savedClientProbe: false,
  };
}
