import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  assertSafeId,
  getArtifactCommentsPath,
  getArtifactLocksPath,
  getProjectManifestPath,
  getThumbnailArtifactPrefix,
  getThumbnailCacheDir,
  type ArtifactLocks,
  type ArtifactMeta,
  type CommentItem,
  type LockedElementEntry,
  type ProjectManifest,
} from '@antielement/shared';

export class StoreError extends Error {
  readonly statusCode: 400 | 404 | 409 | 423;
  readonly code?: string;

  constructor(statusCode: 400 | 404 | 409 | 423, message: string, code?: string) {
    super(message);
    this.name = 'StoreError';
    this.statusCode = statusCode;
    if (code) {
      this.code = code;
    }
  }
}

const projectLocks = new Map<string, Promise<void>>();

export function assertSafeIdOrThrow(id: string, label: string): void {
  try {
    assertSafeId(id, label);
  } catch (error) {
    throw new StoreError(400, error instanceof Error ? error.message : `Invalid ${label}`);
  }
}

export async function withProjectLock<T>(
  projectId: string,
  homeDir: string | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  assertSafeIdOrThrow(projectId, 'projectId');
  const lockKey = `${homeDir ?? ''}::${projectId}`;
  const previous = projectLocks.get(lockKey) ?? Promise.resolve();

  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(
    () => next,
    () => next,
  );
  projectLocks.set(lockKey, tail);

  await previous.catch(() => undefined);
  try {
    return await fn();
  } finally {
    release();
    if (projectLocks.get(lockKey) === tail) {
      projectLocks.delete(lockKey);
    }
  }
}

/**
 * Acquires multiple project write locks in deterministic lexicographical order to prevent deadlocks.
 */
export async function withSortedProjectLocks<T>(
  projectIds: string[],
  homeDir: string | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  for (const id of projectIds) {
    assertSafeIdOrThrow(id, 'projectId');
  }
  const uniqueSorted = Array.from(new Set(projectIds)).sort();
  const acquireAt = async (index: number): Promise<T> => {
    if (index >= uniqueSorted.length) {
      return fn();
    }
    return withProjectLock(uniqueSorted[index]!, homeDir, () => acquireAt(index + 1));
  };
  return acquireAt(0);
}

/**
 * Synchronously checks whether any project write lock is currently active for `homeDir`.
 */
export function hasPendingProjectLocks(homeDir?: string): boolean {
  const prefix = homeDir !== undefined ? `${homeDir}::` : null;
  for (const key of projectLocks.keys()) {
    if (prefix === null || key.startsWith(prefix)) {
      return true;
    }
  }
  return false;
}

/**
 * Wait for all in-flight project write locks for the given `homeDir` (or all homeDirs if omitted)
 * to finish committing before shutting down a Daemon process.
 */
export async function waitForPendingProjectLocks(
  homeDir?: string,
  timeoutMs = 10_000,
): Promise<boolean> {
  const prefix = homeDir !== undefined ? `${homeDir}::` : null;
  const bounded = Number.isFinite(timeoutMs);
  const deadline = bounded ? Date.now() + Math.max(100, timeoutMs) : Number.POSITIVE_INFINITY;

  while (true) {
    const pending: Promise<void>[] = [];
    for (const [key, promise] of projectLocks.entries()) {
      if (prefix === null || key.startsWith(prefix)) {
        pending.push(promise);
      }
    }
    if (pending.length === 0) {
      return true;
    }
    if (!bounded) {
      await Promise.allSettled(pending);
      continue;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      return false;
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timedOut = await Promise.race([
      Promise.allSettled(pending).then(() => false),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(true), remaining);
        timer.unref?.();
      }),
    ]);
    if (timer) {
      clearTimeout(timer);
    }
    if (timedOut) {
      return false;
    }
  }
}

export function normalizeSafeRelPath(
  rawRelPath: string,
  label = 'Design system file path',
): string {
  if (!rawRelPath || rawRelPath.includes('\0')) {
    throw new StoreError(400, `${label} is required.`);
  }
  const normalized = path.posix.normalize(rawRelPath.replace(/\\/g, '/')).replace(/^(\.\/)+/, '');
  if (
    !normalized ||
    normalized === '.' ||
    normalized.startsWith('/') ||
    normalized.startsWith('..') ||
    normalized.includes('../')
  ) {
    throw new StoreError(400, `Unsafe file path "${rawRelPath}".`);
  }
  return normalized;
}

const TRANSIENT_LOCK_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

function isTransientLockError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const code = (err as NodeJS.ErrnoException).code;
  return typeof code === 'string' && TRANSIENT_LOCK_CODES.has(code);
}

