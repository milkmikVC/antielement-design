import fsSync from 'node:fs';
import path from 'node:path';
import {
  getArtifactDir,
  type ArtifactMeta,
  type MotionLocks,
  type ProjectManifest,
} from '@antielement/shared';
import {
  assertArtifactNotArchived,
  assertSafeIdOrThrow,
  readManifestOrThrow,
  StoreError,
  withProjectLock,
  writeFileAtomic,
  writeManifest,
} from '../store/shared.js';
import { materializeMotionBrandAssets } from './brandMaterializer.js';
import { applyCaptionsToMotionProject } from './captionsRenderer.js';
import type { MotionEngineDriver } from './engineDriver.js';
import { createVersionConflictError, MotionServiceError } from './errors.js';
import {
  importMotionMediaAsset,
  parseCaptionsToTranscript,
  restoreMotionDeliveryRelease,
  saveClientMediaProbe,
  sealMotionDeliveryRelease,
  trimOrTranscodeMotionMedia,
} from './mediaAndReleases.js';
import {
  buildMotionSummary,
  ensureStarterInitializedUnderLock,
} from './motionReadAndStarter.js';
import { parseMotionProjectOutline } from './outlineParser.js';
import {
  assertMotionArtifactUnlocked,
  readMotionLocksForArtifact,
  readMotionVibitMeta,
  writeMotionVibitMeta,
} from './storageAndLocks.js';

function createMotionLockedErrorForRestore(motionLocks: MotionLocks): StoreError {
  const target =
    motionLocks.compositions[0] ??
    motionLocks.elements[0] ??
    `track-${motionLocks.tracks[0] ?? 0}`;
  return new StoreError(
    423,
    `Cannot restore release while "${target}" is locked. Unlock items in vibit first.`,
    'COMPOSITION_LOCKED',
  );
}

