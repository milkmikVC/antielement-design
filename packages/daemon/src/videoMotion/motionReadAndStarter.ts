import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { stampHfIdsInPlace } from '@hyperframes/parsers';
import {
  getArtifactDir,
  getVideoMotionArtifactApiPrefix,
  type ArtifactLocks,
  type ArtifactMeta,
  type CommentItem,
  type MotionArtifactSummary,
  type MotionCompositionOutline,
  type MotionInspectResult,
  type MotionLocks,
  type MotionReleaseSnapshot,
  type MotionRenderJob,
  type MotionVibitMeta,
  type ProjectManifest,
  type ResolvedMotionCommentAnchor,
} from '@antielement/shared';
import {
  assertArtifactNotArchived,
  assertSafeIdOrThrow,
  readArtifactComments,
  readManifestOrThrow,
  StoreError,
  withProjectLock,
  writeFileAtomic,
  writeManifest,
} from '../store/shared.js';
import {
  inspectMotionBrandStatus,
  materializeMotionBrandAssets,
  type MotionBrandSnapshotInspection,
} from './brandMaterializer.js';
import type { MotionEngineDriver } from './engineDriver.js';
import { runMotionInspect } from './inspectAndPatch.js';
import {
  buildMotionPreparedPreviewHtml,
  parseMotionProjectOutline,
  type ParsedMotionProjectOutline,
} from './outlineParser.js';
import {
  buildSignedMotionPreviewBaseUrl,
  getDefaultMotionPreviewTokenSigner,
  type MotionPreviewTokenSigner,
} from './previewAuth.js';
import { getActiveMotionRenderJob } from './renderQueueManager.js';
import { buildMotionStarterFiles } from './starterTemplate.js';
import {
  createDefaultMotionVibitMeta,
  listMotionProjectFiles,
  readMotionLocksForArtifact,
  readMotionVibitMeta,
  type StoredMotionVibitMeta,
  writeMotionLocksForArtifact,
  writeMotionVibitMeta,
} from './storageAndLocks.js';

export {
  enrichCommentsWithMotionAnchors,
  type EnrichedMotionCommentItem,
} from './motionCommentsEnricher.js';


export interface MotionArtifactStateResponse {
  meta: ArtifactMeta;
  motionMeta: MotionVibitMeta;
  revision: number;
  outline: MotionCompositionOutline[];
  files: string[];
  html?: string;
  compositionHtmlMap?: Record<string, string>;
  previewToken: string;
  previewBaseUrl: string;
  preparedPreviewHtml: string;
  brandOutdated: boolean;
  brandStatus: MotionBrandSnapshotInspection;
  resolvedComments: ResolvedMotionCommentAnchor[];
  motionLocks: MotionLocks;
  activeRenderJob: MotionRenderJob | null;
  lastSucceededRender: MotionRenderJob | null;
  releases: MotionReleaseSnapshot[];
}

export function buildMotionSummary(params: {
  motionMeta: StoredMotionVibitMeta;
  parsedOutline: ParsedMotionProjectOutline;
}): MotionArtifactSummary {
  const { motionMeta, parsedOutline } = params;
  const lastSucceeded = motionMeta.renders.find((r) => r.status === 'completed');
  return {
    kind: 'motion',
    width: parsedOutline.width,
    height: parsedOutline.height,
    fps: motionMeta.fps,
    durationSec: parsedOutline.durationSec,
    sceneCount: parsedOutline.sceneCount,
    trackCount: parsedOutline.trackCount,
    revision: motionMeta.revision,
    ...(motionMeta.aspectPreset ? { aspectPreset: motionMeta.aspectPreset } : {}),
    hasAudio: parsedOutline.hasAudio,
    hasCaptions: parsedOutline.hasCaptions,
    ...(lastSucceeded?.outputRelPath ? { latestRenderPath: lastSucceeded.outputRelPath } : {}),
    releaseCount: motionMeta.releases.length,
  };
}

function resolveCommentsAgainstActiveOutline(params: {
  comments: readonly CommentItem[];
  outline: readonly MotionCompositionOutline[];
  activeCompositionIds: ReadonlySet<string>;
  rootSceneStartsSec: ReadonlyMap<string, number>;
  resolveAnchorFn: (
    commentId: string,
    target: NonNullable<CommentItem['anchor']['motion']>,
    compositions: readonly MotionCompositionOutline[],
    rootSceneStartsSec?: ReadonlyMap<string, number>,
  ) => ResolvedMotionCommentAnchor;
}): ResolvedMotionCommentAnchor[] {
  const activeCompositions = params.outline.filter(
    (c) => c.isRoot || params.activeCompositionIds.has(c.compositionId),
  );
  const resolved: ResolvedMotionCommentAnchor[] = [];
  for (const comment of params.comments) {
    if (comment.anchor.motion) {
      resolved.push(
        params.resolveAnchorFn(
          comment.id,
          comment.anchor.motion,
          activeCompositions,
          params.rootSceneStartsSec,
        ),
      );
    }
  }
  return resolved;
}