async function renameFileSafely(tempPath: string, filePath: string): Promise<void> {
  const maxAttempts = 5;
  let lastErr: unknown = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await fs.rename(tempPath, filePath);
      return;
    } catch (err) {
      lastErr = err;
      if (!isTransientLockError(err)) {
        await fs.rm(tempPath, { force: true }).catch(() => {});
        throw err;
      }
      if (attempt < maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, 40 * attempt));
      }
    }
  }

  try {
    await fs.copyFile(tempPath, filePath);
    await fs.rm(tempPath, { force: true }).catch(() => {});
  } catch {
    await fs.rm(tempPath, { force: true }).catch(() => {});
    throw lastErr;
  }
}

export async function writeBufferAtomic(filePath: string, content: Buffer | string): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`;
  await fs.writeFile(tempPath, content);
  await renameFileSafely(tempPath, filePath);
}

export async function writeFileAtomic(filePath: string, content: string | Buffer): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`;
  if (typeof content === 'string') {
    await fs.writeFile(tempPath, content, 'utf8');
  } else {
    await fs.writeFile(tempPath, content);
  }
  await renameFileSafely(tempPath, filePath);
}

/**
 * Normalizes legacy `meta.designSystemId` into `meta.refs` on read while preserving
 * backwards-compatible `meta.designSystemId` for legacy readers.
 */
export function normalizeManifestInPlace(manifest: ProjectManifest): ProjectManifest {
  if (!Array.isArray(manifest.artifacts)) {
    return manifest;
  }
  for (const meta of manifest.artifacts) {
    if (!meta || typeof meta !== 'object') {
      continue;
    }
    const kind = meta.kind ?? 'design';
    if (
      kind === 'design' &&
      typeof meta.designSystemId === 'string' &&
      meta.designSystemId.trim().length > 0
    ) {
      const dsId = meta.designSystemId.trim();
      const existingRefs = Array.isArray(meta.refs) ? meta.refs : [];
      if (!existingRefs.some((r) => r && r.kind === 'design-system')) {
        const usedAliases = new Set(existingRefs.map((r) => r?.alias).filter(Boolean));
        const alias = usedAliases.has('design-system') ? dsId : 'design-system';
        meta.refs = [
          ...existingRefs,
          {
            artifactId: dsId,
            kind: 'design-system',
            alias,
          },
        ];
      }
    }
  }
  return manifest;
}

export async function readManifestOrThrow(
  projectId: string,
  homeDir?: string,
): Promise<ProjectManifest> {
  assertSafeIdOrThrow(projectId, 'projectId');
  const manifestPath = getProjectManifestPath(projectId, homeDir);
  try {
    const raw = await fs.readFile(manifestPath, 'utf8');
    const parsed = JSON.parse(raw) as ProjectManifest;
    return normalizeManifestInPlace(parsed);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new StoreError(404, `Project "${projectId}" not found.`);
    }
    throw error;
  }
}

export async function writeManifest(manifest: ProjectManifest, homeDir?: string): Promise<void> {
  await writeFileAtomic(
    getProjectManifestPath(manifest.id, homeDir),
    JSON.stringify(manifest, null, 2) + '\n',
  );
}

export function assertArtifactNotArchived(meta: ArtifactMeta, action = 'access or modify'): void {
  if (meta.archived) {
    throw new StoreError(
      409,
      `Artifact "${meta.id}" is archived. Unarchive it before attempting to ${action}.`,
    );
  }
}

export async function pruneArtifactThumbnailCache(
  projectId: string,
  artifactId: string,
  homeDir?: string,
): Promise<void> {
  const cacheDir = getThumbnailCacheDir(homeDir);
  const prefix = getThumbnailArtifactPrefix(projectId, artifactId);
  try {
    const entries = await fs.readdir(cacheDir, { withFileTypes: true });
    await Promise.all(
      entries
        .filter((entry) => entry.isFile() && entry.name.startsWith(prefix))
        .map((entry) => fs.rm(path.join(cacheDir, entry.name), { force: true }).catch(() => {})),
    );
  } catch {
    // Best-effort cache cleanup; ignore ENOENT when thumbnail cache dir does not exist yet.
  }
}

/**
 * Returns true ONLY when the project-root Design System (`DESIGN.md` / `projects/<id>/design-system/`)
 * is locked: either via explicit `manifest.designSystemLocked`, or because the designated
 * `manifest.primaryDesignSystemId` artifact is locked.
 * Locking a non-primary Design System artifact NEVER locks the project root or sibling artifacts.
 */
