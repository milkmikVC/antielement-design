import fs from 'node:fs/promises';
import path from 'node:path';
import {
  getArtifactDir,
  getArtifactFontsDir,
  type ArtifactRef,
  type DaemonWsEvent,
  type TypedArtifactKind,
} from '@antielement/shared';
import {
  handleFontArtifactOp,
  handleIconArtifactOp,
  handleLogoArtifactOp,
  handlePaletteArtifactOp,
  resolveLinkedAssetsBundle,
  type LinkedAssetsBundle,
} from '../artifacts/index.js';
import { getArtifact, getProjectManifest, upsertArtifact } from '../store.js';
import { upsertArtifactPayload } from './payloadStore.js';
import {
  isHtmlArtifactKind,
  resolveEffectiveArtifactRefs,
  updateArtifactRefs,
} from './refsValidator.js';
import {
  StoreError,
  assertArtifactNotArchived,
  assertSafeIdOrThrow,
  readManifestOrThrow,
} from './shared.js';

export const DOMAIN_OPS_SEGMENTS = ['icon-ops', 'font-ops', 'palette-ops', 'logo-ops'] as const;
export type DomainOpsRouteSegment = (typeof DOMAIN_OPS_SEGMENTS)[number];

const DOMAIN_KIND_BY_SEGMENT: Record<DomainOpsRouteSegment, TypedArtifactKind> = {
  'icon-ops': 'icon',
  'font-ops': 'font',
  'palette-ops': 'palette',
  'logo-ops': 'logo',
};

const ARTIFACT_FILE_MIME_BY_EXT: Record<string, string> = {
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.ttc': 'font/collection',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

export function isDomainOpsSegment(value: string): value is DomainOpsRouteSegment {
  return (DOMAIN_OPS_SEGMENTS as readonly string[]).includes(value);
}

function stripRawBuffersForJson(value: unknown): unknown {
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return undefined;
  if (Array.isArray(value)) return value.map((item) => stripRawBuffersForJson(item));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (Buffer.isBuffer(v) || v instanceof Uint8Array) continue;
      out[k] = stripRawBuffersForJson(v);
    }
    return out;
  }
  return value;
}

function normalizeDomainBodyAliases(
  domain: DomainOpsRouteSegment,
  op: string,
  rawBody: Record<string, unknown>,
): Record<string, unknown> {
  const body: Record<string, unknown> = { ...rawBody };
  if (domain === 'font-ops') {
    if (op === 'import-file' && body.fileBase64 === undefined) {
      const alt = body.contentBase64 ?? body.fontBase64 ?? body.base64;
      if (typeof alt === 'string' && alt.trim()) body.fileBase64 = alt;
    }
    if (op === 'compile') {
      if (body.gridImageBase64 === undefined && typeof body.imageBase64 === 'string') {
        body.gridImageBase64 = body.imageBase64;
      }
      if (body.gridImagePath === undefined && typeof body.imagePath === 'string') {
        body.gridImagePath = body.imagePath;
      }
    }
  } else if ((domain === 'icon-ops' || domain === 'logo-ops') && op === 'compile') {
    if (body.imageBase64 === undefined && typeof body.gridImageBase64 === 'string') {
      body.imageBase64 = body.gridImageBase64;
    }
    if (body.imagePath === undefined && typeof body.gridImagePath === 'string') {
      body.imagePath = body.gridImagePath;
    }
  } else if (domain === 'palette-ops') {
    if (op === 'generate-ramp' && body.id === undefined && typeof body.rampId === 'string') {
      body.id = body.rampId;
    }
    if (op === 'import-tokens' && body.source === undefined && body.content !== undefined) {
      body.source = body.content;
    }
    if (op === 'export' && body.format === undefined) body.format = 'zip';
  }
  return body;
}

function pickStr(...candidates: unknown[]): string | null {
  for (const item of candidates) {
    if (typeof item === 'string' && item.trim()) return item.trim();
  }
  return null;
}

