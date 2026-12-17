import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { unzipSync, zipSync, type Zippable } from 'fflate';
import {
  assertSafeId,
  extractEditModeDefaults,
  extractStyleOverridesFromHtml,
  getArtifactArchivePath,
  getArtifactCommentsPath,
  getArtifactDesignSystemDir,
  getArtifactDir,
  getArtifactFontsDir,
  getArtifactFontsManifestPath,
  getArtifactHtmlPath,
  getArtifactLocksPath,
  getDaemonControlPath,
  getDaemonInfoPath,
  getDaemonLockPath,
  getGlobalHomeDir,
  getProjectArchivesDir,
  getProjectArtifactsDir,
  getProjectAssetsDir,
  getProjectDesignSystemDir,
  getProjectDesignSystemPath,
  getProjectDir,
  getProjectFontsDir,
  getProjectFontsManifestPath,
  getProjectManifestPath,
  getProjectVersionsDir,
  getProjectsDir,
  getStudioSettingsPath,
  getThumbnailArtifactPrefix,
  getThumbnailCacheDir,
  patchEditModeDefaults,
  preserveStyleOverridesInHtml,
  SUPPORTED_LOCALES,
  type ArchiveArtifactResult,
  type ArtifactDesignSystemResponse,
  type ArtifactDetail,
  type ArtifactLocks,
  type ArtifactMeta,
  type ArtifactOutlineResponse,
  type CaptureLivePageInput,
  type CaptureLivePageResult,
  type CaptureSnapshotInput,
  type CommentItem,
  type CreateCommentInput,
  type CreateProjectInput,
  type DaemonInfo,
  type DesignSystemFilePayload,
  type DesignSystemFontInput,
  type DesignSystemPackage,
  type DesignSystemTokenPatch,
  type DesignSystemTokens,
  type DesignSystemTypeFont,
  type ElementPatchMode,
  type InjectFontInput,
  type InjectFontsRequest,
  type InjectFontsResult,
  type LinkedWorkspaceEntry,
  type LockedElementEntry,
  type PatchArtifactElementInput,
  type PatchArtifactFrameInput,
  type ProjectManifest,
  type ProjectSnapshot,
  type StudioSettings,
  type SupportedLocale,
  type UpdateArtifactMetaInput,
  type UpdateCommentInput,
  type UpdateProjectInput,
  type UpsertArtifactInput,
  type UpsertDesignSystemPackageInput,
  type UpsertDesignSystemPackageResult,
  type WorkspaceFontEntry,
  type WorkspaceFontFallback,
  type WorkspaceFontScope,
  type WorkspaceFontsResponse,
} from '@antielement/shared';
import {
  buildCapturedArtifactHtml,
  captureLivePageBundle,
  detectAuthWall,
  processCapturedSnapshot,
  type CapturedPageBundle,
} from './capture.js';
import {
  buildFromPackageInput,
  rebuildDesignSystemFromFiles,
} from './designSystemBuilder.js';
import {
  getProjectWorkspaces,
  normalizeLinkedWorkspaces,
  resolveEffectiveWorkspaceDirs,
} from './gitWorkspace.js';
import {
  ElementPatchError,
  assertLocksPreserved,
  inspectArtifactHtmlOutline,
  patchElementInArtifactHtml,
  replaceOrAppendFrameInHtml,
} from './lockGuard.js';
import {
  compileAndInlineWorkspaceTailwind,
  discoverWorkspaceTailwindAcrossDirs,
  preserveFrozenTailwindStylesInHtml,
  type WorkspaceTrustRules,
} from './tailwindCompiler.js';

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

function assertSafeIdOrThrow(id: string, label: string): void {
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
  const tail = previous.then(() => next, () => next);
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

const DS_PACKAGE_INDEX_FILE = 'ae-ds-package.json';

const DS_FILE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.css': 'text/css',
  '.js': 'application/javascript',
  '.mjs': 'application/javascript',
  '.json': 'application/json',
  '.md': 'text/markdown',
  '.ts': 'text/typescript',
  '.tsx': 'text/typescript',
  '.html': 'text/html',
  '.htm': 'text/html',
};

function sanitizeDesignSystemSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || 'design-system';
}

