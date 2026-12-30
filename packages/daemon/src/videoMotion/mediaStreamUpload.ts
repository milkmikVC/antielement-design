import crypto from 'node:crypto';
import { once } from 'node:events';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import type http from 'node:http';
import path from 'node:path';
import {
  getArtifactDir,
  type ArtifactMeta,
  type MotionLocks,
  type ProjectManifest,
} from '@antielement/shared';
import {
  assertArtifactNotArchived,
  assertSafeIdOrThrow,
  readManifestOrThrow,
  StoreError,
  withProjectLock,
  writeManifest,
} from '../store/shared.js';
import type { MotionEngineDriver } from './engineDriver.js';
import { createVersionConflictError, MotionServiceError } from './errors.js';
import {
  ALLOWED_AUDIO_MEDIA_EXTS,
  ALLOWED_IMAGE_MEDIA_EXTS,
  ALLOWED_VIDEO_MEDIA_EXTS,
  inferMediaKindFromExt,
  insertImportedMediaTracksIntoComposition,
  probeMediaOnDiskOpportunistically,
  slugifyFileStem,
} from './mediaAndReleases.js';
import {
  buildMotionSummary,
  ensureStarterInitializedUnderLock,
} from './motionReadAndStarter.js';
import { parseMotionProjectOutline } from './outlineParser.js';
import {
  assertCompositionUnlocked,
  assertMotionArtifactUnlocked,
  readMotionLocksForArtifact,
  readMotionVibitMeta,
  type StoredMotionVibitMeta,
  writeMotionVibitMeta,
} from './storageAndLocks.js';
import { closeWriteStream } from './zipCentralDirReader.js';

/** Default 4 GiB binary streaming media upload ceiling. */
export const MAX_MOTION_MEDIA_STREAM_UPLOAD_BYTES = 4 * 1024 * 1024 * 1024;
const UPLOAD_WRITE_HIGH_WATER_MARK = 64 * 1024; // 64 KiB constant buffer budget
const DUAL_AV_CONTAINER_EXTS: ReadonlySet<string> = new Set(['.webm', '.mp4', '.ogg']);

export interface HandleMotionMediaStreamUploadParams {
  req: http.IncomingMessage;
  projectId: string;
  artifactId: string;
  url: URL;
  isMcpRequest: boolean;
  driver: MotionEngineDriver;
  homeDir?: string;
  maxUploadBytes?: number;
}

export interface HandleMotionMediaStreamUploadOutcome {
  response: Record<string, unknown>;
  mutatedProject: boolean;
  manifest: ProjectManifest;
  meta: ArtifactMeta;
  revision: number;
}

export function validateMotionMediaUploadFileNameAndKind(
  rawFileName: string,
  rawMediaKind?: string | null,
): { safeFileName: string; ext: string; mediaKind: 'video' | 'audio' | 'image' } {
  const trimmedName = rawFileName.trim();
  if (!trimmedName || /[\u0000-\u001f]/.test(trimmedName)) {
    throw new StoreError(400, 'Query parameter "fileName" is required.', 'INVALID_MEDIA_FILENAME');
  }
  const safeFileName = path.posix.basename(trimmedName.replace(/\\/g, '/')).trim();
  if (!safeFileName || safeFileName === '.' || safeFileName === '..') {
    throw new StoreError(400, `Invalid media fileName "${rawFileName}".`, 'INVALID_MEDIA_FILENAME');
  }

  const ext = path.posix.extname(safeFileName).toLowerCase();
  const isKnownExt =
    ALLOWED_VIDEO_MEDIA_EXTS.has(ext) ||
    ALLOWED_AUDIO_MEDIA_EXTS.has(ext) ||
    ALLOWED_IMAGE_MEDIA_EXTS.has(ext);
  if (!ext || !isKnownExt) {
    throw new StoreError(
      400,
      `Unsupported media file extension "${ext || '(none)'}" for "${safeFileName}".`,
      'UNSUPPORTED_MEDIA_EXTENSION',
    );
  }

  const normalizedKind = rawMediaKind?.trim().toLowerCase() || undefined;
  if (normalizedKind !== undefined && normalizedKind !== 'video' && normalizedKind !== 'audio' && normalizedKind !== 'image') {
    throw new StoreError(400, `Invalid mediaKind "${rawMediaKind}".`, 'UNSUPPORTED_MEDIA_KIND');
  }

  const incompatible =
    (normalizedKind === 'image' && !ALLOWED_IMAGE_MEDIA_EXTS.has(ext)) ||
    (normalizedKind === 'video' && !ALLOWED_VIDEO_MEDIA_EXTS.has(ext) && !DUAL_AV_CONTAINER_EXTS.has(ext)) ||
    (normalizedKind === 'audio' && !ALLOWED_AUDIO_MEDIA_EXTS.has(ext) && !DUAL_AV_CONTAINER_EXTS.has(ext));
  if (incompatible) {
    throw new StoreError(
      400,
      `File extension "${ext}" does not match mediaKind "${normalizedKind}".`,
      'UNSUPPORTED_MEDIA_EXTENSION',
    );
  }

  return { safeFileName, ext, mediaKind: normalizedKind ?? inferMediaKindFromExt(ext) };
}

