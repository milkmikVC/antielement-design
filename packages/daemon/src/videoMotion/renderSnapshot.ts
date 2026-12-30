import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  getArtifactDir,
  type MotionArtifactSummary,
  type MotionReleaseSnapshot,
  type MotionRenderFormat,
  type MotionRenderJob,
} from '@antielement/shared';
import {
  readManifestOrThrow,
  withProjectLock,
  writeManifest,
} from '../store/shared.js';
import {
  copyFileIsolatedCow,
  createDefaultMotionVibitMeta,
  MOTION_RENDER_SNAPSHOTS_DIRNAME,
  MOTION_VIBIT_META_FILENAME,
  readMotionVibitMeta,
  writeMotionVibitMeta,
} from './storageAndLocks.js';

const SNAPSHOT_EXCLUDED_TOP_LEVEL = new Set([
  'renders',
  'releases',
  MOTION_RENDER_SNAPSHOTS_DIRNAME,
  'comments.json',
  'locks.json',
  MOTION_VIBIT_META_FILENAME,
  '.DS_Store',
]);

/**
 * Freezes the working HyperFrames directory into `<artifactDir>/.render-snapshots/<jobId>/`:
 * - 100% independent physical byte copies of HTML/CSS/JS/JSON/MD;
 * - `COPYFILE_FICLONE` CoW fallback copies for binary media/fonts (NEVER hardlinks, so
 *   even in-place tampering on the live directory cannot mutate the frozen render snapshot!).
 */
export async function freezeMotionRenderSnapshot(
  artifactDir: string,
  snapshotDir: string,
): Promise<void> {
  async function walk(curSrc: string, curDst: string, isRoot: boolean): Promise<void> {
    await fs.mkdir(curDst, { recursive: true });
    const entries = await fs.readdir(curSrc, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === '.DS_Store' || entry.name.endsWith('.tmp')) {
        continue;
      }
      if (isRoot && SNAPSHOT_EXCLUDED_TOP_LEVEL.has(entry.name)) {
        continue;
      }
      const srcPath = path.join(curSrc, entry.name);
      const dstPath = path.join(curDst, entry.name);
      if (entry.isDirectory()) {
        await walk(srcPath, dstPath, false);
      } else if (entry.isFile()) {
        await copyFileIsolatedCow(srcPath, dstPath);
      }
    }
  }
  await walk(artifactDir, snapshotDir, true);
}

export function outputExtensionForFormat(format: MotionRenderFormat): string {
  switch (format) {
    case 'mp4':
      return '.mp4';
    case 'webm-alpha':
      return '.webm';
    case 'mov-prores4444':
      return '.mov';
    case 'gif':
      return '.gif';
    case 'png-sequence':
      return '.zip';
  }
}

export async function persistRenderJobState(params: {
  projectId: string;
  artifactId: string;
  homeDir?: string;
  job: MotionRenderJob;
  pinnedRelease?: MotionReleaseSnapshot;
}): Promise<void> {
  await withProjectLock(params.projectId, params.homeDir, async () => {
    const manifest = await readManifestOrThrow(params.projectId, params.homeDir).catch(() => null);
    if (!manifest) return;
    const artIdx = manifest.artifacts.findIndex((a) => a.id === params.artifactId);
    if (artIdx < 0) return;

    const artifactDir = getArtifactDir(params.projectId, params.artifactId, params.homeDir);
    if (!fsSync.existsSync(artifactDir)) return;

    const motionMeta =
      (await readMotionVibitMeta(artifactDir)) ?? createDefaultMotionVibitMeta();
    const existingIdx = motionMeta.renders.findIndex((r) => r.jobId === params.job.jobId);
    if (existingIdx >= 0) {
      motionMeta.renders[existingIdx] = { ...params.job };
    } else {
      motionMeta.renders.unshift({ ...params.job });
    }
    if (params.pinnedRelease) {
      const relIdx = motionMeta.releases.findIndex(
        (r) => r.releaseId === params.pinnedRelease!.releaseId,
      );
      if (relIdx < 0) {
        motionMeta.releases.unshift(params.pinnedRelease);
      }
    }
    motionMeta.updatedAt = params.job.updatedAt;
    await writeMotionVibitMeta(artifactDir, motionMeta);

    const artMeta = manifest.artifacts[artIdx]!;
    if (
      artMeta.summary &&
      artMeta.summary.kind === 'motion' &&
      (params.job.status === 'completed' || params.pinnedRelease)
    ) {
      const prevSummary = artMeta.summary as MotionArtifactSummary;
      artMeta.summary = {
        ...prevSummary,
        ...(params.job.outputRelPath ? { latestRenderPath: params.job.outputRelPath } : {}),
        releaseCount: motionMeta.releases.length,
      };
      artMeta.updatedAt = params.job.updatedAt;
      manifest.updatedAt = params.job.updatedAt;
      await writeManifest(manifest, params.homeDir);
    }
  });
}