export async function ensureStarterInitializedUnderLock(params: {
  projectId: string;
  artifactId: string;
  manifest: ProjectManifest;
  metaIndex: number;
  artifactDir: string;
  homeDir?: string;
}): Promise<StoredMotionVibitMeta> {
  const meta = params.manifest.artifacts[params.metaIndex]!;
  await fs.mkdir(params.artifactDir, { recursive: true });
  const existingSummary =
    meta.summary && meta.summary.kind === 'motion' ? meta.summary : undefined;
  const starterFiles = buildMotionStarterFiles({
    title: meta.title || params.artifactId,
    width: existingSummary?.width ?? 1920,
    height: existingSummary?.height ?? 1080,
    fps: existingSummary?.fps ?? 30,
    durationSec: existingSummary?.durationSec ?? 6,
  });

  for (const [relPath, content] of Object.entries(starterFiles)) {
    const absPath = path.join(params.artifactDir, ...relPath.split('/'));
    if (!fsSync.existsSync(absPath)) {
      const toWrite = relPath.endsWith('.html') ? stampHfIdsInPlace(content) : content;
      await writeFileAtomic(absPath, toWrite);
    }
  }

  let motionMeta =
    (await readMotionVibitMeta(params.artifactDir)) ??
    createDefaultMotionVibitMeta({
      width: existingSummary?.width ?? 1920,
      height: existingSummary?.height ?? 1080,
      fps: existingSummary?.fps ?? 30,
      durationSec: existingSummary?.durationSec ?? 6,
    });

  const { motionLocks } = await readMotionLocksForArtifact(
    params.projectId,
    params.artifactId,
    params.manifest,
    meta,
    params.homeDir,
  );
  const brandRes = await materializeMotionBrandAssets({
    projectId: params.projectId,
    artifactId: params.artifactId,
    artifactDir: params.artifactDir,
    motionMeta,
    motionLocks,
    homeDir: params.homeDir,
  });
  if (brandRes.brandSnapshot) {
    motionMeta = { ...motionMeta, brandSnapshot: brandRes.brandSnapshot };
  }

  const parsedOutline = await parseMotionProjectOutline({
    artifactDir: params.artifactDir,
    motionMeta,
    motionLocks,
  });
  motionMeta.width = parsedOutline.width;
  motionMeta.height = parsedOutline.height;
  motionMeta.durationSec = parsedOutline.durationSec;
  motionMeta.rootCompositionId = parsedOutline.rootCompositionId;
  await writeMotionVibitMeta(params.artifactDir, motionMeta);

  meta.summary = buildMotionSummary({ motionMeta, parsedOutline });
  await writeManifest(params.manifest, params.homeDir);
  return motionMeta;
}

export async function ensureMotionArtifactStarterIfEmpty(
  projectId: string,
  artifactId: string,
  homeDir?: string,
): Promise<void> {
  const artifactDir = getArtifactDir(projectId, artifactId, homeDir);
  if (fsSync.existsSync(path.join(artifactDir, 'index.html'))) {
    return;
  }
  await withProjectLock(projectId, homeDir, async () => {
    const manifest = await readManifestOrThrow(projectId, homeDir).catch(() => null);
    if (!manifest) return;
    const idx = manifest.artifacts.findIndex((a) => a.id === artifactId);
    if (idx < 0) return;
    const meta = manifest.artifacts[idx]!;
    if (meta.kind !== 'motion' || meta.archived) return;
    if (!fsSync.existsSync(path.join(artifactDir, 'index.html'))) {
      await ensureStarterInitializedUnderLock({
        projectId,
        artifactId,
        manifest,
        metaIndex: idx,
        artifactDir,
        homeDir,
      });
    }
  });
}

