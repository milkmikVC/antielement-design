import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { openComposition } from '@hyperframes/sdk';
import {
  getArtifactDir,
  getArtifactLocksPath,
  isDesignSystemArtifactLocked,
  type ArtifactLocks,
  type ArtifactMeta,
  type MotionLocks,
  type MotionVibitMeta,
  type ProjectManifest,
} from '@antielement/shared';
import {
  normalizeArtifactLocks,
  writeFileAtomic,
} from '../store/shared.js';
import {
  createMotionLockedError,
  type MotionUserPatchSummary,
} from './errors.js';
import { inferAspectPreset } from './starterTemplate.js';

export const MOTION_VIBIT_META_FILENAME = 'motion.vibit.json' as const;
export const MOTION_RENDER_SNAPSHOTS_DIRNAME = '.render-snapshots' as const;
const MAX_STORED_USER_PATCHES = 30;

export interface StoredMotionVibitMeta extends MotionVibitMeta {
  recentUserPatches?: MotionUserPatchSummary[];
}

const INTERNAL_SIDECAR_FILES = new Set([
  MOTION_VIBIT_META_FILENAME,
  'comments.json',
  'locks.json',
  '.DS_Store',
]);

const TEXT_SOURCE_EXTENSIONS = new Set([
  '.html',
  '.htm',
  '.css',
  '.js',
  '.mjs',
  '.cjs',
  '.json',
  '.md',
  '.txt',
  '.svg',
  '.srt',
  '.vtt',
]);