function normalizeSafeRelPath(rawRelPath: string): string {
  if (!rawRelPath || rawRelPath.includes('\0')) {
    throw new StoreError(400, 'Design system file path is required.');
  }
  const normalized = path.posix.normalize(rawRelPath.replace(/\\/g, '/')).replace(/^(\.\/)+/, '');
  if (
    !normalized ||
    normalized === '.' ||
    normalized.startsWith('/') ||
    normalized.startsWith('..') ||
    normalized.includes('../')
  ) {
    throw new StoreError(400, `Unsafe design system file path "${rawRelPath}".`);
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

async function writeBufferAtomic(filePath: string, content: Buffer | string): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`;
  await fs.writeFile(tempPath, content);
  await renameFileSafely(tempPath, filePath);
}

export async function writeDesignSystemPackageFiles(
  targetDir: string,
  pkg: DesignSystemPackage,
  filesToWrite: Map<string, Buffer>,
): Promise<void> {
  await fs.rm(targetDir, { recursive: true, force: true });
  await fs.mkdir(targetDir, { recursive: true });
  await writeBufferAtomic(
    path.join(targetDir, DS_PACKAGE_INDEX_FILE),
    JSON.stringify(pkg, null, 2) + '\n',
  );
  for (const [relPath, buf] of filesToWrite.entries()) {
    const safeRel = normalizeSafeRelPath(relPath);
    if (safeRel === DS_PACKAGE_INDEX_FILE) continue;
    await writeBufferAtomic(path.join(targetDir, ...safeRel.split('/')), buf);
  }
}

export async function readDesignSystemPackage(
  targetDir: string,
): Promise<DesignSystemPackage | null> {
  const pkgPath = path.join(targetDir, DS_PACKAGE_INDEX_FILE);
  try {
    const raw = await fs.readFile(pkgPath, 'utf8');
    const parsed = JSON.parse(raw) as DesignSystemPackage;
    if (parsed && parsed.schemaVersion === 2) {
      return parsed;
    }
    return null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw error;
  }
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

function defaultDesignSystemMarkdown(name: string): string {
  return `---
name: ${JSON.stringify(name)}
tokens:
  colors:
    background: "#ffffff"
    foreground: "#111827"
    accent: "#D97757"
  typography:
    sans: "Inter, system-ui, sans-serif"
    mono: "JetBrains Mono, monospace"
  radius: 10
  density: "comfortable"
---

# ${name} Design System

## Visual Direction

- Ground layouts in clear typographic hierarchy, intentional whitespace, and accessible contrast.
- Avoid generic AI templates, decorative emoji cards, and arbitrary purple-blue gradients.
`;
}

async function readManifestOrThrow(projectId: string, homeDir?: string): Promise<ProjectManifest> {
  assertSafeIdOrThrow(projectId, 'projectId');
  const manifestPath = getProjectManifestPath(projectId, homeDir);
  try {
    const raw = await fs.readFile(manifestPath, 'utf8');
    return JSON.parse(raw) as ProjectManifest;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new StoreError(404, `Project "${projectId}" not found.`);
    }
    throw error;
  }
}

async function writeManifest(manifest: ProjectManifest, homeDir?: string): Promise<void> {
  await writeFileAtomic(
    getProjectManifestPath(manifest.id, homeDir),
    JSON.stringify(manifest, null, 2) + '\n',
  );
}

async function readArtifactComments(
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

async function writeArtifactComments(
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

function normalizeArtifactLocks(raw: unknown): ArtifactLocks {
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

  return { frames, elements };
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

async function writeArtifactLocks(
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

export function isProjectDesignSystemLocked(manifest: ProjectManifest): boolean {
  return Boolean(
    manifest.designSystemLocked ||
      manifest.artifacts.some((a) => a.kind === 'design-system' && a.locked),
  );
}

export async function ensureGlobalDirs(homeDir?: string): Promise<void> {
  await fs.mkdir(getGlobalHomeDir(homeDir), { recursive: true });
  await fs.mkdir(getProjectsDir(homeDir), { recursive: true });
}

export async function listProjects(homeDir?: string): Promise<ProjectManifest[]> {
  const projectsDir = getProjectsDir(homeDir);
  await ensureGlobalDirs(homeDir);

  const entries = await fs.readdir(projectsDir, { withFileTypes: true });
  const results = await Promise.all(
    entries.map(async (entry): Promise<ProjectManifest | null> => {
      if (!entry.isDirectory()) {
        return null;
      }
      const manifestPath = path.join(projectsDir, entry.name, 'manifest.json');
      try {
        const raw = await fs.readFile(manifestPath, 'utf8');
        const parsed = JSON.parse(raw) as ProjectManifest;
        if (parsed && typeof parsed.id === 'string' && Array.isArray(parsed.artifacts)) {
          return parsed;
        }
      } catch {
        // Ignore incomplete, legacy, or unreadable project directories during scan.
      }
      return null;
    }),
  );

  const manifests = results.filter((item): item is ProjectManifest => item !== null);
  return manifests.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

async function applyWorkspacesToManifest(
  manifest: ProjectManifest,
  rawPaths: string[],
): Promise<void> {
  const entries: LinkedWorkspaceEntry[] = await normalizeLinkedWorkspaces(
    rawPaths,
    getProjectWorkspaces(manifest),
  );
  if (entries.length === 0) {
    delete manifest.workspaces;
    delete manifest.workspacePath;
    delete manifest.gitCommonDir;
    delete manifest.gitRepoRoot;
    return;
  }
  manifest.workspaces = entries;
  const primary = entries[0]!;
  manifest.workspacePath = primary.path;
  if (primary.gitCommonDir) {
    manifest.gitCommonDir = primary.gitCommonDir;
  } else {
    delete manifest.gitCommonDir;
  }
  if (primary.gitRepoRoot) {
    manifest.gitRepoRoot = primary.gitRepoRoot;
  } else {
    delete manifest.gitRepoRoot;
  }
}

export async function createProject(
  input: CreateProjectInput,
  homeDir?: string,
): Promise<ProjectManifest> {
  if (typeof input.id !== 'string' || input.id.trim().length === 0) {
    throw new StoreError(400, 'Project id is required.');
  }
  if (typeof input.name !== 'string' || input.name.trim().length === 0) {
    throw new StoreError(400, 'Project name is required.');
  }

  const projectId = input.id.trim();
  assertSafeIdOrThrow(projectId, 'projectId');

  return withProjectLock(projectId, homeDir, async () => {
    await ensureGlobalDirs(homeDir);
    const projectDir = getProjectDir(projectId, homeDir);

    try {
      await fs.access(projectDir);
      throw new StoreError(409, `Project "${projectId}" already exists.`);
    } catch (error) {
      if (error instanceof StoreError) {
        throw error;
      }
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
    }

    await fs.mkdir(getProjectArtifactsDir(projectId, homeDir), { recursive: true });
    await fs.mkdir(getProjectAssetsDir(projectId, homeDir), { recursive: true });
    await fs.mkdir(getProjectVersionsDir(projectId, homeDir), { recursive: true });

    const now = new Date().toISOString();
    const manifest: ProjectManifest = {
      id: projectId,
      name: input.name.trim(),
      ...(input.tailwindCssPath?.trim() ? { tailwindCssPath: input.tailwindCssPath.trim() } : {}),
      createdAt: now,
      updatedAt: now,
      artifacts: [],
    };
    const initialWorkspacePaths = [
      ...(Array.isArray(input.workspacePaths) ? input.workspacePaths : []),
      ...(input.workspacePath?.trim() ? [input.workspacePath.trim()] : []),
    ];
    if (initialWorkspacePaths.length > 0) {
      await applyWorkspacesToManifest(manifest, initialWorkspacePaths);
    }

    const designSystem =
      typeof input.designSystem === 'string' && input.designSystem.length > 0
        ? input.designSystem
        : defaultDesignSystemMarkdown(manifest.name);

    await writeManifest(manifest, homeDir);
    await writeFileAtomic(getProjectDesignSystemPath(projectId, homeDir), designSystem);

    return manifest;
  });
}

export async function getProjectManifest(
  projectId: string,
  homeDir?: string,
): Promise<ProjectManifest> {
  return readManifestOrThrow(projectId, homeDir);
}

export async function getProjectSnapshot(
  projectId: string,
  homeDir?: string,
): Promise<ProjectSnapshot> {
  const project = await readManifestOrThrow(projectId, homeDir);
  const designSystem = await getDesignSystem(projectId, homeDir);
  return { project, designSystem };
}

export async function updateProject(
  projectId: string,
  input: UpdateProjectInput,
  homeDir?: string,
): Promise<ProjectManifest> {
  return withProjectLock(projectId, homeDir, async () => {
    const manifest = await readManifestOrThrow(projectId, homeDir);

    if (input.name !== undefined) {
      if (typeof input.name !== 'string' || input.name.trim().length === 0) {
        throw new StoreError(400, 'Project name cannot be empty.');
      }
      manifest.name = input.name.trim();
    }

    if (input.workspacePaths !== undefined) {
      await applyWorkspacesToManifest(
        manifest,
        Array.isArray(input.workspacePaths) ? input.workspacePaths : [],
      );
    } else if (input.workspacePath === null) {
      await applyWorkspacesToManifest(manifest, []);
    } else if (typeof input.workspacePath === 'string') {
      const trimmed = input.workspacePath.trim();
      await applyWorkspacesToManifest(manifest, trimmed ? [trimmed] : []);
    }

    if (input.tailwindCssPath === null) {
      delete manifest.tailwindCssPath;
    } else if (typeof input.tailwindCssPath === 'string') {
      const trimmed = input.tailwindCssPath.trim();
      if (trimmed.length === 0) {
        delete manifest.tailwindCssPath;
      } else {
        manifest.tailwindCssPath = trimmed;
      }
    }

    if (input.designSystemLocked !== undefined) {
      if (input.designSystemLocked) {
        manifest.designSystemLocked = true;
      } else {
        delete manifest.designSystemLocked;
      }
    }

    manifest.updatedAt = new Date().toISOString();
    await writeManifest(manifest, homeDir);
    return manifest;
  });
}

export async function deleteProject(projectId: string, homeDir?: string): Promise<void> {
  await withProjectLock(projectId, homeDir, async () => {
    await readManifestOrThrow(projectId, homeDir);
    await fs.rm(getProjectDir(projectId, homeDir), { recursive: true, force: true });
  });
}

export async function getDesignSystem(projectId: string, homeDir?: string): Promise<string> {
  await readManifestOrThrow(projectId, homeDir);
  const dsPath = getProjectDesignSystemPath(projectId, homeDir);
  try {
    return await fs.readFile(dsPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return '';
    }
    throw error;
  }
}

export async function upsertDesignSystem(
  projectId: string,
  content: string,
  homeDir?: string,
): Promise<{ content: string; updatedAt: string }> {
  if (typeof content !== 'string') {
    throw new StoreError(400, 'Design system content must be a string.');
  }

  return withProjectLock(projectId, homeDir, async () => {
    const manifest = await readManifestOrThrow(projectId, homeDir);
    if (isProjectDesignSystemLocked(manifest)) {
      throw new StoreError(
        423,
        'Design System is locked by the user. Ask the user to unlock it in Antielement Design before updating DESIGN.md.',
      );
    }
    await writeFileAtomic(getProjectDesignSystemPath(projectId, homeDir), content);
    manifest.updatedAt = new Date().toISOString();
    await writeManifest(manifest, homeDir);
    return { content, updatedAt: manifest.updatedAt };
  });
}

const ARCHIVE_ALREADY_COMPRESSED_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.woff',
  '.woff2',
  '.zip',
  '.gz',
  '.br',
  '.mp4',
  '.webm',
]);
const MAX_ARCHIVE_FILES = 2000;
const MAX_ARCHIVE_DIR_DEPTH = 10;
const MAX_ARCHIVE_RESTORE_BYTES = 128 * 1024 * 1024;

function assertArtifactNotArchived(meta: ArtifactMeta, action = 'access or modify'): void {
  if (meta.archived) {
    throw new StoreError(
      409,
      `Artifact "${meta.id}" is archived. Unarchive it before attempting to ${action}.`,
    );
  }
}

async function pruneArtifactThumbnailCache(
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

async function collectArtifactFilesForArchive(
  artifactDir: string,
): Promise<{ entries: Zippable; originalBytes: number; fileCount: number }> {
  const entries: Zippable = {};
  let originalBytes = 0;
  let fileCount = 0;

  async function walk(currentDir: string, relDir: string, depth: number): Promise<void> {
    if (depth > MAX_ARCHIVE_DIR_DEPTH) {
      throw new StoreError(400, 'Artifact directory nesting exceeds archive depth limit.');
    }
    const dirEntries = await fs.readdir(currentDir, { withFileTypes: true });
    for (const entry of dirEntries) {
      if (entry.name === '.DS_Store' || entry.name.endsWith('.tmp')) {
        continue;
      }
      const absPath = path.join(currentDir, entry.name);
      const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await walk(absPath, relPath, depth + 1);
      } else if (entry.isFile()) {
        fileCount += 1;
        if (fileCount > MAX_ARCHIVE_FILES) {
          throw new StoreError(400, `Artifact exceeds ${MAX_ARCHIVE_FILES} file archive limit.`);
        }
        const buf = await fs.readFile(absPath);
        originalBytes += buf.byteLength;
        const ext = path.posix.extname(entry.name).toLowerCase();
        const level = ARCHIVE_ALREADY_COMPRESSED_EXTS.has(ext) ? 0 : 9;
        entries[relPath] = [new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), { level }];
      }
    }
  }

  await walk(artifactDir, '', 0);
  return { entries, originalBytes, fileCount };
}

export async function getArtifact(
  projectId: string,
  artifactId: string,
  homeDir?: string,
): Promise<ArtifactDetail> {
  assertSafeIdOrThrow(artifactId, 'artifactId');
  const manifest = await readManifestOrThrow(projectId, homeDir);
  const meta = manifest.artifacts.find((a) => a.id === artifactId);
  if (!meta) {
    throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
  }
  assertArtifactNotArchived(meta, 'open');

  const htmlPath = getArtifactHtmlPath(projectId, artifactId, homeDir);
  let html: string;
  try {
    html = await fs.readFile(htmlPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new StoreError(404, `Artifact HTML file for "${artifactId}" is missing.`);
    }
    throw error;
  }

  let editModeDefaults: Record<string, unknown> | null = null;
  try {
    editModeDefaults = extractEditModeDefaults(html);
  } catch {
    editModeDefaults = null;
  }

  const [comments, locks] = await Promise.all([
    readArtifactComments(projectId, artifactId, homeDir),
    readArtifactLocks(projectId, artifactId, homeDir),
  ]);
  const styleOverrides = extractStyleOverridesFromHtml(html);
  return { meta, html, editModeDefaults, comments, locks, styleOverrides };
}

export async function upsertArtifact(
  projectId: string,
  artifactId: string,
  input: UpsertArtifactInput,
  homeDir?: string,
  transformHtml?: (html: string, existing?: ArtifactMeta) => Promise<string>,
): Promise<{
  meta: ArtifactMeta;
  editModeDefaults: Record<string, unknown> | null;
  manifest: ProjectManifest;
  preservedStyleOverridesCount: number;
  tailwindCompiled: boolean;
  tailwindCssPath: string | null;
}> {
  assertSafeIdOrThrow(artifactId, 'artifactId');
  if (typeof input.html !== 'string') {
    throw new StoreError(400, 'Artifact html must be a string.');
  }

  return withProjectLock(projectId, homeDir, async () => {
    const manifest = await readManifestOrThrow(projectId, homeDir);
    const existingIndex = manifest.artifacts.findIndex((a) => a.id === artifactId);
    const existing = existingIndex >= 0 ? manifest.artifacts[existingIndex] : undefined;

    if (existing?.archived) {
      assertArtifactNotArchived(existing, 'edit');
    }

    if (existing?.locked) {
      throw new StoreError(
        423,
        `Artifact "${artifactId}" is locked by the user. Ask the user to unlock it in Antielement Design before editing.`,
      );
    }

    if (
      typeof input.expectedUpdatedAt === 'string' &&
      input.expectedUpdatedAt.trim() &&
      existing &&
      existing.updatedAt !== input.expectedUpdatedAt.trim()
    ) {
      throw new StoreError(
        409,
        `Artifact "${artifactId}" was modified concurrently on disk (version conflict).`,
        'VERSION_CONFLICT',
      );
    }

    // Resolve icon slots against one project revision before checking frame/element locks.
    let finalHtml = transformHtml ? await transformHtml(input.html, existing) : input.html;
    let preservedStyleOverridesCount = 0;
    let existingLockedFrameIds: string[] = [];
    let existingLockedElements: LockedElementEntry[] = [];
    let existingHtmlOnDisk: string | undefined;

    if (existing) {
      const locks = await readArtifactLocks(projectId, artifactId, homeDir);
      existingLockedFrameIds = locks.frames;
      existingLockedElements = locks.elements;
      const shouldPreserveOverrides = input.preserveStyleOverrides === true;
      const needsOldHtml =
        shouldPreserveOverrides || locks.frames.length > 0 || locks.elements.length > 0;
      if (needsOldHtml) {
        const htmlPath = getArtifactHtmlPath(projectId, artifactId, homeDir);
        const oldHtml = await fs.readFile(htmlPath, 'utf8').catch(() => '');
        if (oldHtml) {
          existingHtmlOnDisk = oldHtml;
          if (shouldPreserveOverrides) {
            const merged = preserveStyleOverridesInHtml(oldHtml, finalHtml);
            finalHtml = merged.html;
            preservedStyleOverridesCount = merged.preservedCount;
          }
          if (locks.frames.length > 0 || locks.elements.length > 0) {
            const check = assertLocksPreserved(oldHtml, finalHtml, locks);
            if (!check.ok) {
              throw new StoreError(
                423,
                `Cannot update artifact "${artifactId}": ${check.violations.join('; ')}. Ask the user to unlock in Antielement Design or use patch_artifact_frame on an unlocked frame.`,
              );
            }
            finalHtml = preserveFrozenTailwindStylesInHtml(oldHtml, finalHtml, locks);
          }
        }
      }
    }

    const now = new Date().toISOString();

    const nextKind = input.kind ?? existing?.kind ?? 'design';
    const nextDesignSystemVersion =
      input.designSystemVersion !== undefined
        ? input.designSystemVersion
        : existing?.designSystemVersion;
    const nextPinned = input.pinned !== undefined ? input.pinned : existing?.pinned;
    const nextLocked = existing?.locked;
    const nextDesignSystemId =
      input.designSystemId === null
        ? undefined
        : input.designSystemId !== undefined
          ? input.designSystemId.trim() || undefined
          : existing?.designSystemId;

    const meta: ArtifactMeta = {
      id: artifactId,
      title: input.title?.trim() || existing?.title || artifactId,
      kind: nextKind,
      ...(nextDesignSystemVersion !== undefined
        ? { designSystemVersion: nextDesignSystemVersion }
        : {}),
      ...(nextPinned ? { pinned: true } : {}),
      ...(nextLocked ? { locked: true } : {}),
      ...(nextDesignSystemId ? { designSystemId: nextDesignSystemId } : {}),
      ...(input.description !== undefined
        ? input.description.trim()
          ? { description: input.description.trim() }
          : {}
        : existing?.description
          ? { description: existing.description }
          : {}),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    const effectiveWorkspaceDirs = await resolveEffectiveWorkspaceDirs(manifest);
    const trustedWorkspaceDirs = await filterTrustedWorkspaceDirs(effectiveWorkspaceDirs, homeDir);
    const [isPathAllowed, trustRules] = await Promise.all([
      createWorkspacePathTrustChecker(homeDir),
      getNormalizedWorkspaceTrustRules(homeDir),
    ]);
    const twResult = await compileAndInlineWorkspaceTailwind({
      html: finalHtml,
      ...(existingHtmlOnDisk ? { previousHtml: existingHtmlOnDisk } : {}),
      workspacePaths: trustedWorkspaceDirs,
      tailwindCssPath: manifest.tailwindCssPath,
      compileTailwind: input.compileTailwind,
      isPathAllowed,
      trustRules,
      excludeFrameIds: existingLockedFrameIds,
      lockedElements: existingLockedElements,
    });
    finalHtml = twResult.html;

    const artifactDir = getArtifactDir(projectId, artifactId, homeDir);
    await fs.mkdir(artifactDir, { recursive: true });
    await writeFileAtomic(getArtifactHtmlPath(projectId, artifactId, homeDir), finalHtml);

    const commentsPath = getArtifactCommentsPath(projectId, artifactId, homeDir);
    try {
      await fs.access(commentsPath);
    } catch {
      await writeArtifactComments(projectId, artifactId, [], homeDir);
    }

    if (existingIndex >= 0) {
      manifest.artifacts[existingIndex] = meta;
    } else {
      manifest.artifacts.push(meta);
    }

    manifest.updatedAt = now;
    await writeManifest(manifest, homeDir);

    let editModeDefaults: Record<string, unknown> | null = null;
    try {
      editModeDefaults = extractEditModeDefaults(finalHtml);
    } catch {
      editModeDefaults = null;
    }

    return {
      meta,
      editModeDefaults,
      manifest,
      preservedStyleOverridesCount,
      tailwindCompiled: twResult.compiled,
      tailwindCssPath: twResult.cssEntryPath,
    };
  });
}

export async function updateArtifactMeta(
  projectId: string,
  artifactId: string,
  input: UpdateArtifactMetaInput,
  homeDir?: string,
): Promise<{ meta: ArtifactMeta; manifest: ProjectManifest }> {
  assertSafeIdOrThrow(artifactId, 'artifactId');

  return withProjectLock(projectId, homeDir, async () => {
    const manifest = await readManifestOrThrow(projectId, homeDir);
    const index = manifest.artifacts.findIndex((a) => a.id === artifactId);
    if (index < 0) {
      throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
    }

    const existing = manifest.artifacts[index];
    if (!existing) {
      throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
    }
    assertArtifactNotArchived(existing, 'update metadata');

    const isUnlocking = input.locked === false;
    if (existing.locked && !isUnlocking) {
      const touchesProtectedMeta =
        (input.title !== undefined && input.title.trim() !== existing.title) ||
        (input.description !== undefined &&
          (input.description.trim() || undefined) !== existing.description) ||
        (input.kind !== undefined && input.kind !== (existing.kind ?? 'design')) ||
        (input.designSystemVersion !== undefined &&
          input.designSystemVersion !== existing.designSystemVersion) ||
        (input.designSystemId !== undefined &&
          (input.designSystemId === null ? undefined : input.designSystemId.trim() || undefined) !==
            existing.designSystemId);
      if (touchesProtectedMeta) {
        throw new StoreError(
          423,
          `Artifact "${artifactId}" is locked. Unlock it before modifying metadata.`,
        );
      }
    }

    const now = new Date().toISOString();
    const nextPinned = input.pinned !== undefined ? input.pinned : existing.pinned;
    const nextLocked = input.locked !== undefined ? input.locked : existing.locked;
    const nextDesignSystemVersion =
      input.designSystemVersion !== undefined
        ? input.designSystemVersion
        : existing.designSystemVersion;
    const nextDesignSystemId =
      input.designSystemId === null
        ? undefined
        : input.designSystemId !== undefined
          ? input.designSystemId.trim() || undefined
          : existing.designSystemId;

    const updated: ArtifactMeta = {
      ...existing,
      title:
        input.title !== undefined
          ? input.title.trim() || existing.title
          : existing.title,
      kind: input.kind ?? existing.kind ?? 'design',
      ...(nextDesignSystemVersion !== undefined
        ? { designSystemVersion: nextDesignSystemVersion }
        : {}),
      ...(nextPinned ? { pinned: true } : { pinned: false }),
      ...(nextLocked ? { locked: true } : { locked: false }),
      ...(nextDesignSystemId ? { designSystemId: nextDesignSystemId } : {}),
      ...(input.description !== undefined
        ? input.description.trim()
          ? { description: input.description.trim() }
          : {}
        : existing.description
          ? { description: existing.description }
          : {}),
      updatedAt: now,
    };

    if (!updated.pinned) {
      delete updated.pinned;
    }
    if (!updated.locked) {
      delete updated.locked;
    }
    if (!updated.designSystemId) {
      delete updated.designSystemId;
    }
    if (input.description !== undefined && !input.description.trim()) {
      delete updated.description;
    }

    manifest.artifacts[index] = updated;
    if ((updated.kind ?? 'design') === 'design-system' && input.locked !== undefined) {
      if (input.locked) {
        manifest.designSystemLocked = true;
      } else {
        const anotherDsLocked = manifest.artifacts.some(
          (a) => a.id !== artifactId && a.kind === 'design-system' && a.locked,
        );
        if (anotherDsLocked) {
          manifest.designSystemLocked = true;
        } else {
          delete manifest.designSystemLocked;
        }
      }
    }
    manifest.updatedAt = now;
    await writeManifest(manifest, homeDir);
    return { meta: updated, manifest };
  });
}

export async function getArtifactLocks(
  projectId: string,
  artifactId: string,
  homeDir?: string,
): Promise<ArtifactLocks> {
  assertSafeIdOrThrow(artifactId, 'artifactId');
  const manifest = await readManifestOrThrow(projectId, homeDir);
  const meta = manifest.artifacts.find((a) => a.id === artifactId);
  if (!meta) {
    throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
  }
  assertArtifactNotArchived(meta, 'access locks');
  return readArtifactLocks(projectId, artifactId, homeDir);
}

export async function upsertArtifactLocks(
  projectId: string,
  artifactId: string,
  input: ArtifactLocks,
  homeDir?: string,
): Promise<ArtifactLocks> {
  assertSafeIdOrThrow(artifactId, 'artifactId');
  return withProjectLock(projectId, homeDir, async () => {
    const manifest = await readManifestOrThrow(projectId, homeDir);
    const meta = manifest.artifacts.find((a) => a.id === artifactId);
    if (!meta) {
      throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
    }
    assertArtifactNotArchived(meta, 'modify locks');
    const normalized = normalizeArtifactLocks(input);
    await writeArtifactLocks(projectId, artifactId, normalized, homeDir);
    return normalized;
  });
}

export async function patchArtifactFrame(
  projectId: string,
  artifactId: string,
  frameId: string,
  input: PatchArtifactFrameInput,
  homeDir?: string,
): Promise<{
  meta: ArtifactMeta;
  frameId: string;
  created: boolean;
  editModeDefaults: Record<string, unknown> | null;
  manifest: ProjectManifest;
  preservedStyleOverridesCount: number;
  tailwindCompiled: boolean;
  tailwindCssPath: string | null;
}> {
  assertSafeIdOrThrow(artifactId, 'artifactId');
  const cleanFrameId = typeof frameId === 'string' ? frameId.trim() : '';
  if (!cleanFrameId) {
    throw new StoreError(400, 'Frame id is required.');
  }
  if (!input || typeof input.html !== 'string') {
    throw new StoreError(400, 'Frame html must be a string.');
  }

  return withProjectLock(projectId, homeDir, async () => {
    const manifest = await readManifestOrThrow(projectId, homeDir);
    const index = manifest.artifacts.findIndex((a) => a.id === artifactId);
    if (index < 0) {
      throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
    }
    const meta = manifest.artifacts[index]!;
    assertArtifactNotArchived(meta, 'edit frames');
    if (meta.locked) {
      throw new StoreError(
        423,
        `Artifact "${artifactId}" is locked by the user. Ask the user to unlock it in Antielement Design before editing.`,
      );
    }

    const locks = await readArtifactLocks(projectId, artifactId, homeDir);
    if (locks.frames.includes(cleanFrameId)) {
      throw new StoreError(
        423,
        `Frame "${cleanFrameId}" is locked by the user. Ask the user to unlock it in Antielement Design before editing.`,
      );
    }

    const htmlPath = getArtifactHtmlPath(projectId, artifactId, homeDir);
    let oldHtml: string;
    try {
      oldHtml = await fs.readFile(htmlPath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new StoreError(404, `Artifact HTML file for "${artifactId}" is missing.`);
      }
      throw error;
    }

    const patched = replaceOrAppendFrameInHtml(oldHtml, cleanFrameId, input);
    if (!patched) {
      throw new StoreError(
        404,
        `Frame "${cleanFrameId}" not found in artifact "${artifactId}". Pass createIfMissing: true to append it.`,
      );
    }

    let finalHtml = patched.html;
    let preservedStyleOverridesCount = 0;
    if (input.preserveStyleOverrides === true) {
      const merged = preserveStyleOverridesInHtml(oldHtml, finalHtml, {
        targetFrameId: cleanFrameId,
      });
      finalHtml = merged.html;
      preservedStyleOverridesCount = merged.preservedCount;
    }

    const frameElements = locks.elements.filter((el) => el.frameId === cleanFrameId);
    if (frameElements.length > 0) {
      const check = assertLocksPreserved(oldHtml, finalHtml, {
        frames: [],
        elements: frameElements,
      });
      if (!check.ok) {
        throw new StoreError(
          423,
          `Cannot update frame "${cleanFrameId}" in "${artifactId}": ${check.violations.join('; ')}. Ask the user to unlock in Antielement Design.`,
        );
      }
    }

    const effectiveWorkspaceDirs = await resolveEffectiveWorkspaceDirs(manifest);
    const trustedWorkspaceDirs = await filterTrustedWorkspaceDirs(effectiveWorkspaceDirs, homeDir);
    const [isPathAllowed, trustRules] = await Promise.all([
      createWorkspacePathTrustChecker(homeDir),
      getNormalizedWorkspaceTrustRules(homeDir),
    ]);
    const twResult = await compileAndInlineWorkspaceTailwind({
      html: finalHtml,
      workspacePaths: trustedWorkspaceDirs,
      tailwindCssPath: manifest.tailwindCssPath,
      compileTailwind: input.compileTailwind,
      isPathAllowed,
      trustRules,
      excludeFrameIds: locks.frames,
      lockedElements: locks.elements,
    });
    finalHtml = twResult.html;

    await writeFileAtomic(htmlPath, finalHtml);
    const now = new Date().toISOString();
    meta.updatedAt = now;
    manifest.updatedAt = now;
    await writeManifest(manifest, homeDir);

    let editModeDefaults: Record<string, unknown> | null = null;
    try {
      editModeDefaults = extractEditModeDefaults(finalHtml);
    } catch {
      editModeDefaults = null;
    }

    return {
      meta,
      frameId: cleanFrameId,
      created: patched.created,
      editModeDefaults,
      manifest,
      preservedStyleOverridesCount,
      tailwindCompiled: twResult.compiled,
      tailwindCssPath: twResult.cssEntryPath,
    };
  });
}

export async function getArtifactOutline(
  projectId: string,
  artifactId: string,
  options: { frameId?: string; dcId?: string; query?: string; maxDepth?: number } = {},
  homeDir?: string,
): Promise<ArtifactOutlineResponse> {
  assertSafeIdOrThrow(artifactId, 'artifactId');
  const manifest = await readManifestOrThrow(projectId, homeDir);
  const meta = manifest.artifacts.find((a) => a.id === artifactId);
  if (!meta) {
    throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
  }
  assertArtifactNotArchived(meta, 'inspect outline');

  const htmlPath = getArtifactHtmlPath(projectId, artifactId, homeDir);
  let html: string;
  try {
    html = await fs.readFile(htmlPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new StoreError(404, `Artifact HTML file for "${artifactId}" is missing.`);
    }
    throw error;
  }

  const locks = await readArtifactLocks(projectId, artifactId, homeDir);
  const inspected = inspectArtifactHtmlOutline(html, locks, options);
  const effectiveWorkspaceDirs = await resolveEffectiveWorkspaceDirs(manifest);
  const trustedWorkspaceDirs = await filterTrustedWorkspaceDirs(effectiveWorkspaceDirs, homeDir);
  const isPathAllowed = await createWorkspacePathTrustChecker(homeDir);
  const discoveredTw =
    trustedWorkspaceDirs.length > 0
      ? (
          await discoverWorkspaceTailwindAcrossDirs(
            trustedWorkspaceDirs,
            manifest.tailwindCssPath,
            isPathAllowed,
          ).catch(() => ({ discovered: null }))
        ).discovered
      : null;

  return {
    projectId,
    artifactId,
    title: meta.title,
    locked: Boolean(meta.locked),
    tailwindCompiled: inspected.tailwindCompiled,
    tailwindCssPath: discoveredTw?.cssEntryPath ?? manifest.tailwindCssPath ?? null,
    totalHtmlBytes: inspected.totalHtmlBytes,
    frames: inspected.frames,
    ...(inspected.element ? { element: inspected.element } : {}),
  };
}

export async function patchArtifactElement(
  projectId: string,
  artifactId: string,
  frameId: string,
  dcId: string,
  input: PatchArtifactElementInput,
  homeDir?: string,
): Promise<{
  meta: ArtifactMeta;
  frameId: string;
  dcId: string;
  mode: ElementPatchMode;
  manifest: ProjectManifest;
  preservedStyleOverridesCount: number;
  tailwindCompiled: boolean;
  tailwindCssPath: string | null;
}> {
  assertSafeIdOrThrow(artifactId, 'artifactId');
  const cleanFrameId = typeof frameId === 'string' ? frameId.trim() : '';
  const cleanDcId = typeof dcId === 'string' ? dcId.trim() : '';
  if (!cleanFrameId) {
    throw new StoreError(400, 'Frame id is required.');
  }
  if (!cleanDcId) {
    throw new StoreError(400, 'Element dcId is required.');
  }

  return withProjectLock(projectId, homeDir, async () => {
    const manifest = await readManifestOrThrow(projectId, homeDir);
    const index = manifest.artifacts.findIndex((a) => a.id === artifactId);
    if (index < 0) {
      throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
    }
    const meta = manifest.artifacts[index]!;
    assertArtifactNotArchived(meta, 'edit element');
    if (meta.locked || (meta.kind === 'design-system' && manifest.designSystemLocked)) {
      throw new StoreError(
        423,
        meta.kind === 'design-system' && manifest.designSystemLocked
          ? `Design System "${artifactId}" is locked at the project level. Ask the user to unlock it in Antielement Design before editing.`
          : `Artifact "${artifactId}" is locked by the user. Ask the user to unlock it in Antielement Design before editing.`,
      );
    }

    const locks = await readArtifactLocks(projectId, artifactId, homeDir);
    if (locks.frames.includes(cleanFrameId)) {
      throw new StoreError(
        423,
        `Frame "${cleanFrameId}" is locked by the user. Ask the user to unlock it in Antielement Design before editing.`,
      );
    }

    const htmlPath = getArtifactHtmlPath(projectId, artifactId, homeDir);
    let oldHtml: string;
    try {
      oldHtml = await fs.readFile(htmlPath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new StoreError(404, `Artifact HTML file for "${artifactId}" is missing.`);
      }
      throw error;
    }

    let patched: ReturnType<typeof patchElementInArtifactHtml>;
    try {
      patched = patchElementInArtifactHtml(oldHtml, cleanFrameId, cleanDcId, input);
    } catch (error) {
      if (error instanceof ElementPatchError) {
        throw new StoreError(error.statusCode, error.message);
      }
      throw error;
    }
    if (!patched) {
      throw new StoreError(
        404,
        `Element data-dc-id="${cleanDcId}" not found in frame "${cleanFrameId}" of artifact "${artifactId}".`,
      );
    }

    let finalHtml = patched.html;
    let preservedStyleOverridesCount = 0;
    if (input.preserveStyleOverrides !== false) {
      const merged = preserveStyleOverridesInHtml(oldHtml, finalHtml, {
        targetFrameId: cleanFrameId,
      });
      finalHtml = merged.html;
      preservedStyleOverridesCount = merged.preservedCount;
    }

    const frameElements = locks.elements.filter((el) => el.frameId === cleanFrameId);
    if (frameElements.length > 0) {
      const check = assertLocksPreserved(oldHtml, finalHtml, {
        frames: [],
        elements: frameElements,
      });
      if (!check.ok) {
        throw new StoreError(
          423,
          `Cannot patch element "${cleanDcId}" in frame "${cleanFrameId}": ${check.violations.join('; ')}. Ask the user to unlock in Antielement Design.`,
        );
      }
    }

    const effectiveWorkspaceDirs = await resolveEffectiveWorkspaceDirs(manifest);
    const trustedWorkspaceDirs = await filterTrustedWorkspaceDirs(effectiveWorkspaceDirs, homeDir);
    const [isPathAllowed, trustRules] = await Promise.all([
      createWorkspacePathTrustChecker(homeDir),
      getNormalizedWorkspaceTrustRules(homeDir),
    ]);
    const twResult = await compileAndInlineWorkspaceTailwind({
      html: finalHtml,
      workspacePaths: trustedWorkspaceDirs,
      tailwindCssPath: manifest.tailwindCssPath,
      compileTailwind: input.compileTailwind,
      isPathAllowed,
      trustRules,
      excludeFrameIds: locks.frames,
      lockedElements: locks.elements,
    });
    finalHtml = twResult.html;

    await writeFileAtomic(htmlPath, finalHtml);
    const now = new Date().toISOString();
    meta.updatedAt = now;
    manifest.updatedAt = now;
    await writeManifest(manifest, homeDir);

    return {
      meta,
      frameId: cleanFrameId,
      dcId: cleanDcId,
      mode: patched.mode,
      manifest,
      preservedStyleOverridesCount,
      tailwindCompiled: twResult.compiled,
      tailwindCssPath: twResult.cssEntryPath,
    };
  });
}

async function persistCapturedBundleToArtifact(options: {
  projectId: string;
  artifactId: string;
  bundle: CapturedPageBundle;
  title?: string;
  description?: string;
  frameId?: string;
  frameTitle?: string;
  frameNote?: string;
  createProposalFrame?: boolean;
  proposalFrameId?: string;
  proposalFrameTitle?: string;
  proposalFrameNote?: string;
  lockBaseline?: boolean;
  width: number;
  height: number;
  compileTailwind?: boolean;
  onConflict?: 'overwrite' | 'unique' | 'error';
  homeDir?: string;
}): Promise<{
  result: CaptureLivePageResult;
  locks: ArtifactLocks;
  manifest: ProjectManifest;
}> {
  const { projectId, bundle, homeDir } = options;
  const requestedArtifactId = options.artifactId;
  const onConflict = options.onConflict ?? 'overwrite';
  const baselineFrameId = options.frameId?.trim() || 'baseline';
  const createProposalFrame = options.createProposalFrame !== false;
  const proposalFrameId = options.proposalFrameId?.trim() || 'proposal';
  const lockBaseline = createProposalFrame && options.lockBaseline !== false;

  let fallbackPathTitle = 'Captured Page';
  try {
    fallbackPathTitle = new URL(bundle.payload.finalUrl).pathname || 'Captured Page';
  } catch {
    // ignore invalid URL
  }
  const pageTitle = bundle.payload.pageTitle || fallbackPathTitle;

  return withProjectLock(projectId, homeDir, async () => {
    const manifest = await readManifestOrThrow(projectId, homeDir);
    let artifactId = requestedArtifactId;
    let existingIndex = manifest.artifacts.findIndex((a) => a.id === artifactId);
    let existing = existingIndex >= 0 ? manifest.artifacts[existingIndex] : undefined;

    if (existing && onConflict === 'error') {
      throw new StoreError(
        409,
        `Artifact "${artifactId}" already exists in project "${projectId}".`,
      );
    }
    if (existing && onConflict === 'unique') {
      const usedIds = new Set(manifest.artifacts.map((a) => a.id));
      let suffix = 2;
      while (usedIds.has(`${requestedArtifactId}-${suffix}`)) {
        suffix += 1;
      }
      artifactId = `${requestedArtifactId}-${suffix}`;
      existingIndex = -1;
      existing = undefined;
    }

    if (existing?.archived) {
      assertArtifactNotArchived(existing, 'capture into');
    }
    if (
      existing &&
      (existing.locked || (existing.kind === 'design-system' && manifest.designSystemLocked))
    ) {
      throw new StoreError(
        423,
        existing.kind === 'design-system' && manifest.designSystemLocked
          ? `Design System "${artifactId}" is locked at the project level. Ask the user to unlock it in Antielement Design before editing.`
          : `Artifact "${artifactId}" is locked by the user. Ask the user to unlock it in Antielement Design before editing.`,
      );
    }

    const artifactTitle = options.title?.trim() || existing?.title || pageTitle;
    const baselineFrameTitle = options.frameTitle?.trim() || `${pageTitle} · 现状基线`;
    const baselineFrameNote = options.frameNote?.trim() || `Captured from ${bundle.payload.finalUrl}`;
    const proposalFrameTitle = options.proposalFrameTitle?.trim() || `${pageTitle} · 局部改版`;
    const proposalFrameNote =
      options.proposalFrameNote?.trim() || 'Editable 1:1 clone — modify target data-dc-id slots';

    const rawHtml = buildCapturedArtifactHtml({
      bundle,
      artifactTitle,
      baselineFrameId,
      baselineFrameTitle,
      baselineFrameNote,
      createProposalFrame,
      proposalFrameId,
      proposalFrameTitle,
      proposalFrameNote,
      width: options.width,
      height: options.height,
    });

    const effectiveWorkspaceDirs = await resolveEffectiveWorkspaceDirs(manifest);
    const trustedWorkspaceDirs = await filterTrustedWorkspaceDirs(effectiveWorkspaceDirs, homeDir);
    const [isPathAllowed, trustRules] = await Promise.all([
      createWorkspacePathTrustChecker(homeDir),
      getNormalizedWorkspaceTrustRules(homeDir),
    ]);
    const twResult = await compileAndInlineWorkspaceTailwind({
      html: rawHtml,
      workspacePaths: trustedWorkspaceDirs,
      tailwindCssPath: manifest.tailwindCssPath,
      compileTailwind: options.compileTailwind ?? true,
      isPathAllowed,
      trustRules,
      excludeFrameIds: createProposalFrame && lockBaseline ? [baselineFrameId] : [],
      lockedElements: [],
    });
    let finalHtml = twResult.html;
    const untrustedTwWarning =
      effectiveWorkspaceDirs.length > 0 &&
      trustedWorkspaceDirs.length === 0 &&
      options.compileTailwind !== false
        ? [
            'Workspace Tailwind compilation skipped: authorize this repository in Antielement Design (··· → Linked repos) to compile workspace Tailwind CSS.',
          ]
        : [];
    const warnings = [
      ...bundle.warnings,
      ...untrustedTwWarning,
      ...(twResult.warning ? [twResult.warning] : []),
    ];

    const existingLocks = existing
      ? await readArtifactLocks(projectId, artifactId, homeDir)
      : { frames: [], elements: [] };

    // When overwriting an existing artifact, reject whole-artifact capture replacement whenever
    // ANY frame or element is locked (a full capture replaces shared <head> stylesheets and
    // sibling frames, which would alter locked regions or overwrite edited proposals).
    if (existing) {
      if (existingLocks.frames.length > 0 || existingLocks.elements.length > 0) {
        throw new StoreError(
          423,
          `Cannot overwrite artifact "${artifactId}" because it contains locked frames or elements (${existingLocks.frames.length} locked frame(s), ${existingLocks.elements.length} locked element(s)). Ask the user to unlock in Antielement Design or capture with onConflict: "unique" / a new artifact ID.`,
        );
      }
      const oldHtml = await fs
        .readFile(getArtifactHtmlPath(projectId, artifactId, homeDir), 'utf8')
        .catch(() => '');
      if (oldHtml) {
        finalHtml = preserveStyleOverridesInHtml(oldHtml, finalHtml).html;
      }
    }

    // Ensure the assembled dual-frame HTML always remains safely saveable by Desktop
    const MAX_CAPTURED_HTML_BYTES = 20 * 1024 * 1024;
    if (Buffer.byteLength(finalHtml, 'utf8') > MAX_CAPTURED_HTML_BYTES) {
      throw new StoreError(
        400,
        `Captured canvas HTML (${Math.round(Buffer.byteLength(finalHtml, 'utf8') / (1024 * 1024))} MiB) exceeds the 20 MiB saveable artifact limit. Capture a narrower CSS selector or disable createProposalFrame.`,
      );
    }

    const now = new Date().toISOString();
    const meta: ArtifactMeta = {
      id: artifactId,
      title: artifactTitle,
      kind: existing?.kind ?? 'design',
      ...(existing?.pinned !== undefined ? { pinned: existing.pinned } : {}),
      ...(existing?.designSystemId ? { designSystemId: existing.designSystemId } : {}),
      ...(existing?.designSystemVersion !== undefined
        ? { designSystemVersion: existing.designSystemVersion }
        : {}),
      ...(options.description?.trim()
        ? { description: options.description.trim() }
        : existing?.description
          ? { description: existing.description }
          : { description: `Live capture from ${bundle.payload.finalUrl}` }),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    const artifactDir = getArtifactDir(projectId, artifactId, homeDir);
    await fs.mkdir(artifactDir, { recursive: true });
    await writeFileAtomic(getArtifactHtmlPath(projectId, artifactId, homeDir), finalHtml);

    const commentsPath = getArtifactCommentsPath(projectId, artifactId, homeDir);
    try {
      await fs.access(commentsPath);
    } catch {
      await writeArtifactComments(projectId, artifactId, [], homeDir);
    }

    const nextLocks: ArtifactLocks = {
      frames: lockBaseline
        ? Array.from(new Set([...existingLocks.frames, baselineFrameId]))
        : existingLocks.frames,
      elements: existingLocks.elements,
    };
    if (lockBaseline) {
      await writeFileAtomic(
        getArtifactLocksPath(projectId, artifactId, homeDir),
        JSON.stringify(nextLocks, null, 2) + '\n',
      );
    }

    if (existingIndex >= 0) {
      manifest.artifacts[existingIndex] = meta;
    } else {
      manifest.artifacts.push(meta);
    }
    manifest.updatedAt = now;
    await writeManifest(manifest, homeDir);

    const inspected = inspectArtifactHtmlOutline(finalHtml, nextLocks, {
      frameId: createProposalFrame ? proposalFrameId : baselineFrameId,
      maxDepth: 3,
    });

    const outline: ArtifactOutlineResponse = {
      projectId,
      artifactId,
      title: meta.title,
      locked: Boolean(meta.locked),
      tailwindCompiled: inspected.tailwindCompiled,
      tailwindCssPath: twResult.cssEntryPath ?? manifest.tailwindCssPath ?? null,
      totalHtmlBytes: inspected.totalHtmlBytes,
      frames: inspected.frames,
    };

    return {
      result: {
        projectId,
        artifactId,
        meta,
        capturedUrl: bundle.payload.finalUrl,
        pageTitle,
        baselineFrameId,
        ...(createProposalFrame ? { proposalFrameId } : {}),
        baselineLocked: lockBaseline,
        tailwindCompiled: twResult.compiled,
        tailwindCssPath: twResult.cssEntryPath,
        ...(bundle.mockedRequestCount > 0 ? { mockedRequestCount: bundle.mockedRequestCount } : {}),
        ...(bundle.networkDiagnostics ? { networkDiagnostics: bundle.networkDiagnostics } : {}),
        warnings,
        outline,
      },
      locks: nextLocks,
      manifest,
    };
  });
}

export async function captureLivePageIntoArtifact(
  projectId: string,
  artifactId: string,
  input: CaptureLivePageInput,
  homeDir?: string,
): Promise<{
  result: CaptureLivePageResult;
  locks: ArtifactLocks | null;
  manifest: ProjectManifest | null;
}> {
  assertSafeIdOrThrow(artifactId, 'artifactId');

  // Preflight check before launching headless browser — honor onConflict strategy
  const onConflict = input.onConflict ?? 'overwrite';
  const preManifest = await readManifestOrThrow(projectId, homeDir);
  const preExisting = preManifest.artifacts.find((a) => a.id === artifactId);
  if (preExisting && onConflict === 'error') {
    throw new StoreError(
      409,
      `Artifact "${artifactId}" already exists in project "${projectId}".`,
    );
  }
  if (preExisting && onConflict === 'overwrite') {
    if (preExisting.archived) {
      assertArtifactNotArchived(preExisting, 'capture into');
    }
    if (
      preExisting.locked ||
      (preExisting.kind === 'design-system' && preManifest.designSystemLocked)
    ) {
      throw new StoreError(
        423,
        `Artifact "${artifactId}" is locked by the user. Ask the user to unlock it in Antielement Design before capturing into it.`,
      );
    }
    const preLocks = await readArtifactLocks(projectId, artifactId, homeDir);
    if (preLocks.frames.length > 0 || preLocks.elements.length > 0) {
      throw new StoreError(
        423,
        `Artifact "${artifactId}" contains locked frames or elements. Ask the user to unlock them in Antielement Design or capture into a new artifact ID.`,
      );
    }
  }

  const width = Math.max(320, Math.min(3840, Math.round(input.width ?? 1440)));
  const height = Math.max(
    400,
    Math.min(4000, Math.round(input.height ?? (width <= 480 ? 844 : 900))),
  );
  const bundle = await captureLivePageBundle({ ...input, width, height });

  if (input.allowAuthPage !== true) {
    const authCheck = detectAuthWall(input.url, bundle.payload);
    if (authCheck.isAuthWall) {
      return {
        result: {
          projectId,
          artifactId,
          authRequired: true,
          authReason: authCheck.reason,
          requestedUrl: input.url,
          capturedUrl: bundle.payload.finalUrl,
          pageTitle: bundle.payload.pageTitle || 'Authentication Required',
          ...(bundle.mockedRequestCount > 0 ? { mockedRequestCount: bundle.mockedRequestCount } : {}),
          ...(bundle.networkDiagnostics ? { networkDiagnostics: bundle.networkDiagnostics } : {}),
          warnings: bundle.warnings,
        },
        locks: null,
        manifest: null,
      };
    }
  }

  return persistCapturedBundleToArtifact({
    projectId,
    artifactId,
    bundle,
    title: input.title,
    description: input.description,
    frameId: input.frameId,
    frameTitle: input.frameTitle,
    frameNote: input.frameNote,
    createProposalFrame: input.createProposalFrame,
    proposalFrameId: input.proposalFrameId,
    proposalFrameTitle: input.proposalFrameTitle,
    proposalFrameNote: input.proposalFrameNote,
    lockBaseline: input.lockBaseline,
    width,
    height,
    compileTailwind: input.compileTailwind,
    onConflict: input.onConflict,
    homeDir,
  });
}

export async function captureSnapshotIntoArtifact(
  projectId: string,
  artifactId: string,
  input: CaptureSnapshotInput,
  homeDir?: string,
): Promise<{
  result: CaptureLivePageResult;
  locks: ArtifactLocks;
  manifest: ProjectManifest;
}> {
  assertSafeIdOrThrow(artifactId, 'artifactId');
  const bundle = await processCapturedSnapshot(input.snapshot);
  const width = Math.max(
    320,
    Math.min(3840, Math.round(input.width ?? bundle.payload.viewportWidth ?? 1440)),
  );
  const height = Math.max(
    400,
    Math.min(
      4000,
      Math.round(input.height ?? bundle.payload.viewportHeight ?? (width <= 480 ? 844 : 900)),
    ),
  );

  return persistCapturedBundleToArtifact({
    projectId,
    artifactId,
    bundle,
    title: input.title,
    description: input.description,
    frameId: input.frameId,
    frameTitle: input.frameTitle,
    frameNote: input.frameNote,
    createProposalFrame: input.createProposalFrame,
    proposalFrameId: input.proposalFrameId,
    proposalFrameTitle: input.proposalFrameTitle,
    proposalFrameNote: input.proposalFrameNote,
    lockBaseline: input.lockBaseline,
    width,
    height,
    compileTailwind: input.compileTailwind,
    onConflict: input.onConflict ?? 'unique',
    homeDir,
  });
}

export async function patchArtifactEditMode(
  projectId: string,
  artifactId: string,
  edits: Record<string, unknown>,
  homeDir?: string,
): Promise<{ merged: Record<string, unknown>; updatedAt: string }> {
  assertSafeIdOrThrow(artifactId, 'artifactId');

  return withProjectLock(projectId, homeDir, async () => {
    const manifest = await readManifestOrThrow(projectId, homeDir);
    const meta = manifest.artifacts.find((a) => a.id === artifactId);
    if (!meta) {
      throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
    }
    assertArtifactNotArchived(meta, 'edit tweaks');
    if (meta.locked) {
      throw new StoreError(
        423,
        `Artifact "${artifactId}" is locked by the user. Ask the user to unlock it in Antielement Design before editing.`,
      );
    }

    const htmlPath = getArtifactHtmlPath(projectId, artifactId, homeDir);
    let html: string;
    try {
      html = await fs.readFile(htmlPath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new StoreError(404, `Artifact HTML file for "${artifactId}" is missing.`);
      }
      throw error;
    }

    let patched: { html: string; merged: Record<string, unknown> };
    try {
      patched = patchEditModeDefaults(html, edits);
    } catch (error) {
      throw new StoreError(400, error instanceof Error ? error.message : 'Invalid EDITMODE patch.');
    }

    await writeFileAtomic(htmlPath, patched.html);
    const now = new Date().toISOString();
    meta.updatedAt = now;
    manifest.updatedAt = now;
    await writeManifest(manifest, homeDir);

    return { merged: patched.merged, updatedAt: now };
  });
}

export async function archiveArtifact(
  projectId: string,
  artifactId: string,
  homeDir?: string,
): Promise<ArchiveArtifactResult & { manifest: ProjectManifest }> {
  assertSafeIdOrThrow(artifactId, 'artifactId');

  return withProjectLock(projectId, homeDir, async () => {
    const manifest = await readManifestOrThrow(projectId, homeDir);
    const index = manifest.artifacts.findIndex((a) => a.id === artifactId);
    if (index < 0) {
      throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
    }
    const existing = manifest.artifacts[index]!;
    if (existing.locked) {
      throw new StoreError(
        423,
        `Artifact "${artifactId}" is locked. Unlock it before archiving.`,
      );
    }

    const archivePath = getArtifactArchivePath(projectId, artifactId, homeDir);
    if (existing.archived) {
      const stat = await fs.stat(archivePath).catch(() => null);
      if (!stat || !stat.isFile()) {
        throw new StoreError(
          404,
          `Archive file for artifact "${artifactId}" is missing on disk.`,
        );
      }
      const originalBytes = existing.archiveOriginalBytes ?? stat.size;
      const compressedBytes = existing.archiveCompressedBytes ?? stat.size;
      return {
        meta: existing,
        manifest,
        originalBytes,
        compressedBytes,
        savedBytes: Math.max(0, originalBytes - compressedBytes),
      };
    }

    const artifactDir = getArtifactDir(projectId, artifactId, homeDir);
    const dirStat = await fs.stat(artifactDir).catch(() => null);
    if (!dirStat || !dirStat.isDirectory()) {
      throw new StoreError(404, `Artifact directory for "${artifactId}" is missing.`);
    }

    const { entries, originalBytes } = await collectArtifactFilesForArchive(artifactDir);
    const zipped = zipSync(entries);
    const zipBuffer = Buffer.from(zipped.buffer, zipped.byteOffset, zipped.byteLength);
    const compressedBytes = zipBuffer.byteLength;

    await fs.mkdir(getProjectArchivesDir(projectId, homeDir), { recursive: true });
    await writeBufferAtomic(archivePath, zipBuffer);

    const now = new Date().toISOString();
    const updated: ArtifactMeta = {
      ...existing,
      archived: true,
      archivedAt: now,
      archiveOriginalBytes: originalBytes,
      archiveCompressedBytes: compressedBytes,
    };

    manifest.artifacts[index] = updated;
    manifest.updatedAt = now;
    await writeManifest(manifest, homeDir);

    await fs.rm(artifactDir, { recursive: true, force: true });
    await pruneArtifactThumbnailCache(projectId, artifactId, homeDir);

    return {
      meta: updated,
      manifest,
      originalBytes,
      compressedBytes,
      savedBytes: Math.max(0, originalBytes - compressedBytes),
    };
  });
}

export async function unarchiveArtifact(
  projectId: string,
  artifactId: string,
  homeDir?: string,
): Promise<{ meta: ArtifactMeta; manifest: ProjectManifest }> {
  assertSafeIdOrThrow(artifactId, 'artifactId');

  return withProjectLock(projectId, homeDir, async () => {
    const manifest = await readManifestOrThrow(projectId, homeDir);
    const index = manifest.artifacts.findIndex((a) => a.id === artifactId);
    if (index < 0) {
      throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
    }
    const existing = manifest.artifacts[index]!;
    if (!existing.archived) {
      return { meta: existing, manifest };
    }

    const archivePath = getArtifactArchivePath(projectId, artifactId, homeDir);
    let zipBuf: Buffer;
    try {
      zipBuf = await fs.readFile(archivePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new StoreError(
          404,
          `Archive file for artifact "${artifactId}" is missing on disk.`,
        );
      }
      throw error;
    }

    let extracted: Record<string, Uint8Array>;
    try {
      extracted = unzipSync(new Uint8Array(zipBuf.buffer, zipBuf.byteOffset, zipBuf.byteLength));
    } catch (error) {
      throw new StoreError(
        400,
        `Failed to decompress archive for "${artifactId}": ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    const fileEntries: Array<{ relPath: string; data: Uint8Array }> = [];
    let totalBytes = 0;
    for (const [rawName, data] of Object.entries(extracted)) {
      if (!rawName || rawName.endsWith('/')) {
        continue;
      }
      const safeRel = normalizeSafeRelPath(rawName);
      totalBytes += data.byteLength;
      if (fileEntries.length >= MAX_ARCHIVE_FILES) {
        throw new StoreError(400, `Archive exceeds ${MAX_ARCHIVE_FILES} file limit.`);
      }
      if (totalBytes > MAX_ARCHIVE_RESTORE_BYTES) {
        throw new StoreError(400, 'Archive exceeds maximum uncompressed size limit.');
      }
      fileEntries.push({ relPath: safeRel, data });
    }

    const artifactsRoot = getProjectArtifactsDir(projectId, homeDir);
    const artifactDir = getArtifactDir(projectId, artifactId, homeDir);
    const tempRestoreDir = path.join(
      artifactsRoot,
      `.restore-${artifactId}-${process.pid}-${crypto.randomUUID().slice(0, 8)}`,
    );

    await fs.mkdir(tempRestoreDir, { recursive: true });
    try {
      for (const item of fileEntries) {
        const destPath = path.join(tempRestoreDir, ...item.relPath.split('/'));
        await fs.mkdir(path.dirname(destPath), { recursive: true });
        await fs.writeFile(destPath, item.data);
      }
      await fs.rm(artifactDir, { recursive: true, force: true });
      await fs.rename(tempRestoreDir, artifactDir);
    } catch (error) {
      await fs.rm(tempRestoreDir, { recursive: true, force: true }).catch(() => {});
      throw error;
    }

    const now = new Date().toISOString();
    const updated: ArtifactMeta = { ...existing };
    delete updated.archived;
    delete updated.archivedAt;
    delete updated.archiveOriginalBytes;
    delete updated.archiveCompressedBytes;

    manifest.artifacts[index] = updated;
    manifest.updatedAt = now;
    await writeManifest(manifest, homeDir);
    await fs.rm(archivePath, { force: true }).catch(() => {});

    return { meta: updated, manifest };
  });
}