async function executePersistedCanvasSync(params: {
  projectId: string;
  routeArtifactId: string;
  upstreamKind: 'icon' | 'logo';
  body: Record<string, unknown>;
  mutationId?: string;
  homeDir?: string;
}): Promise<{
  response: Record<string, unknown>;
  broadcasts: DaemonWsEvent[];
  touchedArtifactId: string;
}> {
  const { projectId, routeArtifactId, upstreamKind, body, mutationId, homeDir } = params;
  const manifest = await getProjectManifest(projectId, homeDir);
  const routeMeta = manifest.artifacts.find((a) => a.id === routeArtifactId);
  const explicitTargetId = pickStr(body.targetArtifactId, body.canvasArtifactId);
  const explicitSourceId = pickStr(
    body.sourceArtifactId,
    body.refArtifactId,
    body.iconArtifactId,
    body.logoArtifactId,
  );

  let sourceArtifactId: string;
  let targetCanvasId: string;
  if (explicitTargetId) {
    sourceArtifactId = explicitSourceId ?? routeArtifactId;
    targetCanvasId = explicitTargetId;
  } else if (routeMeta && isHtmlArtifactKind(routeMeta.kind ?? 'design')) {
    targetCanvasId = routeArtifactId;
    const effective = resolveEffectiveArtifactRefs(manifest, routeMeta);
    const candidates = upstreamKind === 'icon' ? effective.icons : effective.logos;
    const rawAlias = pickStr(body.alias)?.replace(/^@/, '');
    const matched = explicitSourceId
      ? candidates.find((r) => r.artifactId === explicitSourceId) ?? { artifactId: explicitSourceId }
      : rawAlias
        ? candidates.find((r) => r.alias === rawAlias)
        : candidates.length === 1
          ? candidates[0]
          : undefined;
    if (!matched) {
      throw new StoreError(
        400,
        `Specify sourceArtifactId or alias for ${upstreamKind} sync-canvas on canvas "${targetCanvasId}".`,
      );
    }
    sourceArtifactId = matched.artifactId;
  } else {
    throw new StoreError(400, `Provide targetArtifactId (or targetHtml) for ${upstreamKind} sync-canvas.`);
  }

  const targetDetail = await getArtifact(projectId, targetCanvasId, homeDir);
  if (targetDetail.meta.locked) {
    throw new StoreError(423, `Target canvas "${targetCanvasId}" is locked.`, 'ARTIFACT_LOCKED');
  }

  const effectiveRefs = resolveEffectiveArtifactRefs(manifest, targetDetail.meta);
  const matchingRef = effectiveRefs.refs.find(
    (r) => r.artifactId === sourceArtifactId && r.kind === upstreamKind,
  );
  const resolvedAlias = pickStr(body.alias)?.replace(/^@/, '') ?? matchingRef?.alias ?? '';
  if (!resolvedAlias) {
    throw new StoreError(
      400,
      `alias is required for ${upstreamKind} sync-canvas (or link "${sourceArtifactId}" in "${targetCanvasId}" refs first).`,
    );
  }

  const opInput: Record<string, unknown> = {
    ...body,
    alias: resolvedAlias,
    targetHtml: typeof body.targetHtml === 'string' ? body.targetHtml : targetDetail.html,
    locks: body.locks ?? targetDetail.locks,
  };
  const syncResult = (
    upstreamKind === 'icon'
      ? await handleIconArtifactOp(projectId, sourceArtifactId, 'sync-canvas', opInput, homeDir)
      : await handleLogoArtifactOp(projectId, sourceArtifactId, 'sync-canvas', opInput, homeDir)
  ) as { html: string; updatedCount: number; syncedRevision: number };

  const expectedUpdatedAt = pickStr(body.expectedUpdatedAt) ?? undefined;
  const savedCanvas = await upsertArtifact(
    projectId,
    targetCanvasId,
    { html: syncResult.html, ...(expectedUpdatedAt ? { expectedUpdatedAt } : {}) },
    homeDir,
  );

  let latestManifest = savedCanvas.manifest;
  let latestMeta = savedCanvas.meta;
  if (latestMeta.refs?.some((r) => r.artifactId === sourceArtifactId && r.kind === upstreamKind)) {
    const nextDirectRefs: ArtifactRef[] = latestMeta.refs.map((r) =>
      r.artifactId === sourceArtifactId && r.kind === upstreamKind
        ? { ...r, lastSyncedRevision: syncResult.syncedRevision }
        : r,
    );
    const refUpdate = await updateArtifactRefs(projectId, targetCanvasId, nextDirectRefs, homeDir);
    latestManifest = refUpdate.manifest;
    latestMeta = refUpdate.meta;
  }

  return {
    response: {
      ...syncResult,
      sourceArtifactId,
      targetArtifactId: targetCanvasId,
      alias: resolvedAlias,
      meta: latestMeta,
    },
    broadcasts: [
      {
        type: 'artifact.updated',
        projectId,
        artifactId: targetCanvasId,
        updatedAt: latestManifest.updatedAt,
        ...(mutationId ? { mutationId } : {}),
      },
      { type: 'project.updated', projectId, manifest: latestManifest },
    ],
    touchedArtifactId: targetCanvasId,
  };
}