export async function getMotionArtifactState(params: {
  projectId: string;
  artifactId: string;
  baseUrl: string;
  compositionId?: string;
  includeHtml?: boolean;
  homeDir?: string;
  previewSigner?: MotionPreviewTokenSigner;
  resolveAnchorFn: (
    commentId: string,
    target: NonNullable<CommentItem['anchor']['motion']>,
    compositions: readonly MotionCompositionOutline[],
    rootSceneStartsSec?: ReadonlyMap<string, number>,
  ) => ResolvedMotionCommentAnchor;
}): Promise<MotionArtifactStateResponse> {
  assertSafeIdOrThrow(params.projectId, 'projectId');
  assertSafeIdOrThrow(params.artifactId, 'artifactId');
  const artifactDir = getArtifactDir(params.projectId, params.artifactId, params.homeDir);

  return withProjectLock(params.projectId, params.homeDir, async () => {
    const manifest = await readManifestOrThrow(params.projectId, params.homeDir);
    const metaIdx = manifest.artifacts.findIndex((a) => a.id === params.artifactId);
    if (metaIdx < 0) {
      throw new StoreError(
        404,
        `Artifact "${params.artifactId}" not found in project "${params.projectId}".`,
      );
    }
    const meta = manifest.artifacts[metaIdx]!;
    assertArtifactNotArchived(meta, 'open');
    if (meta.kind !== 'motion') {
      throw new StoreError(
        400,
        `Artifact "${params.artifactId}" has kind "${String(meta.kind)}" (expected "motion").`,
        'UNSUPPORTED_ARTIFACT_KIND',
      );
    }

    let motionMeta = await readMotionVibitMeta(artifactDir);
    if (!fsSync.existsSync(path.join(artifactDir, 'index.html')) || !motionMeta) {
      motionMeta = await ensureStarterInitializedUnderLock({
        projectId: params.projectId,
        artifactId: params.artifactId,
        manifest,
        metaIndex: metaIdx,
        artifactDir,
        homeDir: params.homeDir,
      });
    }

    const { motionLocks } = await readMotionLocksForArtifact(
      params.projectId,
      params.artifactId,
      manifest,
      meta,
      params.homeDir,
    );
    const parsedOutline = await parseMotionProjectOutline({
      artifactDir,
      motionMeta,
      motionLocks,
    });
    const files = await listMotionProjectFiles(artifactDir);

    const signer = params.previewSigner ?? getDefaultMotionPreviewTokenSigner();
    const { token: previewToken } = signer.mintToken({
      projectId: params.projectId,
      artifactId: params.artifactId,
    });
    const previewBaseUrl = buildSignedMotionPreviewBaseUrl({
      baseUrl: params.baseUrl,
      projectId: params.projectId,
      artifactId: params.artifactId,
      previewToken,
    });
    const preparedPreviewHtml = await buildMotionPreparedPreviewHtml(
      artifactDir,
      previewBaseUrl,
    );

    const [comments, brandStatus] = await Promise.all([
      readArtifactComments(params.projectId, params.artifactId, params.homeDir),
      inspectMotionBrandStatus({
        projectId: params.projectId,
        artifactId: params.artifactId,
        motionMeta,
        homeDir: params.homeDir,
      }),
    ]);

    const resolvedComments = resolveCommentsAgainstActiveOutline({
      comments,
      outline: parsedOutline.outline,
      activeCompositionIds: parsedOutline.activeCompositionIds,
      rootSceneStartsSec: parsedOutline.rootSceneStartsSec,
      resolveAnchorFn: params.resolveAnchorFn,
    });

    const activeRenderJob = getActiveMotionRenderJob(
      params.projectId,
      params.artifactId,
      params.homeDir,
    );
    const lastSucceededRender =
      motionMeta.renders.find((r) => r.status === 'completed') ?? null;

    let html: string | undefined;
    let compositionHtmlMap: Record<string, string> | undefined;
    if (params.includeHtml !== false) {
      const requestedComp = params.compositionId?.trim()
        ? parsedOutline.outline.find(
            (c) =>
              c.compositionId === params.compositionId!.trim() ||
              c.filePath === params.compositionId!.trim(),
          )
        : parsedOutline.outline.find((c) => c.isRoot) ?? parsedOutline.outline[0];
      if (params.compositionId?.trim() && !requestedComp) {
        throw new StoreError(
          404,
          `Composition "${params.compositionId}" not found in Motion artifact "${params.artifactId}".`,
          'COMPOSITION_NOT_FOUND',
        );
      }
      if (requestedComp) {
        html = await fs.readFile(
          path.join(artifactDir, ...requestedComp.filePath.split('/')),
          'utf8',
        );
      }
      compositionHtmlMap = {};
      for (const c of parsedOutline.outline) {
        compositionHtmlMap[c.compositionId] = await fs.readFile(
          path.join(artifactDir, ...c.filePath.split('/')),
          'utf8',
        );
      }
    }

    const publicMotionMeta: MotionVibitMeta = {
      schemaVersion: 1,
      revision: motionMeta.revision,
      rootCompositionId: parsedOutline.rootCompositionId,
      width: parsedOutline.width,
      height: parsedOutline.height,
      fps: motionMeta.fps,
      durationSec: parsedOutline.durationSec,
      ...(motionMeta.aspectPreset ? { aspectPreset: motionMeta.aspectPreset } : {}),
      ...(motionMeta.brandSnapshot ? { brandSnapshot: motionMeta.brandSnapshot } : {}),
      renders: motionMeta.renders,
      releases: motionMeta.releases,
      createdAt: motionMeta.createdAt,
      updatedAt: motionMeta.updatedAt,
    };

    return {
      meta,
      motionMeta: publicMotionMeta,
      revision: motionMeta.revision,
      outline: parsedOutline.outline,
      files,
      ...(html !== undefined ? { html } : {}),
      ...(compositionHtmlMap ? { compositionHtmlMap } : {}),
      previewToken,
      previewBaseUrl,
      preparedPreviewHtml,
      brandOutdated: brandStatus.brandOutdated,
      brandStatus,
      resolvedComments,
      motionLocks,
      activeRenderJob,
      lastSucceededRender,
      releases: motionMeta.releases,
    };
  });
}