export async function executeMotionMediaOperation(params: {
  projectId: string;
  artifactId: string;
  body: Record<string, unknown>;
  driver: MotionEngineDriver;
  homeDir?: string;
}): Promise<{
  response: Record<string, unknown>;
  mutatedProject: boolean;
  manifest?: ProjectManifest;
  meta?: ArtifactMeta;
  revision?: number;
}> {
  assertSafeIdOrThrow(params.projectId, 'projectId');
  assertSafeIdOrThrow(params.artifactId, 'artifactId');
  const action = typeof params.body.action === 'string' ? params.body.action.trim() : '';
  if (!action) {
    throw new StoreError(400, 'Motion media endpoint requires an "action" string.');
  }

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
    assertArtifactNotArchived(meta, 'manage media');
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

    const isAgentCaller = params.body.author === 'agent';
    const isMutatingMediaAction =
      action === 'import' ||
      action === 'import_captions' ||
      action === 'trim_or_transcode' ||
      action === 'restore_release' ||
      (action === 'sync_brand_assets' && params.body.previewOnly !== true) ||
      (action === 'save_client_probe' && params.body.insertToComposition === true);

    if (
      isAgentCaller &&
      isMutatingMediaAction &&
      (typeof params.body.expectedRevision !== 'number' ||
        !Number.isInteger(params.body.expectedRevision))
    ) {
      throw new MotionServiceError(
        409,
        `Agent media mutation "${action}" on Motion artifact "${params.artifactId}" requires integer "expectedRevision" (currentRevision=${motionMeta.revision}).`,
        'REVISION_REQUIRED',
        {
          currentRevision: motionMeta.revision,
          recentUserPatches: motionMeta.recentUserPatches ?? [],
        },
      );
    }

    if (
      typeof params.body.expectedRevision === 'number' &&
      Number.isInteger(params.body.expectedRevision) &&
      params.body.expectedRevision !== motionMeta.revision
    ) {
      const deltas = (motionMeta.recentUserPatches ?? []).filter(
        (p) => p.revision > (params.body.expectedRevision as number),
      );
      throw createVersionConflictError({
        artifactId: params.artifactId,
        expectedRevision: params.body.expectedRevision,
        currentRevision: motionMeta.revision,
        recentUserPatches: deltas,
      });
    }

    const commitMutation = async (): Promise<void> => {
      const now = new Date().toISOString();
      motionMeta!.revision += 1;
      motionMeta!.updatedAt = now;
      const parsedOutline = await parseMotionProjectOutline({
        artifactDir,
        motionMeta: motionMeta!,
        motionLocks,
      });
      motionMeta!.width = parsedOutline.width;
      motionMeta!.height = parsedOutline.height;
      motionMeta!.durationSec = parsedOutline.durationSec;
      await writeMotionVibitMeta(artifactDir, motionMeta!);
      meta.updatedAt = now;
      meta.summary = buildMotionSummary({ motionMeta: motionMeta!, parsedOutline });
      manifest.updatedAt = now;
      await writeManifest(manifest, params.homeDir);
    };

    if (action === 'import') {
      assertMotionArtifactUnlocked(manifest, meta, motionLocks);
      const parsedBefore = await parseMotionProjectOutline({
        artifactDir,
        motionMeta,
        motionLocks,
      });
      const targetCompId =
        typeof params.body.compositionId === 'string' && params.body.compositionId.trim()
          ? params.body.compositionId.trim()
          : parsedBefore.rootCompositionId;
      const targetComp =
        parsedBefore.outline.find(
          (c) => c.compositionId === targetCompId || c.filePath === targetCompId,
        ) ?? parsedBefore.outline[0];

      const res = await importMotionMediaAsset({
        artifactDir,
        sourcePath: typeof params.body.sourcePath === 'string' ? params.body.sourcePath : undefined,
        fileName: typeof params.body.fileName === 'string' ? params.body.fileName : undefined,
        contentBase64:
          typeof params.body.contentBase64 === 'string' ? params.body.contentBase64 : undefined,
        mediaKind: params.body.mediaKind as 'video' | 'audio' | 'image' | undefined,
        insertTrack: params.body.insertTrack === true,
        compositionRelPath: targetComp?.filePath ?? 'index.html',
        compositionId: targetComp?.compositionId ?? 'root',
        startSec: typeof params.body.startSec === 'number' ? params.body.startSec : undefined,
        durationSec:
          typeof params.body.durationSec === 'number' ? params.body.durationSec : undefined,
        trackIndex:
          typeof params.body.trackIndex === 'number' ? params.body.trackIndex : undefined,
        motionLocks,
        driver: params.driver,
      });
      await commitMutation();
      return {
        response: { ok: true, ...res, revision: motionMeta.revision },
        mutatedProject: true,
        manifest,
        meta,
        revision: motionMeta.revision,
      };
    }

    if (action === 'save_client_probe') {
      assertMotionArtifactUnlocked(manifest, meta, motionLocks);
      const parsedBefore = await parseMotionProjectOutline({
        artifactDir,
        motionMeta,
        motionLocks,
      });
      const targetCompId =
        typeof params.body.compositionId === 'string' && params.body.compositionId.trim()
          ? params.body.compositionId.trim()
          : parsedBefore.rootCompositionId;
      const targetComp =
        parsedBefore.outline.find(
          (c) => c.compositionId === targetCompId || c.filePath === targetCompId,
        ) ?? parsedBefore.outline[0];

      const res = await saveClientMediaProbe({
        artifactDir,
        assetRelPath: typeof params.body.assetRelPath === 'string' ? params.body.assetRelPath : '',
        durationSec: Number(params.body.durationSec),
        width: typeof params.body.width === 'number' ? params.body.width : undefined,
        height: typeof params.body.height === 'number' ? params.body.height : undefined,
        peaks: Array.isArray(params.body.peaks) ? (params.body.peaks as number[]) : undefined,
        insertToComposition: params.body.insertToComposition === true,
        compositionRelPath: targetComp?.filePath ?? 'index.html',
        compositionId: targetComp?.compositionId ?? 'root',
        startSec: typeof params.body.startSec === 'number' ? params.body.startSec : undefined,
        trackIndex:
          typeof params.body.trackIndex === 'number' ? params.body.trackIndex : undefined,
        motionLocks,
      });
      if (res.insertedHfIds.length > 0) {
        await commitMutation();
      }
      return {
        response: { ok: true, ...res, revision: motionMeta.revision },
        mutatedProject: res.insertedHfIds.length > 0,
        manifest,
        meta,
        revision: motionMeta.revision,
      };
    }

    if (action === 'import_captions') {
      assertMotionArtifactUnlocked(manifest, meta, motionLocks);
      const formatRaw =
        typeof params.body.format === 'string' ? params.body.format.toLowerCase() : 'srt';
      if (formatRaw !== 'srt' && formatRaw !== 'vtt' && formatRaw !== 'json') {
        throw new StoreError(400, 'import_captions "format" must be "srt", "vtt", or "json".');
      }
      const content = typeof params.body.content === 'string' ? params.body.content : '';
      const transcript = parseCaptionsToTranscript(formatRaw, content);
      const transcriptRelPath = 'assets/captions/transcript.json';
      await writeFileAtomic(
        path.join(artifactDir, ...transcriptRelPath.split('/')),
        JSON.stringify(transcript, null, 2) + '\n',
      );
      const captionOutcome = await applyCaptionsToMotionProject({
        artifactDir,
        cues: transcript.cues,
        motionMeta,
        motionLocks,
        forceManagedOverlay: params.body.forceManagedOverlay === true,
      });
      await commitMutation();
      return {
        response: {
          ok: true,
          transcriptRelPath,
          cueCount: transcript.cues.length,
          captionCount: transcript.cues.length,
          captionRenderMode: captionOutcome.captionRenderMode,
          ...(captionOutcome.captionCompositionPath
            ? { captionCompositionPath: captionOutcome.captionCompositionPath }
            : {}),
          ...(captionOutcome.mountedClipId
            ? { mountedClipId: captionOutcome.mountedClipId }
            : {}),
          transcript,
          revision: motionMeta.revision,
        },
        mutatedProject: true,
        manifest,
        meta,
        revision: motionMeta.revision,
      };
    }

    if (action === 'trim_or_transcode') {
      assertMotionArtifactUnlocked(manifest, meta, motionLocks);
      const res = await trimOrTranscodeMotionMedia({
        artifactDir,
        assetRelPath: typeof params.body.assetRelPath === 'string' ? params.body.assetRelPath : undefined,
        sourcePath: typeof params.body.sourcePath === 'string' ? params.body.sourcePath : undefined,
        trimStartSec: typeof params.body.trimStartSec === 'number' ? params.body.trimStartSec : undefined,
        durationSec: typeof params.body.durationSec === 'number' ? params.body.durationSec : undefined,
        loudnorm: params.body.loudnorm === true,
        driver: params.driver,
      });
      await commitMutation();
      return {
        response: { ok: true, ...res, revision: motionMeta.revision },
        mutatedProject: true,
        manifest,
        meta,
        revision: motionMeta.revision,
      };
    }

    if (action === 'sync_brand_assets' || action === 'preview_brand_sync') {
      const previewOnly = action === 'preview_brand_sync' || params.body.previewOnly === true;
      if (!previewOnly) {
        assertMotionArtifactUnlocked(manifest, meta, motionLocks);
      }
      const syncRes = await materializeMotionBrandAssets({
        projectId: params.projectId,
        artifactId: params.artifactId,
        artifactDir,
        motionMeta,
        motionLocks,
        previewOnly,
        homeDir: params.homeDir,
      });
      if (!previewOnly && syncRes.brandSnapshot) {
        motionMeta.brandSnapshot = syncRes.brandSnapshot;
        await commitMutation();
      }
      const previewDiff = syncRes.outdatedBrandRefs.map((r) => ({
        artifactId: r.artifactId,
        kind: r.kind,
        alias: r.alias,
        previousRevision: r.previousRevision,
        currentRevision: r.currentRevision,
        summary: `${r.kind}:${r.alias} rev ${r.previousRevision} -> ${r.currentRevision}`,
      }));
      return {
        response: {
          ok: true,
          ...syncRes,
          syncedFiles: syncRes.writtenFiles,
          previewDiff,
          revision: motionMeta.revision,
        },
        mutatedProject: !previewOnly,
        manifest,
        meta,
        revision: motionMeta.revision,
      };
    }

    if (action === 'pin_release') {
      const label = typeof params.body.label === 'string' ? params.body.label : '';
      const note = typeof params.body.note === 'string' ? params.body.note : undefined;
      const jobId = typeof params.body.jobId === 'string' ? params.body.jobId.trim() : '';
      const matchedJob = jobId
        ? motionMeta.renders.find((r) => r.jobId === jobId) ?? null
        : motionMeta.renders.find((r) => r.status === 'completed') ?? null;
      if (jobId && !matchedJob) {
        throw new StoreError(404, `Render job "${jobId}" not found.`);
      }
      const release = await sealMotionDeliveryRelease({
        artifactDir,
        motionMeta,
        label,
        note,
        job: matchedJob,
        requestedReleaseId:
          typeof params.body.releaseId === 'string' ? params.body.releaseId : undefined,
      });
      const now = new Date().toISOString();
      motionMeta.releases.unshift(release);
      motionMeta.updatedAt = now;
      await writeMotionVibitMeta(artifactDir, motionMeta);

      const parsedOutline = await parseMotionProjectOutline({
        artifactDir,
        motionMeta,
        motionLocks,
      });
      meta.summary = buildMotionSummary({ motionMeta, parsedOutline });
      meta.updatedAt = now;
      manifest.updatedAt = now;
      await writeManifest(manifest, params.homeDir);

      return {
        response: {
          ok: true,
          release,
          releases: motionMeta.releases,
          revision: motionMeta.revision,
        },
        mutatedProject: true,
        manifest,
        meta,
        revision: motionMeta.revision,
      };
    }

    if (action === 'restore_release') {
      assertMotionArtifactUnlocked(manifest, meta, motionLocks);
      if (
        motionLocks.compositions.length > 0 ||
        motionLocks.elements.length > 0 ||
        motionLocks.tracks.length > 0
      ) {
        throw createMotionLockedErrorForRestore(motionLocks);
      }
      const releaseId =
        typeof params.body.releaseId === 'string' ? params.body.releaseId.trim() : '';
      const { restoredFiles } = await restoreMotionDeliveryRelease({
        artifactDir,
        releaseId,
      });
      await commitMutation();
      return {
        response: {
          ok: true,
          releaseId,
          restoredFiles,
          syncedFiles: restoredFiles,
          releases: motionMeta.releases,
          revision: motionMeta.revision,
        },
        mutatedProject: true,
        manifest,
        meta,
        revision: motionMeta.revision,
      };
    }

    throw new StoreError(400, `Unsupported Motion media action "${action}".`);
  });
}