export async function deleteArtifact(
  projectId: string,
  artifactId: string,
  homeDir?: string,
): Promise<ProjectManifest> {
  assertSafeIdOrThrow(artifactId, 'artifactId');

  return withProjectLock(projectId, homeDir, async () => {
    const manifest = await readManifestOrThrow(projectId, homeDir);
    const target = manifest.artifacts.find((a) => a.id === artifactId);
    if (!target) {
      throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
    }
    if (target.locked) {
      throw new StoreError(
        423,
        `Artifact "${artifactId}" is locked. Unlock it before deleting.`,
      );
    }
    const nextArtifacts = manifest.artifacts.filter((a) => a.id !== artifactId);

    manifest.artifacts = nextArtifacts;
    manifest.updatedAt = new Date().toISOString();
    await writeManifest(manifest, homeDir);
    await fs.rm(getArtifactDir(projectId, artifactId, homeDir), { recursive: true, force: true });
    await fs.rm(getArtifactArchivePath(projectId, artifactId, homeDir), { force: true });
    await pruneArtifactThumbnailCache(projectId, artifactId, homeDir);

    return manifest;
  });
}

export async function listComments(
  projectId: string,
  artifactId: string,
  filter?: { frameId?: string; status?: 'open' | 'resolved' },
  homeDir?: string,
): Promise<CommentItem[]> {
  assertSafeIdOrThrow(artifactId, 'artifactId');
  const manifest = await readManifestOrThrow(projectId, homeDir);
  const meta = manifest.artifacts.find((a) => a.id === artifactId);
  if (!meta) {
    throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
  }
  assertArtifactNotArchived(meta, 'access comments');

  const comments = await readArtifactComments(projectId, artifactId, homeDir);
  return comments.filter((comment) => {
    if (filter?.frameId && comment.anchor.frameId !== filter.frameId) {
      return false;
    }
    if (filter?.status && comment.status !== filter.status) {
      return false;
    }
    return true;
  });
}

