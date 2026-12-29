import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  createRenderInProgressError,
  createRuntimeNotInstalledError,
  MotionServiceError,
} from './errors.js';
import { parseMotionProjectOutline } from './outlineParser.js';
import {
  getArtifactDir,
  getGlobalHomeDir,
  type DaemonWsEvent,
  type MotionRenderFormat,
  type MotionRenderJob,
  type MotionRenderJobStatus,
  type MotionRenderQuality,
  type MotionVibitMeta,
} from '@antielement/shared';
import {
  assertArtifactNotArchived,
  assertSafeIdOrThrow,
  readManifestOrThrow,
  StoreError,
  withProjectLock,
} from '../store/shared.js';
import type { MotionEngineDriver } from './engineDriver.js';
import { sealMotionDeliveryRelease } from './releaseOps.js';
import {
  freezeMotionRenderSnapshot,
  outputExtensionForFormat,
  persistRenderJobState,
} from './renderSnapshot.js';
import {
  copyFileIsolatedCow,
  createDefaultMotionVibitMeta,
  MOTION_RENDER_SNAPSHOTS_DIRNAME,
  readMotionVibitMeta,
  writeMotionVibitMeta,
} from './storageAndLocks.js';

export { freezeMotionRenderSnapshot };

interface ActiveRenderTaskRecord {
  key: string;
  homeKey: string;
  projectId: string;
  artifactId: string;
  job: MotionRenderJob;
  abortController: AbortController;
  skipPersistOnCancel: boolean;
  settledPromise: Promise<void>;
}

const ACTIVE_STATUSES = new Set<MotionRenderJobStatus>(['queued', 'preparing-snapshot', 'rendering', 'muxing']);
const activeRendersByJobId = new Map<string, ActiveRenderTaskRecord>();

const buildHomeKey = (homeDir?: string): string => getGlobalHomeDir(homeDir);
const buildArtifactRenderKey = (pid: string, aid: string, homeDir?: string): string =>
  `${buildHomeKey(homeDir)}::${pid}::${aid}`;

export const isActiveMotionRenderStatus = (status: MotionRenderJobStatus): boolean =>
  ACTIVE_STATUSES.has(status);

export function getActiveMotionRenderJob(projectId: string, artifactId: string, homeDir?: string): MotionRenderJob | null {
  const targetKey = buildArtifactRenderKey(projectId, artifactId, homeDir);
  for (const record of activeRendersByJobId.values()) {
    if (record.key === targetKey && isActiveMotionRenderStatus(record.job.status)) {
      return { ...record.job };
    }
  }
  return null;
}

export function hasActiveMotionRender(projectId: string, artifactId: string, homeDir?: string): boolean {
  return getActiveMotionRenderJob(projectId, artifactId, homeDir) !== null;
}

export function assertNoActiveMotionRender(
  projectId: string,
  artifactId: string,
  action: 'archive' | 'move',
  homeDir?: string,
): void {
  if (hasActiveMotionRender(projectId, artifactId, homeDir)) {
    throw createRenderInProgressError(artifactId, action);
  }
}

export async function cancelAndAwaitMotionRenderCleanup(
  projectId: string,
  artifactId: string,
  homeDir?: string,
): Promise<number> {
  const targetKey = buildArtifactRenderKey(projectId, artifactId, homeDir);
  const matching = Array.from(activeRendersByJobId.values()).filter((r) => r.key === targetKey);
  for (const rec of matching) {
    rec.skipPersistOnCancel = true;
    rec.abortController.abort(new Error('Motion artifact deleted'));
  }
  await Promise.allSettled(matching.map((rec) => rec.settledPromise));
  return matching.length;
}

export async function cancelAllMotionRendersForHome(homeDir?: string): Promise<void> {
  const homeKey = buildHomeKey(homeDir);
  const matching = Array.from(activeRendersByJobId.values()).filter((r) => r.homeKey === homeKey);
  for (const rec of matching) {
    rec.skipPersistOnCancel = true;
    rec.abortController.abort(new Error('Daemon shutting down'));
  }
  await Promise.allSettled(matching.map((rec) => rec.settledPromise));
}

export interface StartMotionRenderRequest {
  projectId: string;
  artifactId: string;
  homeDir?: string;
  driver: MotionEngineDriver;
  broadcast: (event: DaemonWsEvent) => void;
  compositionId?: string;
  format?: MotionRenderFormat;
  quality?: MotionRenderQuality;
  fps?: number;
  width?: number;
  height?: number;
  audioCodec?: 'aac' | 'pcm_s24le' | 'none';
  pinReleaseOnComplete?: boolean;
  releaseLabel?: string;
  onSnapshotFrozen?: (snapshotDir: string) => Promise<void> | void;
}

