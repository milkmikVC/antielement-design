import crypto from 'node:crypto';
import {
  StoreError,
  assertArtifactWritable,
  assertArtifactNotArchived,
  assertArtifactIdAvailable,
  assertSafeIdOrThrow as assertSafeIdOrBadRequest,
  readManifestOrThrow as readExtendedManifestOrThrow,
} from '../store/shared.js';
import { commitTypedPayload, readTypedArtifactPayload } from '../store/payloadStore.js';

export { getArtifactPayloadPath, payloadFileName } from '@antielement/shared';
export { assertSafeIdOrBadRequest, readExtendedManifestOrThrow };
export {
  normalizeArtifactLocks as normalizeExtendedArtifactLocks,
  readArtifactLocks as readExtendedArtifactLocks,
} from '../store/shared.js';
import type {
  ArtifactSummary,
  ExtendedArtifactMeta,
  ExtendedProjectManifest,
  NonWebArtifactKind,
} from './contractTypes.js';

export function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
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
): Promise<{ manifest: ExtendedProjectManifest; meta: ExtendedArtifactMeta; isNew: boolean }> {
  assertSafeIdOrBadRequest(artifactId, 'artifactId');
  const manifest = await readExtendedManifestOrThrow(projectId, options.homeDir);
  let meta = manifest.artifacts.find(a => a.id === artifactId);
  const isNew = !meta;

  if (!meta) {
    if (!options.createIfMissing) {
      throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
    }
    assertArtifactIdAvailable(manifest, artifactId);
    const now = new Date().toISOString();
    meta = {
      id: artifactId,
      title: options.defaultTitle?.trim() || artifactId,
      kind: expectedKind,
      createdAt: now,
      updatedAt: now,
    };
  }

  if (options.requireUnlocked) assertArtifactWritable(manifest, meta);
  else assertArtifactNotArchived(meta, 'read');

  if ((meta.kind ?? 'design') !== expectedKind) {
    throw new StoreError(
      400,
      `Artifact "${artifactId}" has kind "${meta.kind}", expected "${expectedKind}".`,
      'UNSUPPORTED_ARTIFACT_KIND',
    );
  }

  return { manifest, meta, isNew };
}

export async function readDomainPayloadOrDefault<T>(
  projectId: string,
  artifactId: string,
  kind: NonWebArtifactKind,
  createDefault: () => T,
  homeDir?: string,
): Promise<T> {
  const parsed = await readTypedArtifactPayload(projectId, artifactId, kind, homeDir);
  return { ...createDefault(), ...parsed };
}

export async function saveDomainPayloadAndMeta(
  ctx: Awaited<ReturnType<typeof loadOrInitDomainArtifactMeta>>,
  payload: object,
  summary: ArtifactSummary,
  homeDir?: string,
  mode?: 'verified-font-merge',
): Promise<void> {
  const meta = { ...ctx.meta, summary, updatedAt: new Date().toISOString() };
  await commitTypedPayload(ctx.manifest, meta, payload, homeDir, mode);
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