export async function createComment(
  projectId: string,
  artifactId: string,
  input: CreateCommentInput,
  homeDir?: string,
): Promise<{ comment: CommentItem; comments: CommentItem[] }> {
  assertSafeIdOrThrow(artifactId, 'artifactId');
  if (typeof input.body !== 'string' || input.body.trim().length === 0) {
    throw new StoreError(400, 'Comment body cannot be empty.');
  }
  if (
    !input.anchor ||
    typeof input.anchor.xRatio !== 'number' ||
    !Number.isFinite(input.anchor.xRatio) ||
    typeof input.anchor.yRatio !== 'number' ||
    !Number.isFinite(input.anchor.yRatio)
  ) {
    throw new StoreError(400, 'Comment anchor must include finite xRatio and yRatio.');
  }

  return withProjectLock(projectId, homeDir, async () => {
    const manifest = await readManifestOrThrow(projectId, homeDir);
    const meta = manifest.artifacts.find((a) => a.id === artifactId);
    if (!meta) {
      throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
    }
    assertArtifactNotArchived(meta, 'add comments');
    if (meta.locked) {
      throw new StoreError(423, 'Artifact is locked. Unlock it to add comments.');
    }
    const locks = await readArtifactLocks(projectId, artifactId, homeDir);
    const anchorFrame = input.anchor.frameId?.trim();
    if (anchorFrame && locks.frames.includes(anchorFrame)) {
      throw new StoreError(
        423,
        `Frame "${anchorFrame}" is locked. Unlock it to add comments.`,
      );
    }
    if (anchorFrame) {
      const matchedLockedEl = locks.elements.find(
        (le) =>
          le.frameId === anchorFrame &&
          ((le.dcId && input.anchor.dcId && le.dcId === input.anchor.dcId) ||
            (le.selector && input.anchor.selector && le.selector === input.anchor.selector)),
      );
      if (matchedLockedEl) {
        throw new StoreError(
          423,
          `Element "${matchedLockedEl.label ?? matchedLockedEl.selector}" is locked. Unlock it to add comments.`,
        );
      }
    }

    const comments = await readArtifactComments(projectId, artifactId, homeDir);
    const now = new Date().toISOString();
    const comment: CommentItem = {
      id: `cmt_${crypto.randomUUID().slice(0, 8)}`,
      artifactId,
      anchor: {
        ...(input.anchor.frameId ? { frameId: input.anchor.frameId } : {}),
        ...(input.anchor.dcId ? { dcId: input.anchor.dcId } : {}),
        ...(input.anchor.selector ? { selector: input.anchor.selector } : {}),
        xRatio: input.anchor.xRatio,
        yRatio: input.anchor.yRatio,
      },
      body: input.body.trim(),
      status: 'open',
      createdAt: now,
      updatedAt: now,
    };

    comments.push(comment);
    await writeArtifactComments(projectId, artifactId, comments, homeDir);
    return { comment, comments };
  });
}