const VALID_FORMATS = new Set<MotionRenderFormat>(['mp4', 'webm-alpha', 'mov-prores4444', 'gif', 'png-sequence']);
const VALID_QUALITIES = new Set<MotionRenderQuality>(['draft', 'standard', 'high']);
const MIN_RENDER_DIM = 64;
const MAX_RENDER_DIM = 7680;
const MAX_ASPECT_REL_DIFF = 0.02;

async function resolveTargetCompositionSize(
  artifactDir: string,
  compositionId: string | undefined,
  motionMeta: Pick<MotionVibitMeta, 'width' | 'height' | 'fps' | 'durationSec'>,
): Promise<{ authoredWidth: number; authoredHeight: number }> {
  const parsed = await parseMotionProjectOutline({
    artifactDir,
    motionMeta,
    motionLocks: { compositions: [], elements: [], tracks: [] },
  });
  const targetId = compositionId?.trim();
  const comp = targetId
    ? parsed.outline.find(
        (c) =>
          c.compositionId === targetId ||
          c.filePath === targetId ||
          path.posix.basename(c.filePath, '.html') === targetId,
      )
    : (parsed.outline.find((c) => c.isRoot) ?? parsed.outline[0]);
  return {
    authoredWidth: comp?.width ?? parsed.width ?? (motionMeta.width || 1920),
    authoredHeight: comp?.height ?? parsed.height ?? (motionMeta.height || 1080),
  };
}

function assertValidRenderDimensions(params: {
  width: number;
  height: number;
  format: MotionRenderFormat;
  authoredWidth: number;
  authoredHeight: number;
}): void {
  const { width, height, format, authoredWidth, authoredHeight } = params;
  const inBounds =
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    width >= MIN_RENDER_DIM &&
    width <= MAX_RENDER_DIM &&
    height >= MIN_RENDER_DIM &&
    height <= MAX_RENDER_DIM;
  if (!inBounds) {
    throw new MotionServiceError(
      400,
      `Invalid render dimensions ${String(width)}×${String(height)}: width and height must be finite integers within [${MIN_RENDER_DIM}, ${MAX_RENDER_DIM}].`,
      'INVALID_RENDER_DIMENSIONS',
      { width, height, format },
    );
  }
  if ((format === 'mp4' || format === 'webm-alpha') && (width % 2 !== 0 || height % 2 !== 0)) {
    throw new MotionServiceError(
      400,
      `Invalid render dimensions ${width}×${height} for format "${format}": H.264 (yuv420p) and VP9+Alpha (yuva420p) 4:2:0 encoding require even width and height.`,
      'INVALID_RENDER_DIMENSIONS',
      { width, height, format },
    );
  }
  if (authoredWidth > 0 && authoredHeight > 0) {
    const authoredAspect = authoredWidth / authoredHeight;
    if (Math.abs(width / height - authoredAspect) / authoredAspect > MAX_ASPECT_REL_DIFF) {
      throw new MotionServiceError(
        400,
        `Output aspect ratio (${width}×${height}) does not match authored composition dimensions (${authoredWidth}×${authoredHeight}). Update the composition layout dimensions first or request an output size matching the ${authoredWidth}×${authoredHeight} aspect ratio.`,
        'RENDER_ASPECT_RATIO_MISMATCH',
        { width, height, authoredWidth, authoredHeight },
      );
    }
  }
}