function parseBooleanSearchParam(raw: string | null, paramName: string): boolean {
  if (raw === null || raw.trim() === '') return false;
  const lower = raw.trim().toLowerCase();
  if (lower === 'true' || lower === '1') return true;
  if (lower === 'false' || lower === '0') return false;
  throw new StoreError(400, `Query parameter "${paramName}" must be "true" or "false".`);
}

function parseOptionalNonNegNumberParam(
  raw: string | null,
  paramName: string,
  requireInt: boolean,
): number | undefined {
  if (raw === null || raw.trim() === '') return undefined;
  const num = Number(raw.trim());
  const valid = requireInt ? Number.isInteger(num) && num >= 0 : Number.isFinite(num) && num >= 0;
  if (!valid) {
    throw new StoreError(
      400,
      `Query parameter "${paramName}" must be a non-negative ${requireInt ? 'integer' : 'number'}.`,
    );
  }
  return num;
}

function waitForWriteDrainOrReqAbort(
  outStream: fsSync.WriteStream,
  req: http.IncomingMessage,
  onAbortDetected: () => void,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      outStream.off('drain', onDrain);
      outStream.off('error', onOutError);
      req.off('aborted', onAborted);
      req.off('close', onClose);
      req.off('error', onReqError);
    };
    const onDrain = () => {
      cleanup();
      resolve();
    };
    const onOutError = (err: Error) => {
      cleanup();
      reject(err);
    };
    const onAborted = () => {
      onAbortDetected();
      cleanup();
      reject(new StoreError(400, 'Media upload aborted during disk flush.', 'UPLOAD_ABORTED'));
    };
    const onClose = () => {
      if (!req.complete) {
        onAbortDetected();
        cleanup();
        reject(new StoreError(400, 'Media upload socket closed early.', 'UPLOAD_ABORTED'));
      }
    };
    const onReqError = (err: Error) => {
      onAbortDetected();
      cleanup();
      reject(err);
    };
    outStream.on('drain', onDrain);
    outStream.on('error', onOutError);
    req.on('aborted', onAborted);
    req.on('close', onClose);
    req.on('error', onReqError);
  });
}

function assertExpectedRevisionMatches(params: {
  artifactId: string;
  expectedRevision: number | undefined;
  isMcpRequest: boolean;
  motionMeta: StoredMotionVibitMeta | null;
}): void {
  const { artifactId, expectedRevision, isMcpRequest, motionMeta } = params;
  const currentRevision = motionMeta?.revision ?? 1;
  if (isMcpRequest && motionMeta && motionMeta.revision >= 1 && expectedRevision === undefined) {
    throw new MotionServiceError(
      409,
      `Agent media upload on existing Motion artifact "${artifactId}" requires "expectedRevision" (current revision is ${motionMeta.revision}).`,
      'REVISION_REQUIRED',
      {
        currentRevision: motionMeta.revision,
        recentUserPatches: motionMeta.recentUserPatches ?? [],
      },
    );
  }
  if (expectedRevision !== undefined && expectedRevision !== currentRevision) {
    const deltas = (motionMeta?.recentUserPatches ?? []).filter(
      (p) => p.revision > expectedRevision,
    );
    throw createVersionConflictError({
      artifactId,
      expectedRevision,
      currentRevision,
      recentUserPatches: deltas,
    });
  }
}

