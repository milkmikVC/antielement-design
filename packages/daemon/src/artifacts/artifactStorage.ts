import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  assertSafeId,
  getArtifactCommentsPath,
  getArtifactDir,
  getArtifactLocksPath,
  getProjectManifestPath,
  type LockedElementEntry,
} from '@antielement/shared';
import { StoreError, writeFileAtomic } from '../store.js';
import type {
  ArtifactSummary,
  ExtendedArtifactLocks,
  ExtendedArtifactMeta,
  ExtendedProjectManifest,
  NonWebArtifactKind,
} from './contractTypes.js';

export function assertSafeIdOrBadRequest(id: unknown, label: string): asserts id is string {
  if (typeof id !== 'string' || !id.trim()) {
    throw new StoreError(400, `${label} is required.`);
  }
  try {
    assertSafeId(id, label);
  } catch (err) {
    throw new StoreError(400, err instanceof Error ? err.message : `Invalid ${label}`);
  }
}

export function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function payloadFileName(kind: NonWebArtifactKind): string {
  return `${kind}-artifact.json`;
}

export function getArtifactPayloadPath(
  projectId: string,
  artifactId: string,
  kind: NonWebArtifactKind,
  homeDir?: string,
): string {
  return path.join(getArtifactDir(projectId, artifactId, homeDir), payloadFileName(kind));
}

export async function readExtendedManifestOrThrow(
  projectId: string,
  homeDir?: string,
): Promise<ExtendedProjectManifest> {
  assertSafeIdOrBadRequest(projectId, 'projectId');
  const manifestPath = getProjectManifestPath(projectId, homeDir);
  try {
    const raw = await fs.readFile(manifestPath, 'utf8');
    return JSON.parse(raw) as ExtendedProjectManifest;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new StoreError(404, `Project "${projectId}" not found.`);
    }
    throw err;
  }
}

export async function writeExtendedManifest(
  manifest: ExtendedProjectManifest,
  homeDir?: string,
): Promise<void> {
  await writeFileAtomic(
    getProjectManifestPath(manifest.id, homeDir),
    JSON.stringify(manifest, null, 2) + '\n',
  );
}

export async function loadOrInitDomainArtifactMeta(
  projectId: string,
  artifactId: string,
  expectedKind: NonWebArtifactKind,
  options: {
    homeDir?: string;
    requireUnlocked?: boolean;
    createIfMissing?: boolean;
    defaultTitle?: string;
  } = {},
): Promise<{ manifest: ExtendedProjectManifest; meta: ExtendedArtifactMeta; index: number }> {
  assertSafeIdOrBadRequest(artifactId, 'artifactId');
  const manifest = await readExtendedManifestOrThrow(projectId, options.homeDir);
  let index = manifest.artifacts.findIndex((a) => a.id === artifactId);
  let meta = index >= 0 ? manifest.artifacts[index] : undefined;

  if (!meta) {
    if (!options.createIfMissing) {
      throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
    }
    const now = new Date().toISOString();
    meta = {
      id: artifactId,
      title: options.defaultTitle?.trim() || artifactId,
      kind: expectedKind,
      createdAt: now,
      updatedAt: now,
    };
    manifest.artifacts.push(meta);
    index = manifest.artifacts.length - 1;
    const artifactDir = getArtifactDir(projectId, artifactId, options.homeDir);
    await fs.mkdir(artifactDir, { recursive: true });
    const commentsPath = getArtifactCommentsPath(projectId, artifactId, options.homeDir);
    try {
      await fs.access(commentsPath);
    } catch {
      await writeFileAtomic(commentsPath, '[]\n');
    }
  }

  if (meta.archived) {
    throw new StoreError(
      400,
      `Artifact "${artifactId}" is archived. Unarchive it before performing ${expectedKind} operations.`,
    );
  }

  if (meta.kind && meta.kind !== expectedKind) {
    throw new StoreError(
      400,
      `Artifact "${artifactId}" has kind "${meta.kind}", expected "${expectedKind}".`,
      'UNSUPPORTED_ARTIFACT_KIND',
    );
  }

  if (options.requireUnlocked && meta.locked) {
    throw new StoreError(
      423,
      `Artifact "${artifactId}" is locked. Unlock it before editing.`,
      'ARTIFACT_LOCKED',
    );
  }

  return { manifest, meta, index };
}