export function isTextSourceExtension(filePath: string): boolean {
  return TEXT_SOURCE_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

export function isReservedMotionSidecarPath(relPath: string): boolean {
  const clean = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (INTERNAL_SIDECAR_FILES.has(clean)) {
    return true;
  }
  return (
    clean === MOTION_RENDER_SNAPSHOTS_DIRNAME ||
    clean.startsWith(`${MOTION_RENDER_SNAPSHOTS_DIRNAME}/`) ||
    clean === 'releases' ||
    clean.startsWith('releases/')
  );
}

export function createDefaultMotionVibitMeta(params?: {
  width?: number;
  height?: number;
  fps?: number;
  durationSec?: number;
  aspectPreset?: string;
}): StoredMotionVibitMeta {
  const now = new Date().toISOString();
  const width = params?.width ?? 1920;
  const height = params?.height ?? 1080;
  const fps = params?.fps ?? 30;
  const durationSec = params?.durationSec ?? 6;
  return {
    schemaVersion: 1,
    revision: 1,
    rootCompositionId: 'root',
    width,
    height,
    fps,
    durationSec,
    aspectPreset: params?.aspectPreset ?? inferAspectPreset(width, height),
    renders: [],
    releases: [],
    recentUserPatches: [],
    createdAt: now,
    updatedAt: now,
  };
}

export async function readMotionVibitMeta(
  artifactDir: string,
): Promise<StoredMotionVibitMeta | null> {
  const metaPath = path.join(artifactDir, MOTION_VIBIT_META_FILENAME);
  try {
    const raw = await fs.readFile(metaPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<StoredMotionVibitMeta>;
    if (!parsed || typeof parsed !== 'object') {
      return null;
    }
    const defaults = createDefaultMotionVibitMeta();
    return {
      schemaVersion: 1,
      revision:
        typeof parsed.revision === 'number' && Number.isInteger(parsed.revision) && parsed.revision >= 1
          ? parsed.revision
          : 1,
      rootCompositionId:
        typeof parsed.rootCompositionId === 'string' && parsed.rootCompositionId.trim()
          ? parsed.rootCompositionId.trim()
          : defaults.rootCompositionId,
      width: typeof parsed.width === 'number' && parsed.width > 0 ? parsed.width : defaults.width,
      height:
        typeof parsed.height === 'number' && parsed.height > 0 ? parsed.height : defaults.height,
      fps: typeof parsed.fps === 'number' && parsed.fps > 0 ? parsed.fps : defaults.fps,
      durationSec:
        typeof parsed.durationSec === 'number' && parsed.durationSec >= 0
          ? parsed.durationSec
          : defaults.durationSec,
      ...(typeof parsed.aspectPreset === 'string' && parsed.aspectPreset.trim()
        ? { aspectPreset: parsed.aspectPreset.trim() }
        : {}),
      ...(parsed.brandSnapshot ? { brandSnapshot: parsed.brandSnapshot } : {}),
      renders: Array.isArray(parsed.renders) ? parsed.renders : [],
      releases: Array.isArray(parsed.releases) ? parsed.releases : [],
      recentUserPatches: Array.isArray(parsed.recentUserPatches) ? parsed.recentUserPatches : [],
      createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : defaults.createdAt,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : defaults.updatedAt,
    };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw err;
  }
}

export async function writeMotionVibitMeta(
  artifactDir: string,
  meta: StoredMotionVibitMeta,
): Promise<void> {
  const trimmedPatches = (meta.recentUserPatches ?? []).slice(-MAX_STORED_USER_PATCHES);
  const toWrite: StoredMotionVibitMeta = {
    ...meta,
    recentUserPatches: trimmedPatches,
  };
  await writeFileAtomic(
    path.join(artifactDir, MOTION_VIBIT_META_FILENAME),
    JSON.stringify(toWrite, null, 2) + '\n',
  );
}

export function normalizeMotionLocks(raw: unknown): MotionLocks {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Partial<MotionLocks>;
  const compositions = Array.isArray(obj.compositions)
    ? Array.from(
        new Set(
          obj.compositions
            .filter((x): x is string => typeof x === 'string')
            .map((x) => x.trim())
            .filter(Boolean),
        ),
      )
    : [];
  const elements = Array.isArray(obj.elements)
    ? Array.from(
        new Set(
          obj.elements
            .filter((x): x is string => typeof x === 'string')
            .map((x) => x.trim())
            .filter(Boolean),
        ),
      )
    : [];
  const tracks = Array.isArray(obj.tracks)
    ? Array.from(
        new Set(
          obj.tracks.filter(
            (x): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0,
          ),
        ),
      )
    : [];
  return {
    ...(obj.artifact === true ? { artifact: true } : {}),
    compositions,
    elements,
    tracks,
  };
}

export async function readMotionLocksForArtifact(
  projectId: string,
  artifactId: string,
  manifest: ProjectManifest,
  artifactMeta: ArtifactMeta,
  homeDir?: string,
): Promise<{ fullLocks: ArtifactLocks; motionLocks: MotionLocks }> {
  const locksPath = getArtifactLocksPath(projectId, artifactId, homeDir);
  let rawJson: Record<string, unknown> = {};
  try {
    rawJson = JSON.parse(await fs.readFile(locksPath, 'utf8')) as Record<string, unknown>;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err;
    }
  }
  const baseLocks = normalizeArtifactLocks(rawJson);
  const motionLocks = normalizeMotionLocks(rawJson.motion);
  const effectiveArtifactLocked =
    Boolean(motionLocks.artifact) || isDesignSystemArtifactLocked(manifest, artifactMeta);
  const effectiveMotion: MotionLocks = {
    ...(effectiveArtifactLocked ? { artifact: true } : {}),
    compositions: motionLocks.compositions,
    elements: motionLocks.elements,
    tracks: motionLocks.tracks,
  };
  return {
    fullLocks: {
      ...baseLocks,
      motion: effectiveMotion,
    },
    motionLocks: effectiveMotion,
  };
}

export async function writeMotionLocksForArtifact(
  projectId: string,
  artifactId: string,
  input: unknown,
  homeDir?: string,
): Promise<{ fullLocks: ArtifactLocks; motionLocks: MotionLocks }> {
  const locksPath = getArtifactLocksPath(projectId, artifactId, homeDir);
  let existingRaw: Record<string, unknown> = {};
  try {
    existingRaw = JSON.parse(await fs.readFile(locksPath, 'utf8')) as Record<string, unknown>;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err;
    }
  }
  const baseLocks = normalizeArtifactLocks(existingRaw);
  const obj = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const candidate =
    obj.motion && typeof obj.motion === 'object'
      ? obj.motion
      : obj.motionLocks && typeof obj.motionLocks === 'object'
        ? obj.motionLocks
        : obj.locks && typeof obj.locks === 'object'
          ? obj.locks
          : obj;
  const motionLocks = normalizeMotionLocks(candidate);
  const fullLocks: ArtifactLocks = {
    ...baseLocks,
    motion: motionLocks,
  };
  await writeFileAtomic(locksPath, JSON.stringify(fullLocks, null, 2) + '\n');
  return { fullLocks, motionLocks };
}

export function isCompositionLocked(
  compositionId: string,
  filePath: string,
  motionLocks: MotionLocks,
): boolean {
  const normPath = filePath.replace(/\\/g, '/').replace(/^\/+/, '');
  return (
    motionLocks.compositions.includes(compositionId) ||
    motionLocks.compositions.includes(normPath)
  );
}

export function isElementLocked(
  compositionId: string,
  hfId: string,
  motionLocks: MotionLocks,
): boolean {
  const qualified = `${compositionId}:${hfId}`;
  return motionLocks.elements.includes(qualified) || motionLocks.elements.includes(hfId);
}

export function isTrackLocked(
  trackIndex: number | null | undefined,
  motionLocks: MotionLocks,
): boolean {
  return typeof trackIndex === 'number' && motionLocks.tracks.includes(trackIndex);
}