async function resolveAndValidateTargetComposition(params: {
  artifactDir: string;
  motionMeta: StoredMotionVibitMeta;
  motionLocks: MotionLocks;
  requestedCompositionId?: string;
}): Promise<{ compositionId: string; compositionRelPath: string }> {
  const parsed = await parseMotionProjectOutline({
    artifactDir: params.artifactDir,
    motionMeta: params.motionMeta,
    motionLocks: params.motionLocks,
  });
  const targetId = params.requestedCompositionId || parsed.rootCompositionId;
  const targetComp =
    parsed.outline.find((c) => c.compositionId === targetId || c.filePath === targetId) ??
    parsed.outline[0];
  const compositionId = targetComp?.compositionId ?? 'root';
  const compositionRelPath = targetComp?.filePath ?? 'index.html';
  assertCompositionUnlocked(compositionId, compositionRelPath, params.motionLocks);
  return { compositionId, compositionRelPath };
}

async function loadAndAssertWritableMotionArtifact(params: {
  projectId: string;
  artifactId: string;
  artifactDir: string;
  expectedRevision?: number;
  isMcpRequest: boolean;
  initializeStarterIfMissing: boolean;
  homeDir?: string;
}): Promise<{
  manifest: ProjectManifest;
  meta: ArtifactMeta;
  motionMeta: StoredMotionVibitMeta | null;
  motionLocks: MotionLocks;
}> {
  const manifest = await readManifestOrThrow(params.projectId, params.homeDir);
  const metaIdx = manifest.artifacts.findIndex((a) => a.id === params.artifactId);
  if (metaIdx < 0) {
    throw new StoreError(
      404,
      `Artifact "${params.artifactId}" not found in project "${params.projectId}".`,
    );
  }
  const meta = manifest.artifacts[metaIdx]!;
  assertArtifactNotArchived(meta, 'upload media');
  if (meta.kind !== 'motion') {
    throw new StoreError(
      400,
      `Artifact "${params.artifactId}" has kind "${String(meta.kind)}" (expected "motion").`,
      'UNSUPPORTED_ARTIFACT_KIND',
    );
  }
  let motionMeta = await readMotionVibitMeta(params.artifactDir);
  if (
    params.initializeStarterIfMissing &&
    (!fsSync.existsSync(path.join(params.artifactDir, 'index.html')) || !motionMeta)
  ) {
    motionMeta = await ensureStarterInitializedUnderLock({
      projectId: params.projectId,
      artifactId: params.artifactId,
      manifest,
      metaIndex: metaIdx,
      artifactDir: params.artifactDir,
      homeDir: params.homeDir,
    });
  }
  const { motionLocks } = await readMotionLocksForArtifact(
    params.projectId,
    params.artifactId,
    manifest,
    meta,
    params.homeDir,
  );
  assertMotionArtifactUnlocked(manifest, meta, motionLocks);
  assertExpectedRevisionMatches({
    artifactId: params.artifactId,
    expectedRevision: params.expectedRevision,
    isMcpRequest: params.isMcpRequest,
    motionMeta,
  });
  return { manifest, meta, motionMeta, motionLocks };
}

/**
 * Streams a raw binary media upload (`POST .../video-motion/media/upload?...`) directly to a
 * staging temp file `<artifactDir>/assets/media/.upload-${uuid}.tmp` with constant ~64 KiB
 * memory while hashing SHA-256 on the fly, promoting atomically to `<slug>-<sha8>.<ext>` ONLY
 * after the HTTP request completes cleanly.
 */