export async function readDomainPayloadOrDefault<T>(
  projectId: string,
  artifactId: string,
  kind: NonWebArtifactKind,
  createDefault: () => T,
  homeDir?: string,
): Promise<T> {
  const filePath = getArtifactPayloadPath(projectId, artifactId, kind, homeDir);
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Object.keys(parsed).length === 0) {
      return createDefault();
    }
    return { ...createDefault(), ...(parsed as T) };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return createDefault();
    }
    throw err;
  }
}

export async function saveDomainPayloadAndMeta<T>(
  projectId: string,
  artifactId: string,
  kind: NonWebArtifactKind,
  payload: T,
  summary: ArtifactSummary,
  manifestCtx: { manifest: ExtendedProjectManifest; meta: ExtendedArtifactMeta; index: number },
  homeDir?: string,
): Promise<ExtendedArtifactMeta> {
  const now = new Date().toISOString();
  const payloadPath = getArtifactPayloadPath(projectId, artifactId, kind, homeDir);
  await writeFileAtomic(payloadPath, JSON.stringify(payload, null, 2) + '\n');

  const updatedMeta: ExtendedArtifactMeta = {
    ...manifestCtx.meta,
    kind,
    summary,
    updatedAt: now,
  };
  manifestCtx.manifest.artifacts[manifestCtx.index] = updatedMeta;
  manifestCtx.manifest.updatedAt = now;
  await writeExtendedManifest(manifestCtx.manifest, homeDir);
  return updatedMeta;
}

export function normalizeExtendedArtifactLocks(raw: unknown): ExtendedArtifactLocks {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Partial<ExtendedArtifactLocks>;
  const frames = Array.isArray(input.frames)
    ? Array.from(
        new Set(
          input.frames
            .filter((f): f is string => typeof f === 'string')
            .map((f) => f.trim())
            .filter(Boolean),
        ),
      )
    : [];
  const elements: LockedElementEntry[] = Array.isArray(input.elements)
    ? input.elements.filter(
        (e): e is LockedElementEntry =>
          Boolean(e && typeof e === 'object' && typeof e.frameId === 'string'),
      )
    : [];
  const items = Array.isArray(input.items)
    ? Array.from(
        new Set(
          input.items
            .filter((item): item is string => typeof item === 'string')
            .map((item) => item.trim())
            .filter(Boolean),
        ),
      )
    : [];
  return {
    frames,
    elements,
    ...(items.length > 0 ? { items } : {}),
  };
}

export async function readExtendedArtifactLocks(
  projectId: string,
  artifactId: string,
  homeDir?: string,
): Promise<ExtendedArtifactLocks> {
  const locksPath = getArtifactLocksPath(projectId, artifactId, homeDir);
  try {
    const raw = await fs.readFile(locksPath, 'utf8');
    return normalizeExtendedArtifactLocks(JSON.parse(raw));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { frames: [], elements: [] };
    }
    throw err;
  }
}

export function sanitizeAndValidateSvg(rawSvg: unknown, label = 'SVG'): string {
  if (typeof rawSvg !== 'string' || !rawSvg.trim()) {
    throw new StoreError(400, `${label} must be a non-empty SVG string.`);
  }
  const trimmed = rawSvg
    .trim()
    .replace(/^\uFEFF/, '')
    .replace(/<\?xml[\s\S]*?\?>/gi, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .trim();

  const svgMatch = /<svg\b[\s\S]*<\/svg\s*>/i.exec(trimmed);
  if (!svgMatch) {
    throw new StoreError(400, `${label} does not contain a valid <svg>...</svg> root element.`);
  }

  let cleaned = svgMatch[0]
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<script\b[^>]*\/\s*>/gi, '')
    .replace(/<foreignObject\b[\s\S]*?<\/foreignObject\s*>/gi, '')
    .replace(/<foreignObject\b[^>]*\/\s*>/gi, '')
    .replace(/<(?:iframe|object|embed)\b[\s\S]*?<\/(?:iframe|object|embed)\s*>/gi, '')
    .replace(/<(?:iframe|object|embed)\b[^>]*\/\s*>/gi, '')
    .replace(/\s+on[a-zA-Z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(
      /\s+(?:xlink:)?href\s*=\s*(?:"\s*javascript:[^"]*"|'\s*javascript:[^']*'|javascript:[^\s>]+)/gi,
      '',
    );

  if (!/<svg\b[^>]*\bxmlns\s*=/i.test(cleaned)) {
    cleaned = cleaned.replace(/^<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  }

  return cleaned;
}
