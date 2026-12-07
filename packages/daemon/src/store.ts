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
  patchEditModeDefaults,
  type ArtifactDesignSystemResponse,
  type ArtifactDetail,
  type ArtifactMeta,
  type CommentItem,
  type CreateCommentInput,
  type CreateProjectInput,
  type DaemonInfo,
  type DesignSystemFilePayload,
  type DesignSystemPackage,
  type ProjectManifest,
  type ProjectSnapshot,
  type UpdateArtifactMetaInput,
  type UpdateCommentInput,
  type UpdateProjectInput,
  type UpsertArtifactInput,
  type UpsertDesignSystemPackageInput,
  type UpsertDesignSystemPackageResult,
} from '@antielement/shared';
import { buildFromPackageInput } from './designSystemBuilder.js';

export class StoreError extends Error {
  readonly statusCode: 400 | 404 | 409;

  constructor(statusCode: 400 | 404 | 409, message: string) {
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

  const comments = await readArtifactComments(projectId, artifactId, homeDir);
  return { meta, html, editModeDefaults, comments };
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
    const now = new Date().toISOString();

    const nextKind = input.kind ?? existing?.kind ?? 'design';
    const nextDesignSystemVersion =
      input.designSystemVersion !== undefined
        ? input.designSystemVersion
        : existing?.designSystemVersion;
    const nextPinned = input.pinned !== undefined ? input.pinned : existing?.pinned;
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
    const now = new Date().toISOString();
    const nextPinned = input.pinned !== undefined ? input.pinned : existing.pinned;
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
    if (!updated.designSystemId) {
      delete updated.designSystemId;
    }
    if (input.description !== undefined && !input.description.trim()) {
      delete updated.description;
    }

    manifest.artifacts[index] = updated;
    manifest.updatedAt = now;
    await writeManifest(manifest, homeDir);
    return { meta: updated, manifest };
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
    const nextArtifacts = manifest.artifacts.filter((a) => a.id !== artifactId);
    if (nextArtifacts.length === manifest.artifacts.length) {
      throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
    }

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
    if (!manifest.artifacts.some((a) => a.id === artifactId)) {
      throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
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
  await readManifestOrThrow(projectId, homeDir);
  const projectDesignMd = await getDesignSystem(projectId, homeDir);
  const pkg = await readDesignSystemPackage(getProjectDesignSystemDir(projectId, homeDir));
  return {
    isLegacy: pkg === null,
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

  const projectDesignMd = await getDesignSystem(projectId, homeDir);
  const artifactPkg = await readDesignSystemPackage(
    getArtifactDesignSystemDir(projectId, artifactId, homeDir),
  );
  if (artifactPkg) {
    return {
      isLegacy: false,
      package: artifactPkg,
      projectDesignMd,
    };
  }

  if (meta.designSystemVersion === 2) {
    const projPkg = await readDesignSystemPackage(getProjectDesignSystemDir(projectId, homeDir));
    if (projPkg) {
      return {
        isLegacy: false,
        package: projPkg,
        projectDesignMd,
      };
    }
  }

  return {
    isLegacy: true,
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

export async function upsertDesignSystemPackage(
  projectId: string,
  input: UpsertDesignSystemPackageInput,
  homeDir?: string,
): Promise<UpsertDesignSystemPackageResult> {
  if (!input || typeof input !== 'object' || !input.tokens || typeof input.tokens !== 'object') {
    throw new StoreError(400, 'Design system package must include a valid "tokens" object.');
  }

  const built = buildFromPackageInput(input);
  const syncToProject = input.syncToProject !== false;
  const generateArtifact = input.generateArtifact !== false;

  return withProjectLock(projectId, homeDir, async () => {
    const manifest = await readManifestOrThrow(projectId, homeDir);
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
      const targetArtifactId = input.artifactId?.trim()
        ? sanitizeDesignSystemSlug(input.artifactId)
        : sanitizeDesignSystemSlug(`${built.pkg.title}-system`);
      assertSafeIdOrThrow(targetArtifactId, 'artifactId');

      const existingIndex = manifest.artifacts.findIndex((a) => a.id === targetArtifactId);
      const existing = existingIndex >= 0 ? manifest.artifacts[existingIndex] : undefined;

      const meta: ArtifactMeta = {
        id: targetArtifactId,
        title: built.pkg.title,
        kind: 'design-system',
        designSystemVersion: 2,
        ...(existing?.pinned ? { pinned: true } : {}),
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