export async function handleMotionMediaStreamUpload(
  params: HandleMotionMediaStreamUploadParams,
): Promise<HandleMotionMediaStreamUploadOutcome> {
  assertSafeIdOrThrow(params.projectId, 'projectId');
  assertSafeIdOrThrow(params.artifactId, 'artifactId');

  const maxUploadBytes = params.maxUploadBytes ?? MAX_MOTION_MEDIA_STREAM_UPLOAD_BYTES;
  const { safeFileName, ext, mediaKind } = validateMotionMediaUploadFileNameAndKind(
    params.url.searchParams.get('fileName') ?? '',
    params.url.searchParams.get('mediaKind'),
  );
  const insertTrack = parseBooleanSearchParam(
    params.url.searchParams.get('insertTrack'),
    'insertTrack',
  );
  const requestedCompositionId =
    params.url.searchParams.get('compositionId')?.trim() || undefined;

  const expectedRevisionRaw = params.url.searchParams.get('expectedRevision');
  let expectedRevision: number | undefined;
  if (expectedRevisionRaw !== null && expectedRevisionRaw.trim() !== '') {
    const parsedRev = Number(expectedRevisionRaw.trim());
    if (!Number.isInteger(parsedRev) || parsedRev < 1) {
      throw new StoreError(400, 'Query parameter "expectedRevision" must be a positive integer.');
    }
    expectedRevision = parsedRev;
  }
  const startSec = parseOptionalNonNegNumberParam(
    params.url.searchParams.get('startSec'),
    'startSec',
    false,
  );
  const trackIndex = parseOptionalNonNegNumberParam(
    params.url.searchParams.get('trackIndex'),
    'trackIndex',
    true,
  );

  const rawContentLength = params.req.headers['content-length'];
  let declaredContentLength: number | null = null;
  if (typeof rawContentLength === 'string' && rawContentLength.trim() !== '') {
    const parsedLen = Number(rawContentLength.trim());
    if (!Number.isInteger(parsedLen) || parsedLen < 0) {
      throw new StoreError(400, 'Invalid Content-Length header on streaming media upload.');
    }
    if (parsedLen === 0) {
      params.req.resume();
      throw new StoreError(
        400,
        'Uploaded media body cannot be empty (0 bytes).',
        'EMPTY_MEDIA_UPLOAD',
      );
    }
    if (parsedLen > maxUploadBytes) {
      params.req.resume();
      throw new MotionServiceError(
        413,
        `Media upload Content-Length (${parsedLen} bytes) exceeds maximum allowed size of ${maxUploadBytes} bytes.`,
        'MEDIA_UPLOAD_TOO_LARGE',
        { maxBytes: maxUploadBytes, contentLength: parsedLen },
      );
    }
    declaredContentLength = parsedLen;
  }

  const artifactDir = getArtifactDir(params.projectId, params.artifactId, params.homeDir);

  // Read-only preflight check before touching disk.
  await withProjectLock(params.projectId, params.homeDir, async () => {
    const { motionMeta, motionLocks } = await loadAndAssertWritableMotionArtifact({
      projectId: params.projectId,
      artifactId: params.artifactId,
      artifactDir,
      expectedRevision,
      isMcpRequest: params.isMcpRequest,
      initializeStarterIfMissing: false,
      homeDir: params.homeDir,
    });
    if (insertTrack && motionMeta && fsSync.existsSync(path.join(artifactDir, 'index.html'))) {
      await resolveAndValidateTargetComposition({
        artifactDir,
        motionMeta,
        motionLocks,
        requestedCompositionId,
      });
    }
  });

  const mediaDir = path.join(artifactDir, 'assets', 'media');
  await fs.mkdir(mediaDir, { recursive: true });
  const tmpAbsPath = path.join(mediaDir, `.upload-${crypto.randomUUID()}.tmp`);

  const outStream = fsSync.createWriteStream(tmpAbsPath, {
    flags: 'wx',
    highWaterMark: UPLOAD_WRITE_HIGH_WATER_MARK,
  });
  const sha256 = crypto.createHash('sha256');
  let bytesWritten = 0;
  let reqAborted = false;
  let streamClosedCleanly = false;
  let tmpNeedsCleanup = true;

  const onReqAborted = () => {
    reqAborted = true;
  };
  params.req.once('aborted', onReqAborted);

  try {
    for await (const chunk of params.req) {
      if (reqAborted || params.req.aborted) {
        throw new StoreError(400, 'Media upload stream was aborted.', 'UPLOAD_ABORTED');
      }
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytesWritten += buf.byteLength;
      if (bytesWritten > maxUploadBytes) {
        params.req.resume();
        throw new MotionServiceError(
          413,
          `Media upload exceeds maximum allowed size of ${maxUploadBytes} bytes.`,
          'MEDIA_UPLOAD_TOO_LARGE',
          { maxBytes: maxUploadBytes },
        );
      }
      sha256.update(buf);
      if (!outStream.write(buf)) {
        await waitForWriteDrainOrReqAbort(outStream, params.req, () => {
          reqAborted = true;
        });
      }
    }

    if (reqAborted || params.req.aborted || !params.req.complete) {
      throw new StoreError(
        400,
        'Media upload stream ended prematurely before HTTP request completed.',
        'UPLOAD_ABORTED',
      );
    }
    if (declaredContentLength !== null && bytesWritten !== declaredContentLength) {
      throw new StoreError(
        400,
        `Media upload truncated (expected ${declaredContentLength} bytes, received ${bytesWritten} bytes).`,
        'UPLOAD_INCOMPLETE',
      );
    }
    if (bytesWritten === 0) {
      throw new StoreError(
        400,
        'Uploaded media body cannot be empty (0 bytes).',
        'EMPTY_MEDIA_UPLOAD',
      );
    }

    await closeWriteStream(outStream);
    streamClosedCleanly = true;

    const sha256Short = sha256.digest('hex').slice(0, 8);
    const stem = slugifyFileStem(path.basename(safeFileName, ext));
    const immutableName = `${stem}-${sha256Short}${ext}`;
    const assetRelPath = `assets/media/${immutableName}`;
    const destAbs = path.join(mediaDir, immutableName);

    return await withProjectLock(params.projectId, params.homeDir, async () => {
      const loaded = await loadAndAssertWritableMotionArtifact({
        projectId: params.projectId,
        artifactId: params.artifactId,
        artifactDir,
        expectedRevision,
        isMcpRequest: params.isMcpRequest,
        initializeStarterIfMissing: true,
        homeDir: params.homeDir,
      });
      const { manifest, meta, motionLocks } = loaded;
      const motionMeta = loaded.motionMeta!;

      const targetComp = insertTrack
        ? await resolveAndValidateTargetComposition({
            artifactDir,
            motionMeta,
            motionLocks,
            requestedCompositionId,
          })
        : null;

      if (fsSync.existsSync(destAbs)) {
        await fs.rm(tmpAbsPath, { force: true });
        tmpNeedsCleanup = false;
      } else {
        try {
          await fs.rename(tmpAbsPath, destAbs);
          tmpNeedsCleanup = false;
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'EEXIST' || fsSync.existsSync(destAbs)) {
            await fs.rm(tmpAbsPath, { force: true });
            tmpNeedsCleanup = false;
          } else {
            throw err;
          }
        }
      }

      const probed = await probeMediaOnDiskOpportunistically({
        artifactDir,
        assetRelPath,
        destAbs,
        mediaKind,
        driver: params.driver,
      });

      let insertedHfIds: string[] = [];
      if (insertTrack && targetComp) {
        const inserted = await insertImportedMediaTracksIntoComposition({
          artifactDir,
          compositionRelPath: targetComp.compositionRelPath,
          compositionId: targetComp.compositionId,
          assetRelPath,
          mediaKind,
          startSec,
          durationSec: probed.durationSec,
          trackIndex,
          motionLocks,
        });
        insertedHfIds = inserted.insertedHfIds;
      }

      const now = new Date().toISOString();
      motionMeta.revision += 1;
      motionMeta.updatedAt = now;
      const parsedOutline = await parseMotionProjectOutline({
        artifactDir,
        motionMeta,
        motionLocks,
      });
      motionMeta.width = parsedOutline.width;
      motionMeta.height = parsedOutline.height;
      motionMeta.durationSec = parsedOutline.durationSec;
      await writeMotionVibitMeta(artifactDir, motionMeta);
      meta.updatedAt = now;
      meta.summary = buildMotionSummary({ motionMeta, parsedOutline });
      manifest.updatedAt = now;
      await writeManifest(manifest, params.homeDir);

      return {
        response: {
          ok: true,
          assetRelPath,
          mediaKind,
          sizeBytes: bytesWritten,
          sha256Short,
          insertedHfIds,
          ...(probed.durationSec !== undefined ? { durationSec: probed.durationSec } : {}),
          ...(probed.width !== undefined ? { width: probed.width } : {}),
          ...(probed.height !== undefined ? { height: probed.height } : {}),
          ...(probed.waveformRelPath ? { waveformRelPath: probed.waveformRelPath } : {}),
          ...(probed.peaks ? { peaks: probed.peaks } : {}),
          revision: motionMeta.revision,
        },
        mutatedProject: true,
        manifest,
        meta,
        revision: motionMeta.revision,
      };
    });
  } finally {
    params.req.off('aborted', onReqAborted);
    if (!streamClosedCleanly && !outStream.closed) {
      outStream.destroy();
      await once(outStream, 'close').catch(() => {});
    }
    if (tmpNeedsCleanup) {
      await fs.rm(tmpAbsPath, { force: true }).catch(() => {});
    }
  }
}
