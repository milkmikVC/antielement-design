import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  assertSafeId,
  extractEditModeDefaults,
  getArtifactCommentsPath,
  getArtifactDesignSystemDir,
  getArtifactDir,
  getArtifactHtmlPath,
  getArtifactLocksPath,
  getDaemonInfoPath,
  getGlobalHomeDir,
  getProjectArtifactsDir,
  getProjectAssetsDir,
  getProjectDesignSystemDir,
  getProjectDesignSystemPath,
  getProjectDir,
  getProjectManifestPath,
  getProjectVersionsDir,
  getProjectsDir,
  getStudioSettingsPath,
  patchEditModeDefaults,
  SUPPORTED_LOCALES,
  type ArtifactDesignSystemResponse,
  type ArtifactDetail,
  type ArtifactLocks,
  type ArtifactMeta,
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
  type LockedElementEntry,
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
} from '@antielement/shared';
import {
  buildFromPackageInput,
  rebuildDesignSystemFromFiles,
} from './designSystemBuilder.js';
import { assertLocksPreserved, replaceOrAppendFrameInHtml } from './lockGuard.js';

export class StoreError extends Error {
  readonly statusCode: 400 | 404 | 409 | 423;

  constructor(statusCode: 400 | 404 | 409 | 423, message: string) {
    super(message);
    this.name = 'StoreError';
    this.statusCode = statusCode;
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

async function withProjectLock<T>(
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

async function writeBufferAtomic(filePath: string, content: Buffer | string): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`;
  await fs.writeFile(tempPath, content);
  await fs.rename(tempPath, filePath);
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

async function writeFileAtomic(filePath: string, content: string): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`;
  await fs.writeFile(tempPath, content, 'utf8');
  await fs.rename(tempPath, filePath);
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
      ...(input.workspacePath ? { workspacePath: input.workspacePath } : {}),
      createdAt: now,
      updatedAt: now,
      artifacts: [],
    };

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

    if (input.workspacePath === null) {
      delete manifest.workspacePath;
    } else if (typeof input.workspacePath === 'string') {
      const trimmed = input.workspacePath.trim();
      if (trimmed.length === 0) {
        delete manifest.workspacePath;
      } else {
        manifest.workspacePath = trimmed;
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
  return { meta, html, editModeDefaults, comments, locks };
}

export async function upsertArtifact(
  projectId: string,
  artifactId: string,
  input: UpsertArtifactInput,
  homeDir?: string,
): Promise<{
  meta: ArtifactMeta;
  editModeDefaults: Record<string, unknown> | null;
  manifest: ProjectManifest;
}> {
  assertSafeIdOrThrow(artifactId, 'artifactId');
  if (typeof input.html !== 'string') {
    throw new StoreError(400, 'Artifact html must be a string.');
  }

  return withProjectLock(projectId, homeDir, async () => {
    const manifest = await readManifestOrThrow(projectId, homeDir);
    const existingIndex = manifest.artifacts.findIndex((a) => a.id === artifactId);
    const existing = existingIndex >= 0 ? manifest.artifacts[existingIndex] : undefined;

    if (existing?.locked) {
      throw new StoreError(
        423,
        `Artifact "${artifactId}" is locked by the user. Ask the user to unlock it in Antielement Design before editing.`,
      );
    }

    if (existing) {
      const locks = await readArtifactLocks(projectId, artifactId, homeDir);
      if (locks.frames.length > 0 || locks.elements.length > 0) {
        const htmlPath = getArtifactHtmlPath(projectId, artifactId, homeDir);
        const oldHtml = await fs.readFile(htmlPath, 'utf8').catch(() => '');
        if (oldHtml) {
          const check = assertLocksPreserved(oldHtml, input.html, locks);
          if (!check.ok) {
            throw new StoreError(
              423,
              `Cannot update artifact "${artifactId}": ${check.violations.join('; ')}. Ask the user to unlock in Antielement Design or use patch_artifact_frame on an unlocked frame.`,
            );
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

    const artifactDir = getArtifactDir(projectId, artifactId, homeDir);
    await fs.mkdir(artifactDir, { recursive: true });
    await writeFileAtomic(getArtifactHtmlPath(projectId, artifactId, homeDir), input.html);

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
      editModeDefaults = extractEditModeDefaults(input.html);
    } catch {
      editModeDefaults = null;
    }

    return { meta, editModeDefaults, manifest };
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
  if (!manifest.artifacts.some((a) => a.id === artifactId)) {
    throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
  }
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
    if (!manifest.artifacts.some((a) => a.id === artifactId)) {
      throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
    }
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

    const frameElements = locks.elements.filter((el) => el.frameId === cleanFrameId);
    if (frameElements.length > 0) {
      const check = assertLocksPreserved(oldHtml, patched.html, {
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

    await writeFileAtomic(htmlPath, patched.html);
    const now = new Date().toISOString();
    meta.updatedAt = now;
    manifest.updatedAt = now;
    await writeManifest(manifest, homeDir);

    let editModeDefaults: Record<string, unknown> | null = null;
    try {
      editModeDefaults = extractEditModeDefaults(patched.html);
    } catch {
      editModeDefaults = null;
    }

    return {
      meta,
      frameId: cleanFrameId,
      created: patched.created,
      editModeDefaults,
      manifest,
    };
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
  if (!manifest.artifacts.some((a) => a.id === artifactId)) {
    throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
  }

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
    if (!manifest.artifacts.some((a) => a.id === artifactId)) {
      throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
    }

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
    if (!manifest.artifacts.some((a) => a.id === artifactId)) {
      throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
    }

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
        if (tokens.type?.families?.[patch.family]) {
          grp.family = patch.family;
        } else {
          const famKey = patch.family
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9_-]+/g, '-')
            .replace(/^-+|-+$/g, '') || 'custom';
          tokens.type = tokens.type ?? {};
          tokens.type.families = tokens.type.families ?? {};
          if (!tokens.type.families[famKey]) {
            tokens.type.families[famKey] = `${JSON.stringify(patch.family.trim())}, system-ui, sans-serif`;
          }
          grp.family = famKey;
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

export async function writeDaemonInfo(info: DaemonInfo, homeDir?: string): Promise<void> {
  await ensureGlobalDirs(homeDir);
  await writeFileAtomic(getDaemonInfoPath(homeDir), JSON.stringify(info, null, 2) + '\n');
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

export async function removeDaemonInfo(pid: number, homeDir?: string): Promise<void> {
  const targetPath = getDaemonInfoPath(homeDir);
  const current = await readDaemonInfo(homeDir);
  if (!current || current.pid !== pid) {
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
    if (typeof parsed.updatedAt === 'string') {
      out.updatedAt = parsed.updatedAt;
    }
    return out;
  } catch {
    return null;
  }
}

export async function writeStudioSettings(
  patch: { locale?: SupportedLocale },
  homeDir?: string,
): Promise<StudioSettings> {
  await ensureGlobalDirs(homeDir);
  const existing = (await readStudioSettings(homeDir)) ?? {};
  const next: StudioSettings = {
    ...existing,
    ...(patch.locale !== undefined ? { locale: patch.locale } : {}),
    updatedAt: new Date().toISOString(),
  };
  await writeFileAtomic(getStudioSettingsPath(homeDir), JSON.stringify(next, null, 2) + '\n');
  return next;
}