export async function executeArtifactDomainOp(params: {
  projectId: string;
  artifactId: string;
  domain: DomainOpsRouteSegment;
  body: Record<string, unknown>;
  mutationId?: string;
  homeDir?: string;
}): Promise<{
  response: Record<string, unknown>;
  broadcasts: DaemonWsEvent[];
  touchedArtifactId: string;
}> {
  const { projectId, artifactId, domain, mutationId, homeDir } = params;
  assertSafeIdOrThrow(projectId, 'projectId');
  assertSafeIdOrThrow(artifactId, 'artifactId');

  const op = pickStr(params.body.op) ?? '';
  if (!op) throw new StoreError(400, `Missing "op" field in ${domain} request body.`);

  const body = normalizeDomainBodyAliases(domain, op, params.body);
  if ((domain === 'icon-ops' || domain === 'logo-ops') && op === 'sync-canvas') {
    const hasArtifactRef = Boolean(
      pickStr(
        body.targetArtifactId,
        body.canvasArtifactId,
        body.sourceArtifactId,
        body.refArtifactId,
        body.iconArtifactId,
        body.logoArtifactId,
      ),
    );
    if (hasArtifactRef || typeof body.targetHtml !== 'string') {
      return executePersistedCanvasSync({
        projectId,
        routeArtifactId: artifactId,
        upstreamKind: domain === 'icon-ops' ? 'icon' : 'logo',
        body,
        mutationId,
        homeDir,
      });
    }
  }

  const beforeManifest = await getProjectManifest(projectId, homeDir);
  const beforeUpdatedAt = beforeManifest.artifacts.find((a) => a.id === artifactId)?.updatedAt;
  const handlers = {
    'icon-ops': handleIconArtifactOp,
    'font-ops': handleFontArtifactOp,
    'palette-ops': handlePaletteArtifactOp,
    'logo-ops': handleLogoArtifactOp,
  } as const;
  const rawResult = await handlers[domain](projectId, artifactId, op, body, homeDir);

  let afterManifest = await getProjectManifest(projectId, homeDir);
  let afterMeta = afterManifest.artifacts.find((a) => a.id === artifactId);
  if (!afterMeta && op === 'prepare') {
    const created = await upsertArtifactPayload(
      projectId,
      artifactId,
      {
        kind: DOMAIN_KIND_BY_SEGMENT[domain],
        title: pickStr(body.title) ?? artifactId,
        payload: { schemaVersion: 1 },
      },
      homeDir,
    );
    afterManifest = created.manifest;
    afterMeta = created.meta;
  }

  const broadcasts: DaemonWsEvent[] =
    afterMeta && afterMeta.updatedAt !== beforeUpdatedAt
      ? [
          {
            type: 'artifact.updated',
            projectId,
            artifactId,
            updatedAt: afterManifest.updatedAt,
            ...(mutationId ? { mutationId } : {}),
          },
          { type: 'project.updated', projectId, manifest: afterManifest },
        ]
      : [];

  const sanitized = stripRawBuffersForJson(rawResult);
  const response =
    sanitized && typeof sanitized === 'object' && !Array.isArray(sanitized)
      ? (sanitized as Record<string, unknown>)
      : { result: sanitized };
  return { response, broadcasts, touchedArtifactId: artifactId };
}

export async function getArtifactLinkedAssetsBundle(params: {
  projectId: string;
  artifactId: string;
  baseUrl?: string;
  inlineBase64?: boolean;
  homeDir?: string;
}): Promise<LinkedAssetsBundle> {
  assertSafeIdOrThrow(params.projectId, 'projectId');
  assertSafeIdOrThrow(params.artifactId, 'artifactId');
  return resolveLinkedAssetsBundle(params.projectId, params.artifactId, {
    homeDir: params.homeDir,
    daemonBaseUrl: params.baseUrl,
    inlineBase64: params.inlineBase64 ?? true,
  });
}

export async function readDomainArtifactFileBinary(
  projectId: string,
  artifactId: string,
  fileName: string,
  homeDir?: string,
): Promise<{ buffer: Buffer; mimeType: string }> {
  assertSafeIdOrThrow(projectId, 'projectId');
  assertSafeIdOrThrow(artifactId, 'artifactId');
  const cleanName = path.posix.basename(fileName.replace(/\\/g, '/'));
  if (!fileName || cleanName !== fileName || cleanName.startsWith('.') || cleanName.includes('..')) {
    throw new StoreError(400, `Invalid artifact file name "${fileName}".`);
  }
  const ext = path.posix.extname(cleanName).toLowerCase();
  const mimeType = ARTIFACT_FILE_MIME_BY_EXT[ext];
  if (!mimeType) throw new StoreError(400, `Unsupported artifact asset extension "${ext}".`);

  const manifest = await readManifestOrThrow(projectId, homeDir);
  const meta = manifest.artifacts.find((a) => a.id === artifactId);
  if (!meta) throw new StoreError(404, `Artifact "${artifactId}" not found in "${projectId}".`);
  assertArtifactNotArchived(meta, 'read artifact files');

  const candidatePaths = [
    path.join(getArtifactDir(projectId, artifactId, homeDir), 'files', cleanName),
    path.join(getArtifactFontsDir(projectId, artifactId, homeDir), cleanName),
  ];
  for (const absPath of candidatePaths) {
    const buf = await fs.readFile(absPath).catch((err) =>
      (err as NodeJS.ErrnoException).code === 'ENOENT' ? null : Promise.reject(err),
    );
    if (buf) return { buffer: buf, mimeType };
  }
  throw new StoreError(404, `File "${cleanName}" not found in artifact "${artifactId}".`);
}
