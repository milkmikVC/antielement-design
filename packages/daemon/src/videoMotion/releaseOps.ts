import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  assertSafeIdOrThrow,
  StoreError,
  writeFileAtomic,
} from '../store/shared.js';
import type {
  MotionReleaseSnapshot,
  MotionRenderJob,
} from '@antielement/shared';
import {
  copyFileIsolatedCow,
  MOTION_RENDER_SNAPSHOTS_DIRNAME,
  MOTION_VIBIT_META_FILENAME,
  type StoredMotionVibitMeta,
} from './storageAndLocks.js';

function slugifyReleaseStem(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'release';
}

const RELEASE_EXCLUDED_ROOT_ENTRIES = new Set([
  'renders',
  'releases',
  MOTION_RENDER_SNAPSHOTS_DIRNAME,
  'comments.json',
  'locks.json',
  MOTION_VIBIT_META_FILENAME,
  '.DS_Store',
]);

/**
 * Seals a formal delivery release into `releases/<releaseId>/` using `COPYFILE_FICLONE`
 * CoW fallback copy (Plan Section 3.2.2), capturing frozen source HTML/CSS/JS, all
 * `assets/` files, and the rendered output file so historical deliveries remain 100%
 * reproducible even if the live project later changes brand colors or media.
 */
export async function sealMotionDeliveryRelease(params: {
  artifactDir: string;
  sourceTreeDir?: string;
  motionMeta: StoredMotionVibitMeta;
  label: string;
  note?: string;
  job?: MotionRenderJob | null;
  requestedReleaseId?: string;
}): Promise<MotionReleaseSnapshot> {
  const cleanLabel = params.label.trim() || `Release rev ${params.motionMeta.revision}`;
  const slug = slugifyReleaseStem(cleanLabel).slice(0, 32);
  const baseId =
    params.requestedReleaseId?.trim() ||
    `${slug}-r${params.job?.revision ?? params.motionMeta.revision}-${crypto.randomUUID().slice(0, 6)}`;
  assertSafeIdOrThrow(baseId, 'releaseId');

  const releaseDir = path.join(params.artifactDir, 'releases', baseId);
  if (fsSync.existsSync(releaseDir)) {
    throw new StoreError(409, `Release "${baseId}" already exists.`);
  }

  const srcRoot = params.sourceTreeDir ?? params.artifactDir;
  let totalBytes = 0;

  async function cloneTree(curSrc: string, curDst: string, isRoot: boolean): Promise<void> {
    await fs.mkdir(curDst, { recursive: true });
    const entries = await fs.readdir(curSrc, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.name === '.DS_Store' || entry.name.endsWith('.tmp')) {
        continue;
      }
      if (isRoot && RELEASE_EXCLUDED_ROOT_ENTRIES.has(entry.name)) {
        continue;
      }
      const srcPath = path.join(curSrc, entry.name);
      const dstPath = path.join(curDst, entry.name);
      if (entry.isDirectory()) {
        await cloneTree(srcPath, dstPath, false);
      } else if (entry.isFile()) {
        await copyFileIsolatedCow(srcPath, dstPath);
        const st = await fs.stat(dstPath);
        totalBytes += st.size;
      }
    }
  }

  await cloneTree(srcRoot, releaseDir, true);

  let sealedRenderRelPath: string | undefined;
  if (params.job?.outputRelPath) {
    const renderSrc = path.join(params.artifactDir, ...params.job.outputRelPath.split('/'));
    if (fsSync.existsSync(renderSrc)) {
      const renderFileName = path.posix.basename(params.job.outputRelPath);
      const renderDst = path.join(releaseDir, 'renders', renderFileName);
      await copyFileIsolatedCow(renderSrc, renderDst);
      const st = await fs.stat(renderDst);
      totalBytes += st.size;
      sealedRenderRelPath = `releases/${baseId}/renders/${renderFileName}`;
    }
  }

  const snapshot: MotionReleaseSnapshot = {
    releaseId: baseId,
    label: cleanLabel,
    ...(params.note?.trim() ? { note: params.note.trim() } : {}),
    revision: params.job?.revision ?? params.motionMeta.revision,
    ...(params.job?.jobId ? { sourceRenderJobId: params.job.jobId } : {}),
    ...(sealedRenderRelPath ? { renderFilePath: sealedRenderRelPath } : {}),
    ...(params.job?.format ? { format: params.job.format } : {}),
    ...(params.motionMeta.brandSnapshot?.digest
      ? { brandSnapshotDigest: params.motionMeta.brandSnapshot.digest }
      : {}),
    createdAt: new Date().toISOString(),
    sizeBytes: totalBytes,
  };

  await writeFileAtomic(
    path.join(releaseDir, 'release-manifest.json'),
    JSON.stringify(snapshot, null, 2) + '\n',
  );
  return snapshot;
}

export async function restoreMotionDeliveryRelease(params: {
  artifactDir: string;
  releaseId: string;
}): Promise<{ restoredFiles: string[] }> {
  assertSafeIdOrThrow(params.releaseId, 'releaseId');
  const releaseDir = path.join(params.artifactDir, 'releases', params.releaseId);
  const stat = await fs.stat(releaseDir).catch(() => null);
  if (!stat || !stat.isDirectory()) {
    throw new StoreError(404, `Release "${params.releaseId}" was not found.`);
  }

  await fs.rm(path.join(params.artifactDir, 'compositions'), {
    recursive: true,
    force: true,
  });

  const restoredFiles: string[] = [];
  async function restoreWalk(curSrc: string, relPrefix: string): Promise<void> {
    const entries = await fs.readdir(curSrc, { withFileTypes: true });
    for (const entry of entries) {
      if (
        entry.name === '.DS_Store' ||
        entry.name === 'release-manifest.json' ||
        (relPrefix === '' && entry.name === 'renders')
      ) {
        continue;
      }
      const nextSrc = path.join(curSrc, entry.name);
      const nextRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await restoreWalk(nextSrc, nextRel);
      } else if (entry.isFile()) {
        const destAbs = path.join(params.artifactDir, ...nextRel.split('/'));
        if (nextRel.startsWith('assets/media/') && fsSync.existsSync(destAbs)) {
          restoredFiles.push(nextRel);
          continue;
        }
        if (
          nextRel.endsWith('.html') ||
          nextRel.endsWith('.css') ||
          nextRel.endsWith('.js') ||
          nextRel.endsWith('.json') ||
          nextRel.endsWith('.md')
        ) {
          const content = await fs.readFile(nextSrc);
          await writeFileAtomic(destAbs, content);
        } else {
          await copyFileIsolatedCow(nextSrc, destAbs);
        }
        restoredFiles.push(nextRel);
      }
    }
  }

  await restoreWalk(releaseDir, '');
  restoredFiles.sort();
  return { restoredFiles };
}