export async function updateComment(
  projectId: string,
  artifactId: string,
  commentId: string,
  input: UpdateCommentInput,
  homeDir?: string,
): Promise<{ comment: CommentItem; comments: CommentItem[] }> {
  assertSafeIdOrThrow(artifactId, 'artifactId');
  assertSafeIdOrThrow(commentId, 'commentId');

  return withProjectLock(projectId, homeDir, async () => {
    const manifest = await readManifestOrThrow(projectId, homeDir);
    const meta = manifest.artifacts.find((a) => a.id === artifactId);
    if (!meta) {
      throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
    }
    assertArtifactNotArchived(meta, 'update comments');

    const comments = await readArtifactComments(projectId, artifactId, homeDir);
    const target = comments.find((c) => c.id === commentId);
    if (!target) {
      throw new StoreError(
        404,
        `Comment "${commentId}" not found in artifact "${artifactId}".`,
      );
    }

    if (input.status !== undefined) {
      if (input.status !== 'open' && input.status !== 'resolved') {
        throw new StoreError(400, 'Comment status must be "open" or "resolved".');
      }
      target.status = input.status;
    }

    if (input.body !== undefined) {
      if (typeof input.body !== 'string' || input.body.trim().length === 0) {
        throw new StoreError(400, 'Comment body cannot be empty.');
      }
      target.body = input.body.trim();
    }

    target.updatedAt = new Date().toISOString();
    await writeArtifactComments(projectId, artifactId, comments, homeDir);
    return { comment: target, comments };
  });
}

export async function deleteComment(
  projectId: string,
  artifactId: string,
  commentId: string,
  homeDir?: string,
): Promise<CommentItem[]> {
  assertSafeIdOrThrow(artifactId, 'artifactId');
  assertSafeIdOrThrow(commentId, 'commentId');

  return withProjectLock(projectId, homeDir, async () => {
    const manifest = await readManifestOrThrow(projectId, homeDir);
    const meta = manifest.artifacts.find((a) => a.id === artifactId);
    if (!meta) {
      throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
    }
    assertArtifactNotArchived(meta, 'delete comments');

    const comments = await readArtifactComments(projectId, artifactId, homeDir);
    const next = comments.filter((c) => c.id !== commentId);
    if (next.length === comments.length) {
      throw new StoreError(
        404,
        `Comment "${commentId}" not found in artifact "${artifactId}".`,
      );
    }
    await writeArtifactComments(projectId, artifactId, next, homeDir);
    return next;
  });
}

export async function getProjectDesignSystemPackage(
  projectId: string,
  homeDir?: string,
): Promise<ArtifactDesignSystemResponse> {
  const manifest = await readManifestOrThrow(projectId, homeDir);
  const projectDesignMd = await getDesignSystem(projectId, homeDir);
  const pkg = await readDesignSystemPackage(getProjectDesignSystemDir(projectId, homeDir));
  return {
    isLegacy: pkg === null,
    locked: isProjectDesignSystemLocked(manifest),
    package: pkg,
    projectDesignMd,
  };
}

export async function getArtifactDesignSystem(
  projectId: string,
  artifactId: string,
  homeDir?: string,
): Promise<ArtifactDesignSystemResponse> {
  assertSafeIdOrThrow(artifactId, 'artifactId');
  const manifest = await readManifestOrThrow(projectId, homeDir);
  const meta = manifest.artifacts.find((a) => a.id === artifactId);
  if (!meta) {
    throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
  }
  assertArtifactNotArchived(meta, 'access design system');

  const locked = Boolean(meta.locked || manifest.designSystemLocked);
  const projectDesignMd = await getDesignSystem(projectId, homeDir);
  const artifactPkg = await readDesignSystemPackage(
    getArtifactDesignSystemDir(projectId, artifactId, homeDir),
  );
  if (artifactPkg) {
    return {
      isLegacy: false,
      locked,
      package: artifactPkg,
      projectDesignMd,
    };
  }

  if (meta.designSystemVersion === 2) {
    const projPkg = await readDesignSystemPackage(getProjectDesignSystemDir(projectId, homeDir));
    if (projPkg) {
      return {
        isLegacy: false,
        locked,
        package: projPkg,
        projectDesignMd,
      };
    }
  }

  return {
    isLegacy: true,
    locked,
    package: null,
    projectDesignMd,
  };
}

export async function readDesignSystemFile(
  projectId: string,
  relPath: string,
  artifactId?: string,
  homeDir?: string,
): Promise<DesignSystemFilePayload> {
  const safeRel = normalizeSafeRelPath(relPath);
  if (safeRel === DS_PACKAGE_INDEX_FILE) {
    throw new StoreError(400, 'Internal package index file cannot be read directly.');
  }
  await readManifestOrThrow(projectId, homeDir);

  const searchRoots: string[] = [];
  if (artifactId) {
    assertSafeIdOrThrow(artifactId, 'artifactId');
    searchRoots.push(getArtifactDesignSystemDir(projectId, artifactId, homeDir));
  }
  searchRoots.push(getProjectDesignSystemDir(projectId, homeDir));

  for (const rootDir of searchRoots) {
    const resolvedRoot = path.resolve(rootDir);
    const candidate = path.resolve(resolvedRoot, ...safeRel.split('/'));
    if (candidate !== resolvedRoot && !candidate.startsWith(resolvedRoot + path.sep)) {
      throw new StoreError(400, `Unsafe design system file path "${relPath}".`);
    }
    try {
      const stat = await fs.stat(candidate);
      if (!stat.isFile()) {
        continue;
      }
      const buf = await fs.readFile(candidate);
      const ext = path.posix.extname(safeRel).toLowerCase();
      const mimeType = DS_FILE_MIME_BY_EXT[ext] ?? 'application/octet-stream';
      const isText =
        ext === '.md' ||
        ext === '.json' ||
        ext === '.css' ||
        ext === '.js' ||
        ext === '.mjs' ||
        ext === '.ts' ||
        ext === '.tsx' ||
        ext === '.html' ||
        ext === '.htm' ||
        ext === '.svg' ||
        ext === '.txt';
      return {
        path: safeRel,
        content: isText ? buf.toString('utf8') : buf.toString('base64'),
        encoding: isText ? 'utf8' : 'base64',
        mimeType,
        size: buf.byteLength,
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        continue;
      }
      throw error;
    }
  }

  throw new StoreError(404, `Design system file "${safeRel}" not found.`);
}

const MAX_FONT_FILE_BYTES = 8 * 1024 * 1024;
const ALLOWED_FONT_EXTS = new Set(['.woff2', '.woff', '.ttf', '.otf']);

async function resolveInputFonts(
  fontsInput: DesignSystemFontInput[] | undefined,
): Promise<{ fontBuffers: Map<string, Buffer>; typeFonts: DesignSystemTypeFont[] }> {
  const fontBuffers = new Map<string, Buffer>();
  const typeFonts: DesignSystemTypeFont[] = [];
  if (!fontsInput || fontsInput.length === 0) {
    return { fontBuffers, typeFonts };
  }

  for (const entry of fontsInput) {
    if (!entry?.family?.trim()) continue;
    let buf: Buffer | null = null;
    let fileBasename = entry.file ? path.posix.basename(entry.file.replace(/\\/g, '/')) : '';

    if (entry.sourcePath?.trim()) {
      const srcPath = path.resolve(entry.sourcePath.trim());
      const ext = path.extname(srcPath).toLowerCase();
      if (!ALLOWED_FONT_EXTS.has(ext)) {
        throw new StoreError(400, `Unsupported font extension "${ext}" in "${entry.sourcePath}".`);
      }
      const stat = await fs.stat(srcPath).catch(() => null);
      if (!stat || !stat.isFile()) {
        throw new StoreError(400, `Font file "${entry.sourcePath}" not found.`);
      }
      if (stat.size > MAX_FONT_FILE_BYTES) {
        throw new StoreError(400, `Font file "${entry.sourcePath}" exceeds 8MB limit.`);
      }
      buf = await fs.readFile(srcPath);
      if (!fileBasename) {
        fileBasename = path.basename(srcPath);
      }
    } else if (entry.contentBase64?.trim()) {
      const raw = entry.contentBase64.replace(/^data:[^;]+;base64,/i, '').trim();
      buf = Buffer.from(raw, 'base64');
      if (buf.byteLength > MAX_FONT_FILE_BYTES) {
        throw new StoreError(400, `Font payload for "${entry.family}" exceeds 8MB limit.`);
      }
      if (!fileBasename) {
        fileBasename = `${sanitizeDesignSystemSlug(entry.family)}.woff2`;
      }
    }

    let relPath: string | undefined;
    if (buf && fileBasename) {
      const ext = path.posix.extname(fileBasename).toLowerCase() || '.woff2';
      const safeBase =
        path.posix.basename(fileBasename, ext).replace(/[^a-zA-Z0-9._-]+/g, '-') || 'font';
      relPath = normalizeSafeRelPath(`fonts/${safeBase}${ext}`);
      fontBuffers.set(relPath, buf);
    } else if (entry.file?.trim()) {
      relPath = normalizeSafeRelPath(entry.file.trim());
    }

    typeFonts.push({
      family: entry.family.trim(),
      ...(relPath ? { file: relPath } : {}),
      ...(entry.weight ? { weight: entry.weight } : {}),
      ...(entry.style ? { style: entry.style } : {}),
      ...(entry.unicodeRange ? { unicodeRange: entry.unicodeRange } : {}),
    });
  }

  return { fontBuffers, typeFonts };
}

async function readDesignSystemDirFiles(dir: string): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>();
  async function walk(curr: string, rel: string): Promise<void> {
    const entries = await fs.readdir(curr, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === DS_PACKAGE_INDEX_FILE || entry.name === '.DS_Store') continue;
      const abs = path.join(curr, entry.name);
      const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await walk(abs, nextRel);
      } else if (entry.isFile()) {
        files.set(nextRel, await fs.readFile(abs));
      }
    }
  }
  await walk(dir, '');
  return files;
}

export async function upsertDesignSystemPackage(
  projectId: string,
  input: UpsertDesignSystemPackageInput,
  homeDir?: string,
): Promise<UpsertDesignSystemPackageResult> {
  if (!input || typeof input !== 'object' || !input.tokens || typeof input.tokens !== 'object') {
    throw new StoreError(400, 'Design system package must include a valid "tokens" object.');
  }

  const { fontBuffers, typeFonts } = await resolveInputFonts(input.fonts);
  const existingFonts = input.tokens.type?.fonts ?? [];
  const mergedFonts =
    typeFonts.length > 0
      ? [
          ...existingFonts.filter(
            (ef) => !typeFonts.some((tf) => tf.file && ef.file === tf.file),
          ),
          ...typeFonts,
        ]
      : existingFonts;

  const nextInput: UpsertDesignSystemPackageInput =
    mergedFonts.length > 0
      ? {
          ...input,
          tokens: {
            ...input.tokens,
            type: {
              ...(input.tokens.type ?? {}),
              fonts: mergedFonts,
            },
          },
        }
      : input;

  const built = buildFromPackageInput(nextInput, fontBuffers);
  const syncToProject = input.syncToProject !== false;
  const generateArtifact = input.generateArtifact !== false;

  return withProjectLock(projectId, homeDir, async () => {
    const manifest = await readManifestOrThrow(projectId, homeDir);
    if (syncToProject && isProjectDesignSystemLocked(manifest)) {
      throw new StoreError(
        423,
        'Design System is locked by the user. Ask the user to unlock it in Antielement Design before updating.',
      );
    }

    const targetArtifactId = generateArtifact
      ? input.artifactId?.trim()
        ? sanitizeDesignSystemSlug(input.artifactId)
        : sanitizeDesignSystemSlug(`${built.pkg.title}-system`)
      : '';
    if (generateArtifact) {
      assertSafeIdOrThrow(targetArtifactId, 'artifactId');
      const targetExisting = manifest.artifacts.find((a) => a.id === targetArtifactId);
      if (targetExisting?.archived) {
        assertArtifactNotArchived(targetExisting, 'update design system');
      }
      if (targetExisting?.locked) {
        throw new StoreError(
          423,
          `Design System artifact "${targetArtifactId}" is locked by the user. Ask the user to unlock it in Antielement Design before updating.`,
        );
      }
    }

    const now = new Date().toISOString();

    if (syncToProject) {
      await writeDesignSystemPackageFiles(
        getProjectDesignSystemDir(projectId, homeDir),
        built.pkg,
        built.filesToWrite,
      );
      await writeFileAtomic(getProjectDesignSystemPath(projectId, homeDir), built.designMd);
    }

    let artifactResult: { meta: ArtifactMeta; manifest: ProjectManifest } | undefined;
    if (generateArtifact) {
      const existingIndex = manifest.artifacts.findIndex((a) => a.id === targetArtifactId);
      const existing = existingIndex >= 0 ? manifest.artifacts[existingIndex] : undefined;

      const meta: ArtifactMeta = {
        id: targetArtifactId,
        title: built.pkg.title,
        kind: 'design-system',
        designSystemVersion: 2,
        ...(existing?.pinned ? { pinned: true } : {}),
        ...(existing?.locked ? { locked: true } : {}),
        ...(built.pkg.tagline
          ? { description: built.pkg.tagline }
          : existing?.description
            ? { description: existing.description }
            : { description: 'Structured Design System v2' }),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };

      const artifactDir = getArtifactDir(projectId, targetArtifactId, homeDir);
      await fs.mkdir(artifactDir, { recursive: true });
      await writeFileAtomic(getArtifactHtmlPath(projectId, targetArtifactId, homeDir), built.html);
      await writeDesignSystemPackageFiles(
        getArtifactDesignSystemDir(projectId, targetArtifactId, homeDir),
        built.pkg,
        built.filesToWrite,
      );

      const commentsPath = getArtifactCommentsPath(projectId, targetArtifactId, homeDir);
      try {
        await fs.access(commentsPath);
      } catch {
        await writeArtifactComments(projectId, targetArtifactId, [], homeDir);
      }

      if (existingIndex >= 0) {
        manifest.artifacts[existingIndex] = meta;
      } else {
        manifest.artifacts.push(meta);
      }
      manifest.updatedAt = now;
      await writeManifest(manifest, homeDir);
      artifactResult = { meta, manifest };
    } else if (syncToProject) {
      manifest.updatedAt = now;
      await writeManifest(manifest, homeDir);
    }

    return {
      package: built.pkg,
      ...(artifactResult ? { artifact: artifactResult } : {}),
      syncedDesignMd: syncToProject,
    };
  });
}

const GENERIC_CSS_FONTS = new Set([
  'system-ui',
  'sans-serif',
  'serif',
  'monospace',
  'cursive',
  'fantasy',
  'ui-sans-serif',
  'ui-serif',
  'ui-monospace',
  'ui-rounded',
  '-apple-system',
  'blinkmacsystemfont',
  'inherit',
  'initial',
  'unset',
]);