export function assertMotionArtifactUnlocked(
  manifest: ProjectManifest,
  artifactMeta: ArtifactMeta,
  motionLocks: MotionLocks,
): void {
  if (motionLocks.artifact || isDesignSystemArtifactLocked(manifest, artifactMeta)) {
    throw createMotionLockedError('artifact', artifactMeta.id);
  }
}

export function assertCompositionUnlocked(
  compositionId: string,
  filePath: string,
  motionLocks: MotionLocks,
): void {
  if (isCompositionLocked(compositionId, filePath, motionLocks)) {
    throw createMotionLockedError('composition', compositionId || filePath);
  }
}

export function assertElementAndTrackUnlocked(
  compositionId: string,
  hfId: string,
  trackIndex: number | null | undefined,
  motionLocks: MotionLocks,
): void {
  if (isElementLocked(compositionId, hfId, motionLocks)) {
    throw createMotionLockedError('element', `${compositionId}:${hfId}`);
  }
  if (isTrackLocked(trackIndex, motionLocks)) {
    throw createMotionLockedError('track', `track-${trackIndex}`);
  }
}

/**
 * Verifies that a full-file composition replacement (`PUT` or `replace-composition-file`)
 * does not delete or mutate any locked `compositionId:hfId` element or element on a locked track.
 */
export async function assertLockedElementsPreservedInCompositionHtml(params: {
  compositionId: string;
  previousHtml: string;
  nextHtml: string;
  motionLocks: MotionLocks;
}): Promise<void> {
  const { compositionId, previousHtml, nextHtml, motionLocks } = params;
  if (motionLocks.elements.length === 0 && motionLocks.tracks.length === 0) {
    return;
  }
  const prevComp = await openComposition(previousHtml, { history: false });
  const nextComp = await openComposition(nextHtml, { history: false });
  try {
    for (const prevEl of prevComp.getElements()) {
      const elLocked =
        isElementLocked(compositionId, prevEl.id, motionLocks) ||
        isElementLocked(compositionId, prevEl.scopedId, motionLocks);
      const trkLocked = isTrackLocked(prevEl.trackIndex, motionLocks);
      if (!elLocked && !trkLocked) {
        continue;
      }
      const nextEl = nextComp.getElement(prevEl.scopedId) ?? nextComp.getElement(prevEl.id);
      const signatureOf = (el: typeof prevEl) =>
        JSON.stringify({
          tag: el.tag,
          text: el.text,
          start: el.start,
          duration: el.duration,
          trackIndex: el.trackIndex,
          attributes: el.attributes,
          inlineStyles: el.inlineStyles,
        });
      if (!nextEl || signatureOf(prevEl) !== signatureOf(nextEl)) {
        if (elLocked) {
          throw createMotionLockedError('element', `${compositionId}:${prevEl.id}`);
        }
        throw createMotionLockedError('track', `track-${prevEl.trackIndex}`);
      }
    }
  } finally {
    prevComp.dispose();
    nextComp.dispose();
  }
}

/**
 * Copies a file into an isolated snapshot/release directory:
 * - Text/source files are always written as independent physical byte copies.
 * - Binary/media assets prefer kernel CoW (`COPYFILE_FICLONE`, instant zero-bloat physical
 *   isolation on APFS/Btrfs/ReFS) and fall back to standard independent `fs.copyFile` —
 *   NEVER hardlinks, so in-place writes on the working tree can never mutate frozen snapshots!
 */
export async function copyFileIsolatedCow(srcPath: string, dstPath: string): Promise<void> {
  await fs.mkdir(path.dirname(dstPath), { recursive: true });
  if (isTextSourceExtension(srcPath)) {
    const bytes = await fs.readFile(srcPath);
    await fs.writeFile(dstPath, bytes);
    return;
  }
  try {
    await fs.copyFile(srcPath, dstPath, fsSync.constants.COPYFILE_FICLONE);
  } catch {
    await fs.copyFile(srcPath, dstPath);
  }
}

export async function listMotionProjectFiles(artifactDir: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(curDir: string, relDir: string): Promise<void> {
    const entries = await fs.readdir(curDir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (
        entry.name === '.DS_Store' ||
        entry.name.endsWith('.tmp') ||
        entry.name === MOTION_RENDER_SNAPSHOTS_DIRNAME
      ) {
        continue;
      }
      const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (INTERNAL_SIDECAR_FILES.has(relPath)) {
        continue;
      }
      const absPath = path.join(curDir, entry.name);
      if (entry.isDirectory()) {
        await walk(absPath, relPath);
      } else if (entry.isFile()) {
        out.push(relPath);
      }
    }
  }
  await walk(artifactDir, '');
  out.sort();
  return out;
}

export function getMotionArtifactDir(
  projectId: string,
  artifactId: string,
  homeDir?: string,
): string {
  return getArtifactDir(projectId, artifactId, homeDir);
}