export function isProjectDesignSystemLocked(manifest: ProjectManifest): boolean {
  if (manifest.designSystemLocked) {
    return true;
  }
  if (manifest.primaryDesignSystemId) {
    const primary = manifest.artifacts.find(
      (a) => a.id === manifest.primaryDesignSystemId && a.kind === 'design-system',
    );
    return Boolean(primary?.locked);
  }
  return false;
}

/**
 * Returns true when a specific artifact is locked (either directly via `meta.locked`, or for
 * the primary/legacy unbound Design System artifact when explicit project-level `designSystemLocked` is set).
 */
export function isDesignSystemArtifactLocked(
  manifest: ProjectManifest,
  meta: ArtifactMeta,
): boolean {
  if (meta.locked) {
    return true;
  }
  if (meta.kind === 'design-system' && manifest.designSystemLocked) {
    if (!manifest.primaryDesignSystemId || manifest.primaryDesignSystemId === meta.id) {
      return true;
    }
  }
  return false;
}

export async function readArtifactComments(
  projectId: string,
  artifactId: string,
  homeDir?: string,
): Promise<CommentItem[]> {
  const commentsPath = getArtifactCommentsPath(projectId, artifactId, homeDir);
  try {
    const raw = await fs.readFile(commentsPath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as CommentItem[]) : [];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }
    throw error;
  }
}

export async function writeArtifactComments(
  projectId: string,
  artifactId: string,
  comments: CommentItem[],
  homeDir?: string,
): Promise<void> {
  await writeFileAtomic(
    getArtifactCommentsPath(projectId, artifactId, homeDir),
    JSON.stringify(comments, null, 2) + '\n',
  );
}

export function normalizeArtifactLocks(raw: unknown): ArtifactLocks {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Partial<ArtifactLocks>;
  const framesSet = new Set<string>();
  const frames: string[] = [];
  if (Array.isArray(input.frames)) {
    for (const f of input.frames) {
      if (typeof f === 'string') {
        const trimmed = f.trim();
        if (trimmed && !framesSet.has(trimmed)) {
          framesSet.add(trimmed);
          frames.push(trimmed);
        }
      }
    }
  }

  const elements: LockedElementEntry[] = [];
  const seenKeys = new Set<string>();
  if (Array.isArray(input.elements)) {
    for (const item of input.elements) {
      if (!item || typeof item !== 'object') continue;
      const frameId = typeof item.frameId === 'string' ? item.frameId.trim() : '';
      const selector = typeof item.selector === 'string' ? item.selector.trim() : '';
      const dcId =
        typeof item.dcId === 'string' && item.dcId.trim() ? item.dcId.trim() : undefined;
      if (!frameId || (!selector && !dcId)) continue;
      const key = `${frameId}::${dcId ? `dc:${dcId}` : `sel:${selector}`}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      elements.push({
        frameId,
        ...(dcId ? { dcId } : {}),
        selector: selector || (dcId ? `[data-dc-id="${dcId}"]` : 'frame'),
        ...(typeof item.label === 'string' && item.label.trim()
          ? { label: item.label.trim() }
          : {}),
        lockedAt:
          typeof item.lockedAt === 'string' && item.lockedAt.trim()
            ? item.lockedAt.trim()
            : new Date().toISOString(),
      });
    }
  }

  const itemsSet = new Set<string>();
  const items: string[] = [];
  if (Array.isArray(input.items)) {
    for (const entry of input.items) {
      if (typeof entry === 'string') {
        const cleaned = entry.trim();
        if (cleaned && !itemsSet.has(cleaned)) {
          itemsSet.add(cleaned);
          items.push(cleaned);
        }
      }
    }
  }

  return {
    frames,
    elements,
    ...(items.length > 0 ? { items } : {}),
  };
}

export async function readArtifactLocks(
  projectId: string,
  artifactId: string,
  homeDir?: string,
): Promise<ArtifactLocks> {
  const locksPath = getArtifactLocksPath(projectId, artifactId, homeDir);
  try {
    const raw = await fs.readFile(locksPath, 'utf8');
    return normalizeArtifactLocks(JSON.parse(raw));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { frames: [], elements: [] };
    }
    throw error;
  }
}

export async function writeArtifactLocks(
  projectId: string,
  artifactId: string,
  locks: ArtifactLocks,
  homeDir?: string,
): Promise<void> {
  await writeFileAtomic(
    getArtifactLocksPath(projectId, artifactId, homeDir),
    JSON.stringify(locks, null, 2) + '\n',
  );
}