function extractPrimaryFontFamilyName(raw: string): string {
  const first = (raw || '').split(',')[0] ?? '';
  return first.replace(/^["']|["']$/g, '').trim();
}

export async function patchDesignSystemToken(
  projectId: string,
  artifactId: string,
  patch: DesignSystemTokenPatch,
  homeDir?: string,
): Promise<{ updatedAt: string; package: DesignSystemPackage; syncedDesignMd: boolean }> {
  assertSafeIdOrThrow(artifactId, 'artifactId');
  if (!patch || typeof patch !== 'object' || !('kind' in patch)) {
    throw new StoreError(400, 'Invalid design system token patch payload.');
  }

  return withProjectLock(projectId, homeDir, async () => {
    const manifest = await readManifestOrThrow(projectId, homeDir);
    const metaIndex = manifest.artifacts.findIndex((a) => a.id === artifactId);
    if (metaIndex < 0) {
      throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
    }
    const meta = manifest.artifacts[metaIndex]!;
    assertArtifactNotArchived(meta, 'modify design system tokens');
    if (meta.locked || manifest.designSystemLocked) {
      throw new StoreError(
        423,
        'Design System is locked. Unlock it before modifying tokens.',
      );
    }
    const artDsDir = getArtifactDesignSystemDir(projectId, artifactId, homeDir);
    const existingPkg = await readDesignSystemPackage(artDsDir);
    if (!existingPkg) {
      throw new StoreError(400, 'Token patching is only supported for structured Design System v2 artifacts.');
    }

    const files = await readDesignSystemDirFiles(artDsDir);
    const rawTokensBuf = files.get('tokens.json');
    if (!rawTokensBuf) {
      throw new StoreError(404, 'tokens.json not found in design system package.');
    }

    const tokens = JSON.parse(rawTokensBuf.toString('utf8')) as DesignSystemTokens;
    let mutated = false;

    if (patch.kind === 'color') {
      const hit = (tokens.color?.tokens ?? []).find((t) => t.name === patch.name);
      if (!hit) {
        throw new StoreError(404, `Color token "${patch.name}" not found.`);
      }
      hit.value = String(patch.value);
      mutated = true;
    } else if (patch.kind === 'type') {
      const grp = (tokens.type?.groups ?? []).find((g) => g.name === patch.groupName);
      if (!grp) {
        throw new StoreError(404, `Typography group "${patch.groupName}" not found.`);
      }
      const st = (grp.styles ?? []).find((s) => s.name === patch.styleName);
      if (!st) {
        throw new StoreError(404, `Typography style "${patch.styleName}" not found.`);
      }
      if (patch.family !== undefined && patch.family.trim()) {
        const rawFamily = patch.family.trim();
        const existingFamilies = tokens.type?.families ?? {};
        if (existingFamilies[rawFamily]) {
          grp.family = rawFamily;
        } else {
          const primaryName = extractPrimaryFontFamilyName(rawFamily);
          const matchedEntry = Object.entries(existingFamilies).find(
            ([, cssVal]) =>
              extractPrimaryFontFamilyName(cssVal).toLowerCase() === primaryName.toLowerCase(),
          );
          if (matchedEntry) {
            grp.family = matchedEntry[0];
          } else {
            const famKey = sanitizeDesignSystemSlug(primaryName) || 'custom';
            const cssStack =
              rawFamily.includes(',') || GENERIC_CSS_FONTS.has(primaryName.toLowerCase())
                ? rawFamily
                : `${JSON.stringify(primaryName)}, system-ui, sans-serif`;
            tokens.type = tokens.type ?? {};
            tokens.type.families = tokens.type.families ?? {};
            tokens.type.families[famKey] = cssStack;
            grp.family = famKey;

            // Bundle matching workspace binary font (if any) into design-system/fonts/ so DS stays self-contained.
            const wsFonts = await listWorkspaceFonts(projectId, artifactId, homeDir).catch(
              () => null,
            );
            const matchedBinaries = (wsFonts?.fonts ?? []).filter(
              (f) =>
                f.kind === 'file' &&
                f.file &&
                f.scope !== 'design-system' &&
                f.family.toLowerCase() === primaryName.toLowerCase(),
            );
            if (matchedBinaries.length > 0) {
              tokens.type.fonts = tokens.type.fonts ?? [];
              for (const wf of matchedBinaries) {
                if (!wf.file) continue;
                const relFontPath = normalizeSafeRelPath(`fonts/${wf.file}`);
                const alreadyInDs = tokens.type.fonts.some(
                  (df) =>
                    df.family.toLowerCase() === wf.family.toLowerCase() &&
                    (df.file ? normalizeSafeRelPath(df.file) === relFontPath : false),
                );
                if (!alreadyInDs) {
                  const { buffer } = await readWorkspaceFontBinary(
                    projectId,
                    wf.scope,
                    wf.file,
                    wf.artifactId ?? artifactId,
                    homeDir,
                  ).catch(() => ({ buffer: null as Buffer | null }));
                  if (buffer) {
                    files.set(relFontPath, buffer);
                    tokens.type.fonts.push({
                      family: wf.family,
                      file: relFontPath,
                      ...(wf.weight ? { weight: wf.weight } : {}),
                      ...(wf.style ? { style: wf.style } : {}),
                      ...(wf.unicodeRange ? { unicodeRange: wf.unicodeRange } : {}),
                    });
                  }
                }
              }
            }
          }
        }
      }
      if (patch.fontSize !== undefined) st.fontSize = patch.fontSize;
      if (patch.lineHeight !== undefined) st.lineHeight = patch.lineHeight;
      if (patch.fontWeight !== undefined) st.fontWeight = patch.fontWeight;
      if (patch.letterSpacing !== undefined) st.letterSpacing = patch.letterSpacing;
      mutated = true;
    } else if (patch.kind === 'simple') {
      const cat = tokens[patch.category];
      const hit = cat?.tokens?.find((t) => t.name === patch.name);
      if (!hit) {
        throw new StoreError(404, `Token "${patch.category}.${patch.name}" not found.`);
      }
      hit.value = patch.value;
      mutated = true;
    }

    if (!mutated) {
      throw new StoreError(400, 'No token changes applied.');
    }

    files.set('tokens.json', Buffer.from(JSON.stringify(tokens, null, 2) + '\n', 'utf8'));
    const rebuilt = rebuildDesignSystemFromFiles(files, {
      source: existingPkg.source,
      titleOverride: existingPkg.title,
    });

    const now = new Date().toISOString();
    await writeFileAtomic(getArtifactHtmlPath(projectId, artifactId, homeDir), rebuilt.html);
    await writeDesignSystemPackageFiles(artDsDir, rebuilt.pkg, rebuilt.filesToWrite);

    const projDsDir = getProjectDesignSystemDir(projectId, homeDir);
    const projPkg = await readDesignSystemPackage(projDsDir);
    const shouldSyncProject = Boolean(projPkg && projPkg.title === existingPkg.title);
    if (shouldSyncProject) {
      await writeDesignSystemPackageFiles(projDsDir, rebuilt.pkg, rebuilt.filesToWrite);
      await writeFileAtomic(getProjectDesignSystemPath(projectId, homeDir), rebuilt.designMd);
    }

    meta.updatedAt = now;
    manifest.updatedAt = now;
    await writeManifest(manifest, homeDir);

    return {
      updatedAt: now,
      package: rebuilt.pkg,
      syncedDesignMd: shouldSyncProject,
    };
  });
}

function isLockPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

export interface AcquireDaemonLockOptions {
  timeoutMs?: number;
  staleMs?: number;
  pollIntervalMs?: number;
}

/**
 * Acquire an exclusive cross-process startup lock (`~/.antielement-design/daemon.lock`)
 * so concurrent Electron / CLI launches serialize their probe-and-bind handshake instead
 * of binding two ports and overwriting `daemon.json`.
 */
export async function acquireDaemonStartupLock(
  homeDir?: string,
  options: AcquireDaemonLockOptions = {},
): Promise<() => Promise<void>> {
  await ensureGlobalDirs(homeDir);
  const lockPath = getDaemonLockPath(homeDir);
  const timeoutMs = Math.max(200, options.timeoutMs ?? 5_000);
  const staleMs = Math.max(1_000, options.staleMs ?? 15_000);
  const pollIntervalMs = Math.max(20, options.pollIntervalMs ?? 60);
  const deadline = Date.now() + timeoutMs;
  const token = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
  const payload = JSON.stringify({
    pid: process.pid,
    token,
    startedAt: new Date().toISOString(),
  });

  while (true) {
    try {
      const handle = await fs.open(lockPath, 'wx', 0o600);
      try {
        await handle.writeFile(payload, 'utf8');
      } finally {
        await handle.close();
      }
      let released = false;
      return async () => {
        if (released) {
          return;
        }
        released = true;
        try {
          const currentRaw = await fs.readFile(lockPath, 'utf8');
          const current = JSON.parse(currentRaw) as { token?: string };
          if (current.token && current.token !== token) {
            return;
          }
        } catch {
          // Lock already gone or unreadable.
        }
        await fs.unlink(lockPath).catch(() => {});
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') {
        throw error;
      }

      let shouldClearStale = false;
      try {
        const [raw, stat] = await Promise.all([
          fs.readFile(lockPath, 'utf8').catch(() => ''),
          fs.stat(lockPath),
        ]);
        const ageMs = Date.now() - stat.mtimeMs;
        if (ageMs >= staleMs) {
          shouldClearStale = true;
        } else if (raw.trim()) {
          try {
            const parsed = JSON.parse(raw) as { pid?: unknown };
            if (typeof parsed.pid === 'number' && !isLockPidAlive(parsed.pid)) {
              shouldClearStale = true;
            }
          } catch {
            // Partially written lock file — treat as stale only after brief grace period.
            if (ageMs >= 1_500) {
              shouldClearStale = true;
            }
          }
        }
      } catch {
        // Disappeared between EEXIST and stat — retry immediately.
        continue;
      }

      if (shouldClearStale) {
        await fs.unlink(lockPath).catch(() => {});
        continue;
      }

      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for Daemon startup lock at ${lockPath}.`);
      }
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }
  }
}

export interface DaemonControlRecord {
  pid: number;
  instanceId: string;
  controlToken: string;
  /** Per-session loopback token shared ONLY with Electron main process (never written to public daemon.json). */
  sessionToken?: string;
}

export async function writeDaemonControlSecret(
  record: DaemonControlRecord,
  homeDir?: string,
): Promise<void> {
  await ensureGlobalDirs(homeDir);
  const targetPath = getDaemonControlPath(homeDir);
  await writeFileAtomic(targetPath, JSON.stringify(record, null, 2) + '\n');
  if (process.platform !== 'win32') {
    await fs.chmod(targetPath, 0o600).catch(() => {});
  }
}

export async function readDaemonControlSecret(
  homeDir?: string,
): Promise<DaemonControlRecord | null> {
  const targetPath = getDaemonControlPath(homeDir);
  try {
    const raw = await fs.readFile(targetPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<DaemonControlRecord>;
    if (
      typeof parsed.pid === 'number' &&
      typeof parsed.instanceId === 'string' &&
      typeof parsed.controlToken === 'string' &&
      parsed.controlToken.trim().length > 0
    ) {
      return {
        pid: parsed.pid,
        instanceId: parsed.instanceId,
        controlToken: parsed.controlToken,
        ...(typeof parsed.sessionToken === 'string' && parsed.sessionToken.trim().length > 0
          ? { sessionToken: parsed.sessionToken.trim() }
          : {}),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export async function removeDaemonControlSecret(
  pid: number,
  homeDir?: string,
  instanceId?: string,
): Promise<void> {
  const targetPath = getDaemonControlPath(homeDir);
  const current = await readDaemonControlSecret(homeDir);
  if (!current || current.pid !== pid) {
    return;
  }
  if (instanceId && current.instanceId !== instanceId) {
    return;
  }
  try {
    await fs.unlink(targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
  }
}

export async function writeDaemonInfo(info: DaemonInfo, homeDir?: string): Promise<void> {
  await ensureGlobalDirs(homeDir);
  const targetPath = getDaemonInfoPath(homeDir);
  const publicInfo: DaemonInfo = {
    pid: info.pid,
    port: info.port,
    host: info.host,
    startedAt: info.startedAt,
    version: info.version,
    ...(info.instanceId ? { instanceId: info.instanceId } : {}),
    ...(info.protocolVersion !== undefined ? { protocolVersion: info.protocolVersion } : {}),
    ...(info.mode ? { mode: info.mode } : {}),
  };
  await writeFileAtomic(targetPath, JSON.stringify(publicInfo, null, 2) + '\n');
}

export async function readDaemonInfo(homeDir?: string): Promise<DaemonInfo | null> {
  const targetPath = getDaemonInfoPath(homeDir);
  try {
    const raw = await fs.readFile(targetPath, 'utf8');
    return JSON.parse(raw) as DaemonInfo;
  } catch {
    return null;
  }
}

export async function removeDaemonInfo(
  pid: number,
  homeDir?: string,
  instanceId?: string,
): Promise<void> {
  const targetPath = getDaemonInfoPath(homeDir);
  const current = await readDaemonInfo(homeDir);
  if (!current || current.pid !== pid) {
    return;
  }
  if (instanceId && current.instanceId && current.instanceId !== instanceId) {
    return;
  }
  try {
    await fs.unlink(targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
  }
}

export async function readStudioSettings(homeDir?: string): Promise<StudioSettings | null> {
  const targetPath = getStudioSettingsPath(homeDir);
  try {
    const raw = await fs.readFile(targetPath, 'utf8');
    const parsed = JSON.parse(raw) as StudioSettings;
    if (!parsed || typeof parsed !== 'object') {
      return null;
    }
    const out: StudioSettings = {};
    if (
      typeof parsed.locale === 'string' &&
      (SUPPORTED_LOCALES as readonly string[]).includes(parsed.locale)
    ) {
      out.locale = parsed.locale;
    }
    if (Array.isArray(parsed.trustedWorkspaces)) {
      const cleanList = parsed.trustedWorkspaces
        .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
        .map((v) => v.trim());
      if (cleanList.length > 0) {
        out.trustedWorkspaces = Array.from(new Set(cleanList));
      }
    }
    if (Array.isArray(parsed.deniedWorkspaces)) {
      const cleanDenied = parsed.deniedWorkspaces
        .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
        .map((v) => v.trim());
      if (cleanDenied.length > 0) {
        out.deniedWorkspaces = Array.from(new Set(cleanDenied));
      }
    }
    if (typeof parsed.updatedAt === 'string') {
      out.updatedAt = parsed.updatedAt;
    }
    return out;
  } catch {
    return null;
  }
}

export async function writeStudioSettings(
  patch: {
    locale?: SupportedLocale;
    trustedWorkspaces?: string[];
    deniedWorkspaces?: string[];
  },
  homeDir?: string,
): Promise<StudioSettings> {
  await ensureGlobalDirs(homeDir);
  const existing = (await readStudioSettings(homeDir)) ?? {};
  const next: StudioSettings = {
    ...existing,
    ...(patch.locale !== undefined ? { locale: patch.locale } : {}),
    ...(patch.trustedWorkspaces !== undefined
      ? {
          trustedWorkspaces: Array.from(
            new Set(patch.trustedWorkspaces.map((p) => p.trim()).filter(Boolean)),
          ),
        }
      : {}),
    ...(patch.deniedWorkspaces !== undefined
      ? {
          deniedWorkspaces: Array.from(
            new Set(patch.deniedWorkspaces.map((p) => p.trim()).filter(Boolean)),
          ),
        }
      : {}),
    updatedAt: new Date().toISOString(),
  };
  await writeFileAtomic(getStudioSettingsPath(homeDir), JSON.stringify(next, null, 2) + '\n');
  return next;
}

function normalizeTrustPath(targetPath: string): string {
  const resolved = path.resolve(targetPath).replace(/[\\/]+$/, '');
  return process.platform === 'darwin' || process.platform === 'win32'
    ? resolved.toLowerCase()
    : resolved;
}

async function canonicalizeTrustPath(targetPath: string): Promise<string> {
  const abs = path.resolve(targetPath);
  try {
    return await fs.realpath(abs);
  } catch {
    // Walk up until an existing ancestor is found so symlinks like macOS `/var` -> `/private/var`
    // are still canonicalized even when the leaf directory does not exist yet.
    const trailing: string[] = [];
    let cur = abs;
    while (true) {
      const parent = path.dirname(cur);
      if (parent === cur) {
        return abs;
      }
      trailing.unshift(path.basename(cur));
      cur = parent;
      try {
        const realParent = await fs.realpath(cur);
        return path.join(realParent, ...trailing);
      } catch {
        // continue walking up
      }
    }
  }
}

function isSameOrDescendantNorm(candidateNorm: string, ancestorNorm: string): boolean {
  if (candidateNorm === ancestorNorm) {
    return true;
  }
  const sep = path.sep;
  return candidateNorm.startsWith(`${ancestorNorm}${sep}`);
}

export async function getWorkspaceTrustState(
  homeDir?: string,
): Promise<{ trustedWorkspaces: string[]; deniedWorkspaces: string[] }> {
  const settings = await readStudioSettings(homeDir);
  return {
    trustedWorkspaces: settings?.trustedWorkspaces ?? [],
    deniedWorkspaces: settings?.deniedWorkspaces ?? [],
  };
}

export async function getTrustedWorkspaces(homeDir?: string): Promise<string[]> {
  const state = await getWorkspaceTrustState(homeDir);
  return state.trustedWorkspaces;
}

export async function setWorkspaceTrust(
  workspacePath: string,
  trusted: boolean,
  homeDir?: string,
): Promise<{ trustedWorkspaces: string[]; deniedWorkspaces: string[] }> {
  const trimmed = workspacePath.trim();
  if (!trimmed) {
    throw new StoreError(400, 'workspacePath is required.');
  }
  const canonical = await canonicalizeTrustPath(trimmed);
  const normCanonical = normalizeTrustPath(canonical);
  const normRaw = normalizeTrustPath(trimmed);
  const current = await getWorkspaceTrustState(homeDir);

  const removeMatch = (list: string[]) =>
    list.filter((p) => {
      const np = normalizeTrustPath(p);
      return np !== normCanonical && np !== normRaw;
    });

  let nextTrusted = removeMatch(current.trustedWorkspaces);
  let nextDenied = removeMatch(current.deniedWorkspaces);

  if (trusted) {
    nextTrusted = [...nextTrusted, canonical];
  } else {
    // Check whether any remaining trusted ancestor still covers this path;
    // if so, record an explicit deny entry so revoking a child directory takes effect immediately.
    const trustedAncestorNorms: string[] = [];
    for (const tPath of nextTrusted) {
      trustedAncestorNorms.push(normalizeTrustPath(tPath));
      trustedAncestorNorms.push(normalizeTrustPath(await canonicalizeTrustPath(tPath)));
    }
    const stillCoveredByAncestor = trustedAncestorNorms.some(
      (ancNorm) =>
        isSameOrDescendantNorm(normCanonical, ancNorm) ||
        isSameOrDescendantNorm(normRaw, ancNorm),
    );
    if (stillCoveredByAncestor) {
      nextDenied = [...nextDenied, canonical];
    }
    // Prune stale deny entries that no longer have any trusted ancestor
    const keptDenied: string[] = [];
    for (const dPath of nextDenied) {
      const dRawNorm = normalizeTrustPath(dPath);
      const dCanonNorm = normalizeTrustPath(await canonicalizeTrustPath(dPath));
      const hasTrustedAnc = trustedAncestorNorms.some(
        (ancNorm) =>
          isSameOrDescendantNorm(dCanonNorm, ancNorm) ||
          isSameOrDescendantNorm(dRawNorm, ancNorm),
      );
      if (hasTrustedAnc) {
        keptDenied.push(dPath);
      }
    }
    nextDenied = keptDenied;
  }

  const saved = await writeStudioSettings(
    { trustedWorkspaces: nextTrusted, deniedWorkspaces: nextDenied },
    homeDir,
  );
  return {
    trustedWorkspaces: saved.trustedWorkspaces ?? [],
    deniedWorkspaces: saved.deniedWorkspaces ?? [],
  };
}

export async function getNormalizedWorkspaceTrustRules(
  homeDir?: string,
): Promise<WorkspaceTrustRules> {
  const { trustedWorkspaces: trustedRaw, deniedWorkspaces: deniedRaw } =
    await getWorkspaceTrustState(homeDir);
  const trustedSet = new Set<string>();
  for (const tPath of trustedRaw) {
    trustedSet.add(path.resolve(tPath));
    trustedSet.add(await canonicalizeTrustPath(tPath));
  }
  const deniedSet = new Set<string>();
  for (const dPath of deniedRaw) {
    deniedSet.add(path.resolve(dPath));
    deniedSet.add(await canonicalizeTrustPath(dPath));
  }
  return {
    trustedPaths: Array.from(trustedSet),
    deniedPaths: Array.from(deniedSet),
  };
}

export async function createWorkspacePathTrustChecker(
  homeDir?: string,
): Promise<(candidatePath: string) => Promise<boolean>> {
  const { trustedWorkspaces: trustedRaw, deniedWorkspaces: deniedRaw } =
    await getWorkspaceTrustState(homeDir);
  if (trustedRaw.length === 0) {
    return async () => false;
  }
  const trustedNorms = new Set<string>();
  for (const tPath of trustedRaw) {
    trustedNorms.add(normalizeTrustPath(tPath));
    trustedNorms.add(normalizeTrustPath(await canonicalizeTrustPath(tPath)));
  }
  const deniedNorms = new Set<string>();
  for (const dPath of deniedRaw) {
    deniedNorms.add(normalizeTrustPath(dPath));
    deniedNorms.add(normalizeTrustPath(await canonicalizeTrustPath(dPath)));
  }

  const longestMatchLen = (candidateNorm: string, norms: Set<string>): number => {
    let best = -1;
    for (const n of norms) {
      if (isSameOrDescendantNorm(candidateNorm, n) && n.length > best) {
        best = n.length;
      }
    }
    return best;
  };

  return async (candidatePath: string): Promise<boolean> => {
    const rawNorm = normalizeTrustPath(candidatePath);
    const canonNorm = normalizeTrustPath(await canonicalizeTrustPath(candidatePath));
    const bestTrusted = Math.max(
      longestMatchLen(rawNorm, trustedNorms),
      longestMatchLen(canonNorm, trustedNorms),
    );
    if (bestTrusted < 0) {
      return false;
    }
    const bestDenied = Math.max(
      longestMatchLen(rawNorm, deniedNorms),
      longestMatchLen(canonNorm, deniedNorms),
    );
    // Most-specific rule wins; ties fail closed (denied)
    return bestTrusted > bestDenied;
  };
}

export async function filterTrustedWorkspaceDirs(
  workspaceDirs: string[],
  homeDir?: string,
): Promise<string[]> {
  if (workspaceDirs.length === 0) {
    return [];
  }
  const isAllowed = await createWorkspacePathTrustChecker(homeDir);
  const result: string[] = [];
  for (const dir of workspaceDirs) {
    if (await isAllowed(dir)) {
      result.push(dir);
    }
  }
  return result;
}

const WORKSPACE_FONT_MAX_BYTES = 20 * 1024 * 1024;
const WORKSPACE_FONT_MIME_BY_EXT: Record<string, string> = {
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
};
const VALID_FONT_FALLBACKS = new Set<WorkspaceFontFallback>([
  'sans-serif',
  'serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
]);

interface WorkspaceFontsManifestFile {
  version: 1;
  updatedAt: string;
  fonts: WorkspaceFontEntry[];
}

function stableFontSlug(raw: string): string {
  const trimmed = raw.trim();
  const ascii = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  // Keep simple single-space alphanumeric ASCII names backward-compatible (e.g. "Editorial Display"),
  // while hashing non-ASCII, punctuation/underscores/hyphens/extra spaces, or long truncated names
  // so distinct names like "Demo_Sans", "Demo-Sans", and "Demo Sans" never collide.
  const isSimpleSpaceAscii =
    trimmed.length > 0 && trimmed.length <= 48 && /^[a-z0-9]+(?: [a-z0-9]+)*$/i.test(trimmed);
  if (!ascii || !isSimpleSpaceAscii) {
    const hash = crypto.createHash('sha256').update(trimmed.toLowerCase()).digest('hex').slice(0, 8);
    return ascii ? `${ascii}-${hash}` : `font-${hash}`;
  }
  return ascii;
}

async function unlinkUnreferencedFontFiles(
  fontsDir: string,
  candidateFiles: string[],
  activeEntries: WorkspaceFontEntry[],
): Promise<void> {
  const referencedFiles = new Set(
    activeEntries.filter((f) => f.kind === 'file' && f.file).map((f) => f.file!),
  );
  const referencedFilesLower = new Set(
    Array.from(referencedFiles).map((fileName) => fileName.toLowerCase()),
  );
  const referencedInodes = new Set<string>();
  for (const refFile of referencedFiles) {
    const st = await fs.stat(path.join(fontsDir, refFile)).catch(() => null);
    if (st && (st.dev !== 0 || st.ino !== 0)) {
      referencedInodes.add(`${st.dev}:${st.ino}`);
    }
  }
  let dirEntriesCache: string[] | null = null;
  for (const candidateFile of new Set(candidateFiles)) {
    if (!candidateFile || referencedFiles.has(candidateFile)) {
      continue;
    }
    const candidatePath = path.join(fontsDir, candidateFile);
    const candidateStat = await fs.stat(candidatePath).catch(() => null);
    if (!candidateStat) {
      continue;
    }
    // Never unlink if the old filename resolves to the same underlying inode as an active file
    // (e.g. case-only filename changes like Name.woff2 -> name.woff2 on APFS / NTFS).
    if (
      (candidateStat.dev !== 0 || candidateStat.ino !== 0) &&
      referencedInodes.has(`${candidateStat.dev}:${candidateStat.ino}`)
    ) {
      continue;
    }
    // Additional case-insensitive filesystem guard (when dev/ino may be synthetic or 0):
    // only unlink a case-variant name if the directory actually contains that exact spelling.
    if (referencedFilesLower.has(candidateFile.toLowerCase())) {
      if (!dirEntriesCache) {
        dirEntriesCache = await fs.readdir(fontsDir).catch(() => []);
      }
      if (!dirEntriesCache.includes(candidateFile)) {
        continue;
      }
    }
    await fs.unlink(candidatePath).catch(() => {});
  }
}

function sanitizeSafeFontFileName(rawName: string, defaultExt = '.woff2'): string {
  const baseOnly = path.posix.basename(rawName.replace(/\\/g, '/'));
  const extRaw = path.posix.extname(baseOnly).toLowerCase();
  const ext = WORKSPACE_FONT_MIME_BY_EXT[extRaw] ? extRaw : defaultExt;
  const stem =
    path.posix.basename(baseOnly, path.posix.extname(baseOnly)).replace(/[^a-zA-Z0-9._-]+/g, '-') ||
    'font';
  return `${stem}${ext}`;
}

function inferFontExtFromBytesOrHeader(
  buf: Buffer,
  contentType: string | null,
  urlPathname: string,
): string {
  const pathExt = path.posix.extname(urlPathname).toLowerCase();
  if (WORKSPACE_FONT_MIME_BY_EXT[pathExt]) {
    return pathExt;
  }
  const ct = (contentType ?? '').toLowerCase();
  if (ct.includes('woff2')) return '.woff2';
  if (ct.includes('woff')) return '.woff';
  if (ct.includes('otf') || ct.includes('opentype')) return '.otf';
  if (ct.includes('ttf') || ct.includes('truetype')) return '.ttf';
  if (buf.length >= 4) {
    const sig = buf.subarray(0, 4).toString('ascii');
    if (sig === 'wOF2') return '.woff2';
    if (sig === 'wOFF') return '.woff';
    if (sig === 'OTTO') return '.otf';
    if (buf[0] === 0x00 && buf[1] === 0x01 && buf[2] === 0x00 && buf[3] === 0x00) return '.ttf';
  }
  return '.woff2';
}

function buildGoogleFontsCssUrl(family: string, weights?: string): string {
  const encodedFamily = encodeURIComponent(family.trim()).replace(/%20/g, '+');
  const w = weights?.trim();
  const spec = w ? `:wght@${w}` : ':wght@300;400;500;600;700';
  return `https://fonts.googleapis.com/css2?family=${encodedFamily}${spec}&display=swap`;
}

async function readWorkspaceFontsManifest(
  manifestPath: string,
  fontsDir: string,
  scope: 'project' | 'artifact',
  artifactId?: string,
): Promise<{ updatedAt: string; fonts: WorkspaceFontEntry[] }> {
  try {
    const raw = await fs.readFile(manifestPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<WorkspaceFontsManifestFile>;
    const list = Array.isArray(parsed.fonts) ? parsed.fonts : [];
    const valid: WorkspaceFontEntry[] = [];
    for (const item of list) {
      if (!item || typeof item !== 'object' || typeof item.family !== 'string') continue;
      if (item.kind === 'file') {
        if (!item.file || path.posix.basename(item.file) !== item.file) continue;
        const abs = path.join(fontsDir, item.file);
        const stat = await fs.stat(abs).catch(() => null);
        if (!stat || !stat.isFile()) continue;
      } else if (item.kind === 'css-url') {
        if (!item.cssUrl || !/^https:\/\//i.test(item.cssUrl)) continue;
      } else {
        continue;
      }
      valid.push({
        ...item,
        scope,
        ...(scope === 'artifact' && artifactId ? { artifactId } : {}),
      });
    }
    return {
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
      fonts: valid,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { updatedAt: '', fonts: [] };
    }
    throw error;
  }
}

async function listDesignSystemWorkspaceFonts(
  projectId: string,
  artifactId?: string,
  homeDir?: string,
): Promise<WorkspaceFontEntry[]> {
  const dirsToCheck: string[] = [];
  if (artifactId) {
    dirsToCheck.push(getArtifactDesignSystemDir(projectId, artifactId, homeDir));
  }
  dirsToCheck.push(getProjectDesignSystemDir(projectId, homeDir));

  let pkg: DesignSystemPackage | null = null;
  let pkgDir = '';
  for (const dir of dirsToCheck) {
    const candidate = await readDesignSystemPackage(dir);
    if (candidate) {
      pkg = candidate;
      pkgDir = dir;
      break;
    }
  }
  if (!pkg || !pkg.tokens?.type?.fonts?.length) {
    return [];
  }

  const out: WorkspaceFontEntry[] = [];
  const seen = new Set<string>();
  const now = pkg.syncedAt ?? new Date().toISOString();
  for (const font of pkg.tokens.type.fonts) {
    if (!font?.family?.trim() || !font.file?.trim()) continue;
    const fileName = path.posix.basename(font.file.replace(/\\/g, '/'));
    const ext = path.posix.extname(fileName).toLowerCase();
    const mimeType = WORKSPACE_FONT_MIME_BY_EXT[ext];
    if (!mimeType) continue;
    const abs = path.join(pkgDir, 'fonts', fileName);
    const stat = await fs.stat(abs).catch(() => null);
    if (!stat || !stat.isFile()) continue;
    const id = `ds:${sanitizeDesignSystemSlug(font.family)}-${sanitizeDesignSystemSlug(fileName)}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      family: font.family.trim(),
      scope: 'design-system',
      kind: 'file',
      file: fileName,
      mimeType,
      ...(font.weight ? { weight: font.weight } : {}),
      ...(font.style ? { style: font.style } : {}),
      ...(font.unicodeRange ? { unicodeRange: font.unicodeRange } : {}),
      createdAt: now,
      updatedAt: now,
    });
  }
  return out;
}

function normalizeUnicodeRangeKey(range?: string): string {
  return (range ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

export async function readWorkspaceFontsManifestRaw(
  projectId: string,
  scope: 'project' | 'artifact',
  artifactId?: string,
  homeDir?: string,
): Promise<WorkspaceFontEntry[]> {
  assertSafeIdOrThrow(projectId, 'projectId');
  const manifest = await readManifestOrThrow(projectId, homeDir);
  if (scope === 'artifact') {
    if (!artifactId?.trim()) {
      throw new StoreError(400, 'artifactId is required when scope is "artifact".');
    }
    assertSafeIdOrThrow(artifactId.trim(), 'artifactId');
    const meta = manifest.artifacts.find((a) => a.id === artifactId.trim());
    if (!meta) {
      throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
    }
    assertArtifactNotArchived(meta, 'read artifact fonts');
  }

  const manifestPath =
    scope === 'artifact' && artifactId
      ? getArtifactFontsManifestPath(projectId, artifactId.trim(), homeDir)
      : getProjectFontsManifestPath(projectId, homeDir);

  let raw: string;
  try {
    raw = await fs.readFile(manifestPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }
    throw new StoreError(
      409,
      `Failed to read workspace fonts manifest (${error instanceof Error ? error.message : String(error)}).`,
    );
  }

  let parsed: Partial<WorkspaceFontsManifestFile>;
  try {
    parsed = JSON.parse(raw) as Partial<WorkspaceFontsManifestFile>;
  } catch (error) {
    throw new StoreError(
      409,
      `Workspace fonts manifest is corrupted JSON (${error instanceof Error ? error.message : String(error)}).`,
    );
  }

  const list = Array.isArray(parsed.fonts) ? parsed.fonts : [];
  const entries: WorkspaceFontEntry[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object' || typeof item.family !== 'string' || typeof item.id !== 'string') {
      continue;
    }
    entries.push({
      ...item,
      scope,
      ...(scope === 'artifact' && artifactId ? { artifactId: artifactId.trim() } : {}),
    });
  }
  return entries;
}

export async function listWorkspaceFonts(
  projectId: string,
  artifactId?: string,
  homeDir?: string,
): Promise<WorkspaceFontsResponse> {
  assertSafeIdOrThrow(projectId, 'projectId');
  const manifest = await readManifestOrThrow(projectId, homeDir);
  if (artifactId) {
    assertSafeIdOrThrow(artifactId, 'artifactId');
    const meta = manifest.artifacts.find((a) => a.id === artifactId);
    if (!meta) {
      throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
    }
    assertArtifactNotArchived(meta, 'list artifact fonts');
  }

  const projectFonts = await readWorkspaceFontsManifest(
    getProjectFontsManifestPath(projectId, homeDir),
    getProjectFontsDir(projectId, homeDir),
    'project',
  );
  const artifactFonts = artifactId
    ? await readWorkspaceFontsManifest(
        getArtifactFontsManifestPath(projectId, artifactId, homeDir),
        getArtifactFontsDir(projectId, artifactId, homeDir),
        'artifact',
        artifactId,
      )
    : { updatedAt: '', fonts: [] };
  const dsFonts = await listDesignSystemWorkspaceFonts(projectId, artifactId, homeDir);

  const timestamps = [projectFonts.updatedAt, artifactFonts.updatedAt].filter(Boolean).sort();
  const updatedAt = timestamps[timestamps.length - 1] ?? new Date(0).toISOString();

  return {
    projectId,
    ...(artifactId ? { artifactId } : {}),
    fonts: [...artifactFonts.fonts, ...projectFonts.fonts, ...dsFonts],
    updatedAt,
  };
}

async function resolveWorkspaceFontSource(
  entry: InjectFontInput,
  family: string,
): Promise<
  | { kind: 'file'; buffer: Buffer; fileName: string; mimeType: string }
  | { kind: 'css-url'; cssUrl: string }
> {
  if (entry.sourcePath?.trim()) {
    const srcPath = path.resolve(entry.sourcePath.trim());
    const ext = path.extname(srcPath).toLowerCase();
    const mimeType = WORKSPACE_FONT_MIME_BY_EXT[ext];
    if (!mimeType) {
      throw new StoreError(
        400,
        `Unsupported font extension "${ext}" in "${entry.sourcePath}". Allowed: .woff2, .woff, .ttf, .otf.`,
      );
    }
    const stat = await fs.stat(srcPath).catch(() => null);
    if (!stat || !stat.isFile()) {
      throw new StoreError(400, `Font file "${entry.sourcePath}" not found.`);
    }
    if (stat.size > WORKSPACE_FONT_MAX_BYTES) {
      throw new StoreError(400, `Font file "${entry.sourcePath}" exceeds 20MB limit.`);
    }
    const buffer = await fs.readFile(srcPath);
    const fileName = sanitizeSafeFontFileName(entry.file?.trim() || path.basename(srcPath), ext);
    const finalExt = path.posix.extname(fileName).toLowerCase();
    return {
      kind: 'file',
      buffer,
      fileName,
      mimeType: WORKSPACE_FONT_MIME_BY_EXT[finalExt] ?? mimeType,
    };
  }

  if (entry.contentBase64?.trim()) {
    const raw = entry.contentBase64.replace(/^data:[^;]+;base64,/i, '').trim();
    const buffer = Buffer.from(raw, 'base64');
    if (buffer.byteLength === 0) {
      throw new StoreError(400, `Empty base64 font payload for "${family}".`);
    }
    if (buffer.byteLength > WORKSPACE_FONT_MAX_BYTES) {
      throw new StoreError(400, `Font payload for "${family}" exceeds 20MB limit.`);
    }
    const inferredExt = inferFontExtFromBytesOrHeader(buffer, null, entry.file ?? '');
    const fileName = sanitizeSafeFontFileName(
      entry.file?.trim() || `${stableFontSlug(family)}${inferredExt}`,
      inferredExt,
    );
    const finalExt = path.posix.extname(fileName).toLowerCase();
    return {
      kind: 'file',
      buffer,
      fileName,
      mimeType: WORKSPACE_FONT_MIME_BY_EXT[finalExt] ?? 'font/woff2',
    };
  }

  if (entry.fontUrl?.trim()) {
    const rawUrl = entry.fontUrl.trim();
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      throw new StoreError(400, `Invalid fontUrl "${rawUrl}".`);
    }
    if (parsedUrl.protocol !== 'https:') {
      throw new StoreError(400, `fontUrl must use https:// ("${rawUrl}").`);
    }
    const res = await fetch(parsedUrl.toString(), {
      signal: AbortSignal.timeout(15000),
    }).catch((err) => {
      throw new StoreError(
        400,
        `Failed to fetch fontUrl "${rawUrl}": ${err instanceof Error ? err.message : String(err)}`,
      );
    });
    if (!res.ok) {
      throw new StoreError(400, `Failed to fetch fontUrl "${rawUrl}" (HTTP ${res.status}).`);
    }
    const arrBuf = await res.arrayBuffer();
    if (arrBuf.byteLength === 0) {
      throw new StoreError(400, `Empty response from fontUrl "${rawUrl}".`);
    }
    if (arrBuf.byteLength > WORKSPACE_FONT_MAX_BYTES) {
      throw new StoreError(400, `Font from "${rawUrl}" exceeds 20MB limit.`);
    }
    const buffer = Buffer.from(arrBuf);
    const ext = inferFontExtFromBytesOrHeader(
      buffer,
      res.headers.get('content-type'),
      parsedUrl.pathname,
    );
    const fallbackName = `${stableFontSlug(family)}${ext}`;
    const urlBase = path.posix.basename(parsedUrl.pathname || '') || fallbackName;
    const fileName = sanitizeSafeFontFileName(entry.file?.trim() || urlBase, ext);
    const finalExt = path.posix.extname(fileName).toLowerCase();
    return {
      kind: 'file',
      buffer,
      fileName,
      mimeType: WORKSPACE_FONT_MIME_BY_EXT[finalExt] ?? 'font/woff2',
    };
  }

  if (entry.cssUrl?.trim()) {
    const rawCssUrl = entry.cssUrl.trim();
    if (!/^https:\/\//i.test(rawCssUrl)) {
      throw new StoreError(400, `cssUrl must use https:// ("${rawCssUrl}").`);
    }
    return { kind: 'css-url', cssUrl: rawCssUrl };
  }

  if (entry.googleFont?.trim()) {
    return {
      kind: 'css-url',
      cssUrl: buildGoogleFontsCssUrl(entry.googleFont.trim(), entry.weights),
    };
  }

  throw new StoreError(
    400,
    `Font "${family}" must specify one of sourcePath, contentBase64, fontUrl, cssUrl, or googleFont.`,
  );
}

export async function injectWorkspaceFonts(
  projectId: string,
  input: InjectFontsRequest,
  homeDir?: string,
): Promise<InjectFontsResult> {
  if (!input || !Array.isArray(input.fonts) || input.fonts.length === 0) {
    throw new StoreError(400, 'fonts array must be non-empty.');
  }
  const scope: 'project' | 'artifact' = input.scope === 'artifact' ? 'artifact' : 'project';
  const artifactId = input.artifactId?.trim() || undefined;
  if (scope === 'artifact' && !artifactId) {
    throw new StoreError(400, 'artifactId is required when scope is "artifact".');
  }
  if (artifactId) {
    assertSafeIdOrThrow(artifactId, 'artifactId');
  }

  return withProjectLock(projectId, homeDir, async () => {
    const manifest = await readManifestOrThrow(projectId, homeDir);
    if (artifactId) {
      const meta = manifest.artifacts.find((a) => a.id === artifactId);
      if (!meta) {
        throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
      }
      assertArtifactNotArchived(meta, 'inject fonts');
    }

    const fontsDir =
      scope === 'artifact' && artifactId
        ? getArtifactFontsDir(projectId, artifactId, homeDir)
        : getProjectFontsDir(projectId, homeDir);
    const manifestPath =
      scope === 'artifact' && artifactId
        ? getArtifactFontsManifestPath(projectId, artifactId, homeDir)
        : getProjectFontsManifestPath(projectId, homeDir);

    const existing = await readWorkspaceFontsManifest(manifestPath, fontsDir, scope, artifactId);
    const byId = new Map<string, WorkspaceFontEntry>(existing.fonts.map((f) => [f.id, f]));
    const injected: WorkspaceFontEntry[] = [];
    const now = new Date().toISOString();

    for (const rawEntry of input.fonts) {
      const family = rawEntry?.family?.trim() || rawEntry?.googleFont?.trim() || '';
      if (!family) {
        throw new StoreError(400, 'Each font entry must provide family or googleFont.');
      }
      const resolved = await resolveWorkspaceFontSource(rawEntry, family);
      const weightNorm = rawEntry.weight?.trim() ?? '';
      const styleNorm = rawEntry.style?.trim() ?? '';
      const forgeStyleNorm = rawEntry.forge?.styleName?.trim().toLowerCase() ?? '';
      const unicodeRangeKey = normalizeUnicodeRangeKey(rawEntry.unicodeRange);
      let id = rawEntry.id?.trim() || '';
      if (!id) {
        // Only reuse an existing historical ID when it matches a legacy auto-ID algorithm
        // (never hijack a user-supplied custom ID like "basic-latin" or merge distinct unicodeRanges).
        const weightSlug = sanitizeDesignSystemSlug(weightNorm || 'any');
        const styleSlug = sanitizeDesignSystemSlug(styleNorm || 'normal');
        const legacyAsciiFamily =
          family
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 48) || 'font';
        const legacyAutoIds = [
          `${sanitizeDesignSystemSlug(family)}-${weightSlug}-${styleSlug}`,
          `${legacyAsciiFamily}-${weightSlug}-${styleSlug}`,
        ];
        const matchesSameDescriptor = (entry: WorkspaceFontEntry): boolean =>
          entry.family.toLowerCase() === family.toLowerCase() &&
          (entry.weight ?? '') === weightNorm &&
          (entry.style ?? '') === styleNorm &&
          normalizeUnicodeRangeKey(entry.unicodeRange) === unicodeRangeKey &&
          (entry.forge?.styleName?.trim().toLowerCase() ?? '') === forgeStyleNorm;

        const legacyMatch = legacyAutoIds
          .map((legacyId) => byId.get(legacyId))
          .find((entry): entry is WorkspaceFontEntry => Boolean(entry && matchesSameDescriptor(entry)));

        if (legacyMatch) {
          id = legacyMatch.id;
        } else {
          const stylePart = rawEntry.forge?.styleName?.trim()
            ? `-${stableFontSlug(rawEntry.forge.styleName)}`
            : '';
          const rangePart = unicodeRangeKey
            ? `-u${crypto.createHash('sha256').update(unicodeRangeKey).digest('hex').slice(0, 8)}`
            : '';
          let candidateId = `${stableFontSlug(family)}${stylePart}-${sanitizeDesignSystemSlug(weightNorm || 'any')}-${sanitizeDesignSystemSlug(styleNorm || 'normal')}${rangePart}`;
          const collision = byId.get(candidateId);
          if (collision && !matchesSameDescriptor(collision)) {
            const disambig = crypto
              .createHash('sha256')
              .update(
                `${family.toLowerCase()}\0${forgeStyleNorm}\0${weightNorm}\0${styleNorm}\0${unicodeRangeKey}`,
              )
              .digest('hex')
              .slice(0, 8);
            candidateId = `${candidateId}-${disambig}`;
          }
          id = candidateId;
        }
      }
      const prev = byId.get(id);
      const fallback =
        rawEntry.fallback && VALID_FONT_FALLBACKS.has(rawEntry.fallback)
          ? rawEntry.fallback
          : undefined;

      if (resolved.kind === 'file') {
        await fs.mkdir(fontsDir, { recursive: true });
        await writeFileAtomic(path.join(fontsDir, resolved.fileName), resolved.buffer);
      }

      const nextEntry: WorkspaceFontEntry = {
        id,
        family,
        ...(rawEntry.label?.trim() ? { label: rawEntry.label.trim() } : {}),
        scope,
        ...(scope === 'artifact' && artifactId ? { artifactId } : {}),
        kind: resolved.kind,
        ...(fallback ? { fallback } : {}),
        ...(rawEntry.note?.trim() ? { note: rawEntry.note.trim() } : {}),
        ...(resolved.kind === 'file'
          ? { file: resolved.fileName, mimeType: resolved.mimeType }
          : { cssUrl: resolved.cssUrl }),
        ...(rawEntry.weight?.trim() ? { weight: rawEntry.weight.trim() } : {}),
        ...(rawEntry.style?.trim() ? { style: rawEntry.style.trim() } : {}),
        ...(rawEntry.unicodeRange?.trim() ? { unicodeRange: rawEntry.unicodeRange.trim() } : {}),
        ...(rawEntry.forge ? { forge: rawEntry.forge } : {}),
        createdAt: prev?.createdAt ?? now,
        updatedAt: now,
      };
      byId.set(id, nextEntry);
      injected.push(nextEntry);
    }

    const nextEntries = Array.from(byId.values());
    const nextManifest: WorkspaceFontsManifestFile = {
      version: 1,
      updatedAt: now,
      fonts: nextEntries,
    };
    await writeFileAtomic(manifestPath, JSON.stringify(nextManifest, null, 2) + '\n');

    // Clean up replaced binary files no longer referenced by any entry in this manifest
    await unlinkUnreferencedFontFiles(
      fontsDir,
      existing.fonts.filter((f) => f.kind === 'file' && f.file).map((f) => f.file!),
      nextEntries,
    );

    const listed = await listWorkspaceFonts(projectId, artifactId, homeDir);
    return {
      projectId,
      scope,
      ...(artifactId ? { artifactId } : {}),
      injected,
      fonts: listed.fonts,
      updatedAt: now,
    };
  });
}

export async function removeWorkspaceFont(
  projectId: string,
  fontId: string,
  opts?: { scope?: 'project' | 'artifact'; artifactId?: string },
  homeDir?: string,
): Promise<{
  deleted: boolean;
  scope: 'project' | 'artifact';
  artifactId?: string;
  updatedAt: string;
}> {
  const targetId = fontId.trim();
  if (!targetId) {
    throw new StoreError(400, 'fontId is required.');
  }
  const artifactId = opts?.artifactId?.trim() || undefined;
  if (artifactId) {
    assertSafeIdOrThrow(artifactId, 'artifactId');
  }

  return withProjectLock(projectId, homeDir, async () => {
    const manifest = await readManifestOrThrow(projectId, homeDir);
    const artifactMeta = artifactId
      ? manifest.artifacts.find((a) => a.id === artifactId)
      : undefined;

    const candidateScopes: Array<{
      scope: 'project' | 'artifact';
      fontsDir: string;
      manifestPath: string;
      artifactId?: string;
    }> = [];

    if (opts?.scope === 'artifact') {
      if (!artifactId) {
        throw new StoreError(400, 'artifactId is required when scope is "artifact".');
      }
      if (artifactMeta) {
        assertArtifactNotArchived(artifactMeta, 'remove artifact fonts');
      }
      candidateScopes.push({
        scope: 'artifact',
        fontsDir: getArtifactFontsDir(projectId, artifactId, homeDir),
        manifestPath: getArtifactFontsManifestPath(projectId, artifactId, homeDir),
        artifactId,
      });
    } else if (opts?.scope === 'project') {
      candidateScopes.push({
        scope: 'project',
        fontsDir: getProjectFontsDir(projectId, homeDir),
        manifestPath: getProjectFontsManifestPath(projectId, homeDir),
      });
    } else {
      if (artifactId && !artifactMeta?.archived) {
        candidateScopes.push({
          scope: 'artifact',
          fontsDir: getArtifactFontsDir(projectId, artifactId, homeDir),
          manifestPath: getArtifactFontsManifestPath(projectId, artifactId, homeDir),
          artifactId,
        });
      }
      candidateScopes.push({
        scope: 'project',
        fontsDir: getProjectFontsDir(projectId, homeDir),
        manifestPath: getProjectFontsManifestPath(projectId, homeDir),
      });
    }

    for (const target of candidateScopes) {
      const existing = await readWorkspaceFontsManifest(
        target.manifestPath,
        target.fontsDir,
        target.scope,
        target.artifactId,
      );
      const removed = existing.fonts.find((f) => f.id === targetId);
      if (!removed) {
        continue;
      }
      const remaining = existing.fonts.filter((f) => f.id !== targetId);
      const now = new Date().toISOString();
      await writeFileAtomic(
        target.manifestPath,
        JSON.stringify({ version: 1, updatedAt: now, fonts: remaining }, null, 2) + '\n',
      );
      if (removed.kind === 'file' && removed.file) {
        await unlinkUnreferencedFontFiles(target.fontsDir, [removed.file], remaining);
      }
      return {
        deleted: true,
        scope: target.scope,
        ...(target.artifactId ? { artifactId: target.artifactId } : {}),
        updatedAt: now,
      };
    }

    throw new StoreError(404, `Font "${targetId}" not found in project "${projectId}".`);
  });
}

export async function readWorkspaceFontBinary(
  projectId: string,
  scope: WorkspaceFontScope,
  fileName: string,
  artifactId?: string,
  homeDir?: string,
): Promise<{ buffer: Buffer; mimeType: string }> {
  assertSafeIdOrThrow(projectId, 'projectId');
  const cleanName = path.posix.basename(fileName.replace(/\\/g, '/'));
  if (!fileName || cleanName !== fileName || cleanName.startsWith('.')) {
    throw new StoreError(400, `Invalid font filename "${fileName}".`);
  }
  const ext = path.posix.extname(cleanName).toLowerCase();
  const mimeType = WORKSPACE_FONT_MIME_BY_EXT[ext];
  if (!mimeType) {
    throw new StoreError(400, `Unsupported font extension "${ext}".`);
  }
  const manifest = await readManifestOrThrow(projectId, homeDir);

  if (scope === 'artifact') {
    if (!artifactId) {
      throw new StoreError(400, 'artifactId is required for artifact font file.');
    }
    assertSafeIdOrThrow(artifactId, 'artifactId');
    const meta = manifest.artifacts.find((a) => a.id === artifactId);
    if (meta) {
      assertArtifactNotArchived(meta, 'read artifact fonts');
    }
    const abs = path.join(getArtifactFontsDir(projectId, artifactId, homeDir), cleanName);
    const buffer = await fs.readFile(abs).catch((err) => {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new StoreError(404, `Font file "${cleanName}" not found.`);
      }
      throw err;
    });
    return { buffer, mimeType };
  }

  if (scope === 'design-system') {
    const candidateDirs = [
      ...(artifactId
        ? [path.join(getArtifactDesignSystemDir(projectId, artifactId, homeDir), 'fonts')]
        : []),
      path.join(getProjectDesignSystemDir(projectId, homeDir), 'fonts'),
    ];
    for (const dir of candidateDirs) {
      const abs = path.join(dir, cleanName);
      const buffer = await fs.readFile(abs).catch((err) => {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw err;
      });
      if (buffer) {
        return { buffer, mimeType };
      }
    }
    throw new StoreError(404, `Design system font file "${cleanName}" not found.`);
  }

  const abs = path.join(getProjectFontsDir(projectId, homeDir), cleanName);
  const buffer = await fs.readFile(abs).catch((err) => {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new StoreError(404, `Font file "${cleanName}" not found.`);
    }
    throw err;
  });
  return { buffer, mimeType };
}
