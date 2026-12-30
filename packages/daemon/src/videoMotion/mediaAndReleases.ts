import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { stampHfIdsInPlace } from '@hyperframes/parsers';
import { openComposition } from '@hyperframes/sdk';
import type { MotionLocks } from '@antielement/shared';
import {
  normalizeSafeRelPath,
  StoreError,
  writeFileAtomic,
} from '../store/shared.js';
import {
  loadMotionEngineModule,
  type MotionEngineDriver,
} from './engineDriver.js';
import { createRuntimeNotInstalledError } from './errors.js';
import { assertCompositionUnlocked } from './storageAndLocks.js';

export interface ParsedCaptionCue {
  id: string;
  startSec: number;
  endSec: number;
  text: string;
}

export const ALLOWED_VIDEO_MEDIA_EXTS: ReadonlySet<string> = new Set([
  '.mp4', '.webm', '.mov', '.m4v', '.ogv', '.mkv',
]);
export const ALLOWED_AUDIO_MEDIA_EXTS: ReadonlySet<string> = new Set([
  '.wav', '.mp3', '.m4a', '.aac', '.ogg', '.flac', '.opus',
]);
export const ALLOWED_IMAGE_MEDIA_EXTS: ReadonlySet<string> = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.avif',
]);

export function slugifyFileStem(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'media';
}

export function inferMediaKindFromExt(ext: string): 'video' | 'audio' | 'image' {
  const lower = ext.toLowerCase();
  if (ALLOWED_VIDEO_MEDIA_EXTS.has(lower)) return 'video';
  if (ALLOWED_AUDIO_MEDIA_EXTS.has(lower)) return 'audio';
  return 'image';
}

function parseTimestampToSeconds(raw: string): number {
  const cleaned = raw.trim().replace(',', '.');
  const parts = cleaned.split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n))) {
    throw new StoreError(400, `Invalid caption timestamp "${raw}".`);
  }
  if (parts.length === 3) {
    return Number((parts[0]! * 3600 + parts[1]! * 60 + parts[2]!).toFixed(3));
  }
  if (parts.length === 2) {
    return Number((parts[0]! * 60 + parts[1]!).toFixed(3));
  }
  throw new StoreError(400, `Invalid caption timestamp "${raw}".`);
}