export async function updateMotionArtifactLocks(params: {
  projectId: string;
  artifactId: string;
  input: unknown;
  homeDir?: string;
}): Promise<{ locks: ArtifactLocks; motionLocks: MotionLocks }> {
  assertSafeIdOrThrow(params.projectId, 'projectId');
  assertSafeIdOrThrow(params.artifactId, 'artifactId');

  return withProjectLock(params.projectId, params.homeDir, async () => {
    const manifest = await readManifestOrThrow(params.projectId, params.homeDir);
    const meta = manifest.artifacts.find((a) => a.id === params.artifactId);
    if (!meta) {
      throw new StoreError(
        404,
        `Artifact "${params.artifactId}" not found in project "${params.projectId}".`,
      );
    }
    assertArtifactNotArchived(meta, 'modify locks');
    const { fullLocks, motionLocks } = await writeMotionLocksForArtifact(
      params.projectId,
      params.artifactId,
      params.input,
      params.homeDir,
    );
    return { locks: fullLocks, motionLocks };
  });
}

export async function inspectMotionArtifact(params: {
  projectId: string;
  artifactId: string;
  driver: MotionEngineDriver;
  visualSweep?: boolean;
  sampleCount?: number;
  timestamps?: number[];
  homeDir?: string;
}): Promise<MotionInspectResult> {
  assertSafeIdOrThrow(params.projectId, 'projectId');
  assertSafeIdOrThrow(params.artifactId, 'artifactId');
  const artifactDir = getArtifactDir(params.projectId, params.artifactId, params.homeDir);

  return withProjectLock(params.projectId, params.homeDir, async () => {
    const manifest = await readManifestOrThrow(params.projectId, params.homeDir);
    const metaIdx = manifest.artifacts.findIndex((a) => a.id === params.artifactId);
    if (metaIdx < 0) {
      throw new StoreError(
        404,
        `Artifact "${params.artifactId}" not found in project "${params.projectId}".`,
      );
    }
    const meta = manifest.artifacts[metaIdx]!;
    assertArtifactNotArchived(meta, 'inspect');
    if (meta.kind !== 'motion') {
      throw new StoreError(
        400,
        `Artifact "${params.artifactId}" has kind "${String(meta.kind)}" (expected "motion").`,
        'UNSUPPORTED_ARTIFACT_KIND',
      );
    }

    let motionMeta = await readMotionVibitMeta(artifactDir);
    if (!fsSync.existsSync(path.join(artifactDir, 'index.html')) || !motionMeta) {
      motionMeta = await ensureStarterInitializedUnderLock({
        projectId: params.projectId,
        artifactId: params.artifactId,
        manifest,
        metaIndex: metaIdx,
        artifactDir,
        homeDir: params.homeDir,
      });
    }

    const { motionLocks } = await readMotionLocksForArtifact(
      params.projectId,
      params.artifactId,
      manifest,
      meta,
      params.homeDir,
    );
    const parsedOutline = await parseMotionProjectOutline({
      artifactDir,
      motionMeta,
      motionLocks,
    });
    const projectFiles = await listMotionProjectFiles(artifactDir);

    return runMotionInspect({
      artifactDir,
      revision: motionMeta.revision,
      outline: parsedOutline.outline,
      projectFiles,
      driver: params.driver,
      visualSweep: params.visualSweep,
      sampleCount: params.sampleCount,
      timestamps: params.timestamps,
    });
  });
}