export async function startMotionRenderJob(
  req: StartMotionRenderRequest,
): Promise<MotionRenderJob> {
  assertSafeIdOrThrow(req.projectId, 'projectId');
  assertSafeIdOrThrow(req.artifactId, 'artifactId');

  const toolchainStatus = await req.driver.toolchain.getStatus();
  if (!toolchainStatus.tierBReady) {
    throw createRuntimeNotInstalledError(toolchainStatus);
  }

  const format: MotionRenderFormat = req.format ?? 'mp4';
  if (!VALID_FORMATS.has(format)) {
    throw new StoreError(400, `Unsupported Motion render format "${String(format)}".`);
  }
  const quality: MotionRenderQuality = req.quality ?? 'standard';
  if (!VALID_QUALITIES.has(quality)) {
    throw new StoreError(400, `Unsupported Motion render quality "${String(quality)}".`);
  }

  const jobId = `rnd_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
  const artifactDir = getArtifactDir(req.projectId, req.artifactId, req.homeDir);
  const snapshotDir = path.join(artifactDir, MOTION_RENDER_SNAPSHOTS_DIRNAME, jobId);

  const job = await withProjectLock(req.projectId, req.homeDir, async () => {
    const manifest = await readManifestOrThrow(req.projectId, req.homeDir);
    const meta = manifest.artifacts.find((a) => a.id === req.artifactId);
    if (!meta) {
      throw new StoreError(
        404,
        `Artifact "${req.artifactId}" not found in project "${req.projectId}".`,
      );
    }
    assertArtifactNotArchived(meta, 'render');
    if (meta.kind !== 'motion') {
      throw new StoreError(
        400,
        `Artifact "${req.artifactId}" has kind "${String(meta.kind)}" (expected "motion").`,
        'UNSUPPORTED_ARTIFACT_KIND',
      );
    }
    if (!fsSync.existsSync(path.join(artifactDir, 'index.html'))) {
      throw new StoreError(400, `Motion artifact "${req.artifactId}" has no index.html to render.`);
    }

    const motionMeta =
      (await readMotionVibitMeta(artifactDir)) ?? createDefaultMotionVibitMeta();
    const { authoredWidth, authoredHeight } = await resolveTargetCompositionSize(
      artifactDir,
      req.compositionId,
      motionMeta,
    );
    const now = new Date().toISOString();
    const fps = req.fps ?? motionMeta.fps ?? 30;
    const width = req.width ?? authoredWidth;
    const height = req.height ?? authoredHeight;
    assertValidRenderDimensions({ width, height, format, authoredWidth, authoredHeight });
    const totalFrames = Math.max(1, Math.round((motionMeta.durationSec || 1) * fps));

    const initialJob: MotionRenderJob = {
      jobId,
      projectId: req.projectId,
      artifactId: req.artifactId,
      revision: motionMeta.revision,
      ...(req.compositionId?.trim() ? { compositionId: req.compositionId.trim() } : {}),
      format,
      quality,
      fps,
      width,
      height,
      ...(req.audioCodec ? { audioCodec: req.audioCodec } : {}),
      ...(req.pinReleaseOnComplete ? { pinReleaseOnComplete: true } : {}),
      ...(req.releaseLabel?.trim() ? { releaseLabel: req.releaseLabel.trim() } : {}),
      status: 'preparing-snapshot',
      progressRatio: 0,
      renderedFrames: 0,
      totalFrames,
      createdAt: now,
      startedAt: now,
      updatedAt: now,
    };

    await freezeMotionRenderSnapshot(artifactDir, snapshotDir);
    motionMeta.renders.unshift({ ...initialJob });
    motionMeta.updatedAt = now;
    await writeMotionVibitMeta(artifactDir, motionMeta);
    return initialJob;
  });

  if (req.onSnapshotFrozen) {
    await req.onSnapshotFrozen(snapshotDir);
  }

  const abortController = new AbortController();
  const key = buildArtifactRenderKey(req.projectId, req.artifactId, req.homeDir);
  const homeKey = buildHomeKey(req.homeDir);

  const emitUpdate = (patch: Partial<MotionRenderJob>): MotionRenderJob => {
    Object.assign(job, patch, { updatedAt: new Date().toISOString() });
    req.broadcast({
      type: 'motion.render.updated',
      projectId: req.projectId,
      artifactId: req.artifactId,
      job: { ...job },
    });
    return { ...job };
  };

  emitUpdate({ status: 'queued' });

  const settledPromise = (async () => {
    const ext = outputExtensionForFormat(job.format);
    const outFileName = `${req.artifactId}_rev${job.revision}_${job.quality}_${job.jobId.slice(-6)}${ext}`;
    const outputRelPath = `renders/${outFileName}`;
    const stagedOutPath = path.join(snapshotDir, '__output' + ext);

    try {
      if (abortController.signal.aborted) {
        throw new Error('Render cancelled');
      }
      emitUpdate({ status: 'rendering', progressRatio: 0.01 });

      const result = await req.driver.renderProject({
        projectDir: snapshotDir,
        outputFilePath: stagedOutPath,
        compositionId: job.compositionId,
        format: job.format,
        quality: job.quality,
        fps: job.fps,
        width: job.width,
        height: job.height,
        audioCodec: job.audioCodec,
        signal: abortController.signal,
        onProgress: (ev) => {
          if (abortController.signal.aborted) return;
          emitUpdate({
            status: ev.progressRatio >= 0.98 ? 'muxing' : 'rendering',
            progressRatio: Math.max(0, Math.min(0.99, ev.progressRatio)),
            ...(ev.renderedFrames !== undefined ? { renderedFrames: ev.renderedFrames } : {}),
            ...(ev.totalFrames !== undefined ? { totalFrames: ev.totalFrames } : {}),
          });
        },
      });

      if (abortController.signal.aborted) {
        throw new Error('Render cancelled');
      }

      const richResult = result as typeof result & {
        width?: number;
        height?: number;
        fps?: number;
        durationSec?: number;
      };
      if (
        (typeof richResult.width === 'number' && richResult.width !== job.width) ||
        (typeof richResult.height === 'number' && richResult.height !== job.height)
      ) {
        throw new Error(
          `RENDER_DIMENSION_MISMATCH: Worker reported ${String(richResult.width)}×${String(richResult.height)}, expected ${job.width}×${job.height}.`,
        );
      }

      const finalOutAbs = path.join(artifactDir, 'renders', outFileName);
      if (fsSync.existsSync(artifactDir)) {
        await fs.mkdir(path.dirname(finalOutAbs), { recursive: true });
        if (fsSync.existsSync(result.outputFilePath)) {
          await copyFileIsolatedCow(result.outputFilePath, finalOutAbs);
        } else {
          await fs.writeFile(finalOutAbs, Buffer.alloc(0));
        }
      }

      if (
        job.format !== 'png-sequence' &&
        typeof req.driver.probeMediaWithFfprobe === 'function' &&
        fsSync.existsSync(finalOutAbs)
      ) {
        const finalProbe = await req.driver.probeMediaWithFfprobe(finalOutAbs);
        if (finalProbe.width !== job.width || finalProbe.height !== job.height) {
          await fs.rm(finalOutAbs, { force: true }).catch(() => {});
          throw new Error(
            `RENDER_DIMENSION_MISMATCH: Final output ffprobe dimensions (${String(finalProbe.width)}×${String(finalProbe.height)}) do not match requested job dimensions (${job.width}×${job.height}).`,
          );
        }
        job.width = finalProbe.width;
        job.height = finalProbe.height;
      } else if (typeof richResult.width === 'number' && typeof richResult.height === 'number') {
        job.width = richResult.width;
        job.height = richResult.height;
      }

      const stat = await fs.stat(finalOutAbs).catch(() => null);
      const completedAt = new Date().toISOString();
      job.status = 'completed';
      job.progressRatio = 1;
      job.renderedFrames = result.renderedFrames || job.totalFrames;
      job.outputRelPath = outputRelPath;
      job.outputBytes = stat?.size ?? result.outputBytes;
      job.completedAt = completedAt;
      job.updatedAt = completedAt;

      let pinnedRelease: Awaited<ReturnType<typeof sealMotionDeliveryRelease>> | undefined;
      if (job.pinReleaseOnComplete && fsSync.existsSync(artifactDir)) {
        const currentMeta =
          (await readMotionVibitMeta(artifactDir)) ?? createDefaultMotionVibitMeta();
        pinnedRelease = await sealMotionDeliveryRelease({
          artifactDir,
          sourceTreeDir: snapshotDir,
          motionMeta: currentMeta,
          label: job.releaseLabel || `Delivery rev ${job.revision}`,
          job,
        });
        job.releaseId = pinnedRelease.releaseId;
      }

      await persistRenderJobState({
        projectId: req.projectId,
        artifactId: req.artifactId,
        homeDir: req.homeDir,
        job,
        pinnedRelease,
      });
      req.broadcast({
        type: 'motion.render.updated',
        projectId: req.projectId,
        artifactId: req.artifactId,
        job: { ...job },
      });
    } catch (err) {
      const wasCancelled = abortController.signal.aborted;
      const completedAt = new Date().toISOString();
      job.status = wasCancelled ? 'cancelled' : 'failed';
      job.error = wasCancelled
        ? 'Render cancelled'
        : err instanceof Error
          ? err.message
          : String(err);
      job.completedAt = completedAt;
      job.updatedAt = completedAt;

      const rec = activeRendersByJobId.get(jobId);
      if (!rec?.skipPersistOnCancel) {
        await persistRenderJobState({
          projectId: req.projectId,
          artifactId: req.artifactId,
          homeDir: req.homeDir,
          job,
        }).catch(() => {});
      }
      req.broadcast({
        type: 'motion.render.updated',
        projectId: req.projectId,
        artifactId: req.artifactId,
        job: { ...job },
      });
    } finally {
      activeRendersByJobId.delete(jobId);
      await fs.rm(snapshotDir, { recursive: true, force: true }).catch(() => {});
    }
  })();

  activeRendersByJobId.set(jobId, {
    key,
    homeKey,
    projectId: req.projectId,
    artifactId: req.artifactId,
    job,
    abortController,
    skipPersistOnCancel: false,
    settledPromise,
  });

  return { ...job };
}

export async function handleMotionRenderAction(params: {
  projectId: string;
  artifactId: string;
  homeDir?: string;
  driver: MotionEngineDriver;
  broadcast: (event: DaemonWsEvent) => void;
  body: Record<string, unknown>;
}): Promise<Record<string, unknown>> {
  const action =
    typeof params.body.action === 'string' ? params.body.action.trim() : 'list';
  const artifactDir = getArtifactDir(params.projectId, params.artifactId, params.homeDir);

  if (action === 'start') {
    for (const dimKey of ['width', 'height'] as const) {
      if (params.body[dimKey] !== undefined && typeof params.body[dimKey] !== 'number') {
        throw new MotionServiceError(
          400,
          `Invalid render ${dimKey} "${String(params.body[dimKey])}": width and height must be finite integers within [${MIN_RENDER_DIM}, ${MAX_RENDER_DIM}].`,
          'INVALID_RENDER_DIMENSIONS',
        );
      }
    }
    const job = await startMotionRenderJob({
      projectId: params.projectId,
      artifactId: params.artifactId,
      homeDir: params.homeDir,
      driver: params.driver,
      broadcast: params.broadcast,
      compositionId:
        typeof params.body.compositionId === 'string' ? params.body.compositionId : undefined,
      format: params.body.format as MotionRenderFormat | undefined,
      quality: params.body.quality as MotionRenderQuality | undefined,
      fps: typeof params.body.fps === 'number' ? params.body.fps : undefined,
      width: typeof params.body.width === 'number' ? params.body.width : undefined,
      height: typeof params.body.height === 'number' ? params.body.height : undefined,
      audioCodec: params.body.audioCodec as 'aac' | 'pcm_s24le' | 'none' | undefined,
      pinReleaseOnComplete: params.body.pinReleaseOnComplete === true,
      releaseLabel:
        typeof params.body.releaseLabel === 'string' ? params.body.releaseLabel : undefined,
    });
    return { job, activeRenderJob: job };
  }

  if (action === 'cancel') {
    const jobId = typeof params.body.jobId === 'string' ? params.body.jobId.trim() : '';
    const active = jobId
      ? activeRendersByJobId.get(jobId)
      : Array.from(activeRendersByJobId.values()).find(
          (r) =>
            r.key ===
            buildArtifactRenderKey(params.projectId, params.artifactId, params.homeDir),
        );
    if (!active) {
      return { cancelled: false, activeRenderJob: null };
    }
    active.abortController.abort(new Error('Cancelled by user'));
    await active.settledPromise;
    return { cancelled: true, job: { ...active.job }, activeRenderJob: null };
  }

  const motionMeta =
    (await readMotionVibitMeta(artifactDir)) ?? createDefaultMotionVibitMeta();
  const liveActive = getActiveMotionRenderJob(
    params.projectId,
    params.artifactId,
    params.homeDir,
  );
  const renders = motionMeta.renders.map((r) =>
    liveActive && r.jobId === liveActive.jobId ? liveActive : r,
  );
  if (liveActive && !renders.some((r) => r.jobId === liveActive.jobId)) {
    renders.unshift(liveActive);
  }
  const lastSucceededRender = renders.find((r) => r.status === 'completed') ?? null;

  if (action === 'status') {
    const jobId = typeof params.body.jobId === 'string' ? params.body.jobId.trim() : '';
    const targetJob = jobId
      ? (liveActive?.jobId === jobId ? liveActive : renders.find((r) => r.jobId === jobId)) ??
        null
      : liveActive ?? renders[0] ?? null;
    if (jobId && !targetJob) {
      throw new StoreError(404, `Render job "${jobId}" not found.`);
    }
    return {
      job: targetJob,
      jobs: renders,
      renders,
      activeRenderJob: liveActive,
      lastSucceededRender,
      releases: motionMeta.releases,
    };
  }

  if (action === 'list') {
    return {
      jobs: renders,
      renders,
      activeRenderJob: liveActive,
      lastSucceededRender,
      releases: motionMeta.releases,
    };
  }

  throw new StoreError(400, `Unsupported renders action "${action}".`);
}