export function parseCaptionsToTranscript(
  format: 'srt' | 'vtt' | 'json',
  content: string,
): { schemaVersion: 1; format: string; updatedAt: string; cues: ParsedCaptionCue[] } {
  if (format === 'json') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch (err) {
      throw new StoreError(
        400,
        `Invalid JSON captions payload: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    const rawCues = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as { cues?: unknown }).cues)
        ? (parsed as { cues: unknown[] }).cues
        : null;
    if (!rawCues) {
      throw new StoreError(400, 'JSON captions must be an array of cues or { cues: [...] }.');
    }
    const cues: ParsedCaptionCue[] = rawCues.map((item, idx) => {
      const obj = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
      const startSec = Number(obj.startSec ?? obj.start ?? 0);
      const endSec = Number(obj.endSec ?? obj.end ?? startSec + 1);
      const text = typeof obj.text === 'string' ? obj.text.trim() : '';
      return {
        id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : `cue-${idx + 1}`,
        startSec: Number.isFinite(startSec) ? startSec : 0,
        endSec: Number.isFinite(endSec) ? endSec : 1,
        text,
      };
    });
    return {
      schemaVersion: 1,
      format: 'json',
      updatedAt: new Date().toISOString(),
      cues,
    };
  }

  const normalized = content
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  const cues: ParsedCaptionCue[] = [];
  let i = 0;

  if (format === 'vtt' && lines[0]?.trim().toUpperCase().startsWith('WEBVTT')) {
    i = 1;
  }

  while (i < lines.length) {
    while (i < lines.length && !lines[i]!.trim()) {
      i += 1;
    }
    if (i >= lines.length) break;

    let cueId = `cue-${cues.length + 1}`;
    let timingLine = lines[i]!.trim();
    if (timingLine.startsWith('NOTE') || timingLine.startsWith('STYLE')) {
      while (i < lines.length && lines[i]!.trim()) i += 1;
      continue;
    }
    if (!timingLine.includes('-->') && i + 1 < lines.length && lines[i + 1]!.includes('-->')) {
      cueId = timingLine;
      i += 1;
      timingLine = lines[i]!.trim();
    }
    const arrowMatch = /^([0-9:.,]+)\s*-->\s*([0-9:.,]+)/.exec(timingLine);
    if (!arrowMatch) {
      i += 1;
      continue;
    }
    const startSec = parseTimestampToSeconds(arrowMatch[1]!);
    const endSec = parseTimestampToSeconds(arrowMatch[2]!);
    i += 1;

    const textLines: string[] = [];
    while (i < lines.length && lines[i]!.trim() !== '') {
      textLines.push(lines[i]!.trim());
      i += 1;
    }
    cues.push({
      id: cueId,
      startSec,
      endSec: Math.max(startSec, endSec),
      text: textLines.join('\n'),
    });
  }

  return {
    schemaVersion: 1,
    format,
    updatedAt: new Date().toISOString(),
    cues,
  };
}

export async function insertImportedMediaTracksIntoComposition(params: {
  artifactDir: string;
  compositionRelPath: string;
  compositionId: string;
  assetRelPath: string;
  mediaKind: 'video' | 'audio' | 'image';
  startSec?: number;
  durationSec?: number;
  trackIndex?: number;
  motionLocks: MotionLocks;
}): Promise<{ insertedHfIds: string[] }> {
  assertCompositionUnlocked(params.compositionId, params.compositionRelPath, params.motionLocks);
  const compAbs = path.join(params.artifactDir, ...params.compositionRelPath.split('/'));
  const html = await fs.readFile(compAbs, 'utf8');
  const comp = await openComposition(html, { history: false });

  const baseDir = path.posix.dirname(params.compositionRelPath);
  const srcFromComp =
    baseDir === '.'
      ? params.assetRelPath
      : path.posix.relative(baseDir, params.assetRelPath);

  const start = params.startSec ?? 0;
  const duration = params.durationSec ?? 5;
  const baseTrack = params.trackIndex ?? 1;
  const shortTag = crypto.randomUUID().slice(0, 6);
  const insertedHfIds: string[] = [];

  try {
    const roots = comp.getRootElements();
    const parentId = roots[0]?.scopedId ?? null;
    const childCount = roots[0]?.children.length ?? 0;

    if (params.mediaKind === 'video') {
      const linkKey = `link-${shortTag}`;
      const vidId = `video-${shortTag}`;
      const audId = `audio-${shortTag}`;
      const vidHf = comp.addElement(
        parentId,
        childCount,
        `<video id="${vidId}" src="${srcFromComp}" muted playsinline data-link="${linkKey}" data-start="${start}" data-duration="${duration}" data-track-index="${baseTrack}"></video>`,
      );
      const audHf = comp.addElement(
        parentId,
        childCount + 1,
        `<audio id="${audId}" src="${srcFromComp}" data-link="${linkKey}" data-start="${start}" data-duration="${duration}" data-track-index="${baseTrack + 1}" data-volume="1"></audio>`,
      );
      insertedHfIds.push(vidHf, audHf);
    } else if (params.mediaKind === 'audio') {
      const audId = `audio-${shortTag}`;
      const audHf = comp.addElement(
        parentId,
        childCount,
        `<audio id="${audId}" src="${srcFromComp}" data-start="${start}" data-duration="${duration}" data-track-index="${baseTrack}" data-volume="1"></audio>`,
      );
      insertedHfIds.push(audHf);
    } else {
      const imgId = `image-${shortTag}`;
      const imgHf = comp.addElement(
        parentId,
        childCount,
        `<img id="${imgId}" src="${srcFromComp}" alt="" data-start="${start}" data-duration="${duration}" data-track-index="${baseTrack}" />`,
      );
      insertedHfIds.push(imgHf);
    }

    await writeFileAtomic(compAbs, stampHfIdsInPlace(comp.serialize()));
    return { insertedHfIds };
  } finally {
    comp.dispose();
  }
}

export async function probeMediaOnDiskOpportunistically(params: {
  artifactDir: string;
  assetRelPath: string;
  destAbs: string;
  mediaKind: 'video' | 'audio' | 'image';
  initialDurationSec?: number;
  driver?: MotionEngineDriver;
}): Promise<{
  durationSec?: number;
  width?: number;
  height?: number;
  waveformRelPath?: string;
  peaks?: number[];
}> {
  let probedDurationSec = params.initialDurationSec;
  let probedWidth: number | undefined;
  let probedHeight: number | undefined;
  let waveformRelPath: string | undefined;
  let probedPeaks: number[] | undefined;

  if (!params.driver || (params.mediaKind !== 'video' && params.mediaKind !== 'audio')) {
    return {
      ...(probedDurationSec !== undefined ? { durationSec: probedDurationSec } : {}),
    };
  }

  try {
    const tcStatus = await params.driver.toolchain.getStatus();
    if (tcStatus.ffprobe.installed && tcStatus.ffprobe.executablePath) {
      const probeFn =
        params.driver.probeMediaWithFfprobe ??
        (await loadMotionEngineModule())?.probeMediaWithFfprobe;
      if (typeof probeFn === 'function') {
        const probe = await probeFn(params.destAbs, tcStatus.ffprobe.executablePath);
        if (probedDurationSec === undefined && probe.durationSec > 0) {
          probedDurationSec = Number(probe.durationSec.toFixed(3));
        }
        probedWidth = probe.width;
        probedHeight = probe.height;
      }
    }
    if (tcStatus.ffmpeg.installed && tcStatus.ffmpeg.executablePath) {
      const peaksFn =
        params.driver.extractAudioWaveformPeaks ??
        (await loadMotionEngineModule())?.extractAudioWaveformPeaks;
      if (typeof peaksFn === 'function') {
        const peaks = await peaksFn(params.destAbs, tcStatus.ffmpeg.executablePath, 96);
        if (peaks.length > 0) {
          probedPeaks = peaks;
          const wfBase = path.posix.basename(
            params.assetRelPath,
            path.posix.extname(params.assetRelPath),
          );
          waveformRelPath = `assets/waveforms/${wfBase}.peaks.json`;
          await writeFileAtomic(
            path.join(params.artifactDir, ...waveformRelPath.split('/')),
            JSON.stringify(
              {
                schemaVersion: 1,
                assetRelPath: params.assetRelPath,
                durationSec: probedDurationSec ?? 5,
                ...(probedWidth ? { width: probedWidth } : {}),
                ...(probedHeight ? { height: probedHeight } : {}),
                peaks,
                probedBy: 'ffmpeg',
                updatedAt: new Date().toISOString(),
              },
              null,
              2,
            ) + '\n',
          );
        }
      }
    }
  } catch {
    // Zero-FFmpeg Tier A mode: server-side probe is strictly opportunistic and never blocks import.
  }

  return {
    ...(probedDurationSec !== undefined ? { durationSec: probedDurationSec } : {}),
    ...(probedWidth !== undefined ? { width: probedWidth } : {}),
    ...(probedHeight !== undefined ? { height: probedHeight } : {}),
    ...(waveformRelPath ? { waveformRelPath } : {}),
    ...(probedPeaks ? { peaks: probedPeaks } : {}),
  };
}

export async function importMotionMediaAsset(params: {
  artifactDir: string;
  sourcePath?: string;
  fileName?: string;
  contentBase64?: string;
  mediaKind?: 'video' | 'audio' | 'image';
  insertTrack?: boolean;
  compositionRelPath?: string;
  compositionId?: string;
  startSec?: number;
  durationSec?: number;
  trackIndex?: number;
  motionLocks: MotionLocks;
  driver?: MotionEngineDriver;
}): Promise<{
  assetRelPath: string;
  mediaKind: 'video' | 'audio' | 'image';
  sizeBytes: number;
  sha256Short: string;
  insertedHfIds: string[];
  durationSec?: number;
  width?: number;
  height?: number;
  waveformRelPath?: string;
  peaks?: number[];
}> {
  let bytes: Buffer;
  let originalName: string;

  if (typeof params.contentBase64 === 'string' && params.contentBase64.trim()) {
    const rawB64 = params.contentBase64.replace(/^data:[^;]+;base64,/i, '').trim();
    bytes = Buffer.from(rawB64, 'base64');
    originalName = params.fileName?.trim() || 'imported.bin';
  } else if (typeof params.sourcePath === 'string' && params.sourcePath.trim()) {
    const resolvedSrc = path.resolve(params.sourcePath.trim());
    const stat = await fs.stat(resolvedSrc).catch(() => null);
    if (!stat || !stat.isFile()) {
      throw new StoreError(404, `Source media file "${params.sourcePath}" does not exist.`);
    }
    bytes = await fs.readFile(resolvedSrc);
    originalName = params.fileName?.trim() || path.basename(resolvedSrc);
  } else {
    throw new StoreError(400, 'Media import requires either "sourcePath" or "contentBase64".');
  }

  const ext = path.extname(originalName).toLowerCase() || '.bin';
  const stem = slugifyFileStem(path.basename(originalName, ext));
  const hash8 = crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 8);
  const immutableName = `${stem}-${hash8}${ext}`;
  const assetRelPath = `assets/media/${immutableName}`;
  const destAbs = path.join(params.artifactDir, 'assets', 'media', immutableName);

  await fs.mkdir(path.dirname(destAbs), { recursive: true });
  try {
    await fs.writeFile(destAbs, bytes, { flag: 'wx' });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
      throw err;
    }
  }

  const resolvedKind = params.mediaKind ?? inferMediaKindFromExt(ext);
  const probed = await probeMediaOnDiskOpportunistically({
    artifactDir: params.artifactDir,
    assetRelPath,
    destAbs,
    mediaKind: resolvedKind,
    initialDurationSec: params.durationSec,
    driver: params.driver,
  });

  let insertedHfIds: string[] = [];
  if (params.insertTrack) {
    const inserted = await insertImportedMediaTracksIntoComposition({
      artifactDir: params.artifactDir,
      compositionRelPath: params.compositionRelPath ?? 'index.html',
      compositionId: params.compositionId ?? 'root',
      assetRelPath,
      mediaKind: resolvedKind,
      startSec: params.startSec,
      durationSec: probed.durationSec,
      trackIndex: params.trackIndex,
      motionLocks: params.motionLocks,
    });
    insertedHfIds = inserted.insertedHfIds;
  }

  return {
    assetRelPath,
    mediaKind: resolvedKind,
    sizeBytes: bytes.byteLength,
    sha256Short: hash8,
    insertedHfIds,
    ...(probed.durationSec !== undefined ? { durationSec: probed.durationSec } : {}),
    ...(probed.width !== undefined ? { width: probed.width } : {}),
    ...(probed.height !== undefined ? { height: probed.height } : {}),
    ...(probed.waveformRelPath ? { waveformRelPath: probed.waveformRelPath } : {}),
    ...(probed.peaks ? { peaks: probed.peaks } : {}),
  };
}

export async function saveClientMediaProbe(params: {
  artifactDir: string;
  assetRelPath: string;
  durationSec: number;
  width?: number;
  height?: number;
  peaks?: number[];
  insertToComposition?: boolean;
  compositionRelPath?: string;
  compositionId?: string;
  startSec?: number;
  trackIndex?: number;
  motionLocks: MotionLocks;
}): Promise<{
  assetRelPath: string;
  waveformRelPath: string;
  probe: { durationSec: number; width?: number; height?: number; peakCount: number };
  insertedHfIds: string[];
}> {
  const safeAssetRel = normalizeSafeRelPath(params.assetRelPath, 'assetRelPath');
  if (
    typeof params.durationSec !== 'number' ||
    !Number.isFinite(params.durationSec) ||
    params.durationSec <= 0
  ) {
    throw new StoreError(400, 'save_client_probe requires positive finite "durationSec".');
  }

  const assetAbs = path.join(params.artifactDir, ...safeAssetRel.split('/'));
  if (!fsSync.existsSync(assetAbs)) {
    throw new StoreError(404, `Asset "${safeAssetRel}" does not exist in Motion artifact.`);
  }

  const normalizedPeaks = Array.isArray(params.peaks)
    ? params.peaks
        .map((n) => Number(n))
        .filter((n) => Number.isFinite(n))
        .map((n) => Number(Math.max(0, Math.min(1, n)).toFixed(4)))
    : [];

  const baseName = path.posix.basename(safeAssetRel, path.posix.extname(safeAssetRel));
  const waveformRelPath = `assets/waveforms/${baseName}.peaks.json`;
  const waveformPayload = {
    schemaVersion: 1,
    assetRelPath: safeAssetRel,
    durationSec: params.durationSec,
    ...(typeof params.width === 'number' && params.width > 0 ? { width: params.width } : {}),
    ...(typeof params.height === 'number' && params.height > 0 ? { height: params.height } : {}),
    peaks: normalizedPeaks,
    probedBy: 'chromium-native',
    updatedAt: new Date().toISOString(),
  };
  let insertedHfIds: string[] = [];
  if (params.insertToComposition) {
    const ext = path.posix.extname(safeAssetRel);
    const inserted = await insertImportedMediaTracksIntoComposition({
      artifactDir: params.artifactDir,
      compositionRelPath: params.compositionRelPath ?? 'index.html',
      compositionId: params.compositionId ?? 'root',
      assetRelPath: safeAssetRel,
      mediaKind: inferMediaKindFromExt(ext),
      startSec: params.startSec,
      durationSec: params.durationSec,
      trackIndex: params.trackIndex,
      motionLocks: params.motionLocks,
    });
    insertedHfIds = inserted.insertedHfIds;
  }

  await writeFileAtomic(
    path.join(params.artifactDir, ...waveformRelPath.split('/')),
    JSON.stringify(waveformPayload, null, 2) + '\n',
  );

  return {
    assetRelPath: safeAssetRel,
    waveformRelPath,
    probe: {
      durationSec: params.durationSec,
      ...(params.width !== undefined ? { width: params.width } : {}),
      ...(params.height !== undefined ? { height: params.height } : {}),
      peakCount: normalizedPeaks.length,
    },
    insertedHfIds,
  };
}

export async function trimOrTranscodeMotionMedia(params: {
  artifactDir: string;
  assetRelPath?: string;
  sourcePath?: string;
  trimStartSec?: number;
  durationSec?: number;
  loudnorm?: boolean;
  driver: MotionEngineDriver;
}): Promise<{
  assetRelPath: string;
  sizeBytes: number;
  durationSec?: number;
}> {
  const inputAbs =
    params.sourcePath && params.sourcePath.trim()
      ? path.resolve(params.sourcePath.trim())
      : path.join(
          params.artifactDir,
          ...normalizeSafeRelPath(params.assetRelPath ?? '', 'assetRelPath').split('/'),
        );
  if (!fsSync.existsSync(inputAbs)) {
    throw new StoreError(404, `Media asset "${params.sourcePath || params.assetRelPath}" not found.`);
  }
  const status = await params.driver.toolchain.getStatus();
  if (!status.ffmpeg.installed || !status.ffmpeg.executablePath) {
    throw createRuntimeNotInstalledError(status);
  }
  const transcodeFn =
    params.driver.trimOrTranscodeMedia ??
    (await loadMotionEngineModule())?.trimOrTranscodeMedia;
  if (typeof transcodeFn !== 'function') {
    throw createRuntimeNotInstalledError(status);
  }

  const ext = path.extname(inputAbs).toLowerCase() || '.mp4';
  const stem = slugifyFileStem(path.basename(inputAbs, ext));
  const tmpOut = path.join(
    params.artifactDir,
    'assets',
    'media',
    `.transcode-${crypto.randomUUID().slice(0, 8)}${ext}`,
  );
  await fs.mkdir(path.dirname(tmpOut), { recursive: true });
  try {
    const res = await transcodeFn({
      inputPath: inputAbs,
      outputPath: tmpOut,
      ffmpegPath: status.ffmpeg.executablePath,
      ffprobePath: status.ffprobe.executablePath,
      trimStartSec: params.trimStartSec,
      durationSec: params.durationSec,
      loudnorm: params.loudnorm,
    });
    const bytes = await fs.readFile(tmpOut);
    const hash8 = crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 8);
    const finalName = `${stem}-${hash8}${ext}`;
    const finalAbs = path.join(params.artifactDir, 'assets', 'media', finalName);
    if (!fsSync.existsSync(finalAbs)) {
      await fs.rename(tmpOut, finalAbs);
    } else {
      await fs.rm(tmpOut, { force: true });
    }
    return {
      assetRelPath: `assets/media/${finalName}`,
      sizeBytes: bytes.byteLength,
      durationSec: res.durationSec,
    };
  } catch (err) {
    await fs.rm(tmpOut, { force: true }).catch(() => {});
    throw err;
  }
}

export * from './releaseOps.js';
