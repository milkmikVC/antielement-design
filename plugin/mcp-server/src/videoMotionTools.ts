import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALL_ARTIFACT_KINDS,
  VIDEO_MOTION_GLOBAL_API_PREFIX,
  getVideoMotionArtifactApiPrefix,
  type ArtifactRef,
  type MotionCompositionOutline,
  type MotionInspectResult,
  type MotionLocks,
  type MotionPatchOp,
  type MotionReleaseSnapshot,
  type MotionRenderJob,
  type MotionToolchainStatus,
  type ResolvedMotionCommentAnchor,
} from '@antielement/shared';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { DaemonHttpError, type createDaemonProxy } from './daemonProxy.js';
import type { PolymorphicToolHelpers } from './polymorphicDomainTools.js';
import { formatMotionSpatiotemporalAnchor, getHostCommandToken } from './ui/motionAnchor.js';

type DaemonProxy = ReturnType<typeof createDaemonProxy>;

const artifactRefSchema = z.object({
  artifactId: z.string().min(1),
  kind: z.enum(ALL_ARTIFACT_KINDS),
  alias: z.string().min(1),
  lastSyncedRevision: z.number().int().nonnegative().optional(),
});

const motionPatchOpSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('set-text'), compositionId: z.string().min(1), hfId: z.string().min(1), text: z.string() }),
  z.object({
    op: z.literal('set-timing'),
    compositionId: z.string().min(1),
    hfId: z.string().min(1),
    startSec: z.number().nonnegative().optional(),
    durationSec: z.number().positive().optional(),
    trackIndex: z.number().int().nonnegative().optional(),
    splitSharedTween: z.boolean().optional(),
  }),
  z.object({ op: z.literal('split-animations'), compositionId: z.string().min(1), hfId: z.string().min(1) }),
  z.object({
    op: z.literal('replace-media'),
    compositionId: z.string().min(1),
    hfId: z.string().min(1),
    mediaSrc: z.string().min(1),
    trimStartSec: z.number().nonnegative().optional(),
    durationSec: z.number().positive().optional(),
  }),
  z.object({
    op: z.literal('set-audio'),
    compositionId: z.string().min(1),
    hfId: z.string().min(1),
    volume: z.number().min(0).max(2).optional(),
    muted: z.boolean().optional(),
    fadeInSec: z.number().nonnegative().optional(),
    fadeOutSec: z.number().nonnegative().optional(),
  }),
  z.object({
    op: z.literal('set-style'),
    compositionId: z.string().min(1),
    hfId: z.string().min(1),
    styles: z.record(z.string().nullable()),
  }),
  z.object({ op: z.literal('replace-composition-file'), filePath: z.string().min(1), html: z.string() }),
]);

export function validateLocalMotionSourcePath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes('\0')) {
    throw new Error('sourcePath must be a non-empty local file path.');
  }
  if (/^https?:\/\//i.test(trimmed)) {
    throw new Error(
      `Remote URLs are not permitted for sourcePath ("${trimmed}"). Download or materialize the file locally first.`,
    );
  }
  const resolved = trimmed.startsWith('file://') ? fileURLToPath(trimmed) : trimmed;
  if (!path.isAbsolute(resolved)) {
    throw new Error(`sourcePath must be an absolute local file path (received "${rawPath}").`);
  }
  return path.normalize(resolved);
}

function buildErrorResult(text: string, structuredContent: Record<string, unknown>): CallToolResult {
  return { isError: true, content: [{ type: 'text', text }], structuredContent };
}

export function formatMotionDaemonError(error: unknown): CallToolResult | null {
  if (!(error instanceof DaemonHttpError)) return null;
  const { statusCode, code, payload, message } = error;
  const base: Record<string, unknown> = { statusCode, ...(code ? { code } : {}), ...(payload ?? {}), error: message };

  if (statusCode === 428 || code === 'RUNTIME_NOT_INSTALLED') {
    return buildErrorResult(
      `[428 RUNTIME_NOT_INSTALLED] ${message} — Tier B Motion runtime (managed Headless Browser + FFmpeg under ~/.vibit/toolchains/motion) is not installed yet. Ask the user to click "Install" in vibit Desktop's Motion Render drawer, or invoke motion_doctor({ install: true }) after explicit user confirmation.`,
      { ...base, code: code ?? 'RUNTIME_NOT_INSTALLED' },
    );
  }
  if (statusCode === 423 || code === 'LOCKED') {
    return buildErrorResult(
      `[423 LOCKED] ${message} — Target Motion artifact, sub-composition, timeline track, or compositionId:hfId element is locked in vibit. Keep locked targets untouched and ask the user to unlock the item in vibit Desktop if they want it changed.`,
      { ...base, code: code ?? 'LOCKED' },
    );
  }
  if (statusCode === 409) {
    if (code === 'SHARED_TWEEN_SPLIT_REQUIRED' || Array.isArray(payload?.animationsLeftBehind)) {
      const left = Array.isArray(payload?.animationsLeftBehind)
        ? ` (animationsLeftBehind: ${(payload.animationsLeftBehind as unknown[]).map(String).join(', ')})`
        : '';
      return buildErrorResult(
        `[409 SHARED_TWEEN_SPLIT_REQUIRED] ${message}${left} — Target clip shares a multi-selector tween (Level B). Retry patch_motion_composition with splitSharedTween: true on set-timing (or run op: "split-animations" first) to split into standalone Level A tweens.`,
        { ...base, code: code ?? 'SHARED_TWEEN_SPLIT_REQUIRED' },
      );
    }
    if (code === 'RENDER_IN_PROGRESS') {
      return buildErrorResult(
        `[409 RENDER_IN_PROGRESS] ${message} — Wait for the active render job to complete or cancel it via render_motion_artifact({ action: "cancel", jobId }).`,
        { ...base, code: 'RENDER_IN_PROGRESS' },
      );
    }
    const curRev = payload?.currentRevision !== undefined ? ` (currentRevision=${String(payload.currentRevision)})` : '';
    const recent =
      Array.isArray(payload?.recentUserPatches) && payload.recentUserPatches.length > 0
        ? ` Recent user edits: ${JSON.stringify(payload.recentUserPatches)}.`
        : '';
    if (code === 'REVISION_REQUIRED') {
      const retryArg =
        payload?.currentRevision !== undefined
          ? `expectedRevision: ${String(payload.currentRevision)}`
          : 'expectedRevision: currentRevision';
      return buildErrorResult(
        `[409 REVISION_REQUIRED] ${message}${curRev}.${recent} Call get_motion_artifact first to read currentRevision and latest HTML, merge user manual changes (recentUserPatches), and retry with ${retryArg}.`,
        { ...base, code: 'REVISION_REQUIRED' },
      );
    }
    return buildErrorResult(
      `[409 VERSION_CONFLICT] ${message}${curRev}.${recent} Re-read get_motion_artifact to fetch the latest revision, preserve user manual workbench edits, and retry with updated expectedRevision.`,
      { ...base, code: code ?? 'VERSION_CONFLICT' },
    );
  }
  return null;
}

function summarizeMotionGetResponse(
  projectId: string,
  artifactId: string,
  data: Record<string, unknown>,
  clientHost: string,
): string {
  const rev = typeof data.revision === 'number' ? data.revision : 0;
  const outline = Array.isArray(data.outline) ? (data.outline as MotionCompositionOutline[]) : [];
  let direct = 0;
  let splittable = 0;
  let scriptBound = 0;
  const coupledClips: string[] = [];
  for (const comp of outline) {
    for (const clip of comp.clips ?? []) {
      if (clip.editability === 'splittable') splittable += 1;
      else if (clip.editability === 'script-bound') scriptBound += 1;
      else direct += 1;
      if (Array.isArray(clip.animationsLeftBehind) && clip.animationsLeftBehind.length > 0) {
        coupledClips.push(`${comp.compositionId}:${clip.hfId}`);
      }
    }
  }
  const parts: string[] = [
    `Motion artifact "${projectId}/${artifactId}" (rev=${rev}, ${outline.length} composition(s); clips: Level A direct=${direct}, Level B splittable=${splittable}, Level C script-bound=${scriptBound}).`,
  ];
  if (coupledClips.length > 0) parts.push(`Shared-tween clips (animationsLeftBehind): [${coupledClips.join(', ')}].`);

  const locks = data.motionLocks as MotionLocks | undefined;
  if (locks) {
    const lockItems: string[] = [];
    if (locks.artifact) lockItems.push('ARTIFACT LOCKED');
    if (locks.compositions?.length) lockItems.push(`compositions=[${locks.compositions.join(', ')}]`);
    if (locks.elements?.length) lockItems.push(`elements=[${locks.elements.join(', ')}]`);
    if (locks.tracks?.length) lockItems.push(`tracks=[${locks.tracks.join(', ')}]`);
    if (lockItems.length > 0) parts.push(`Locks: ${lockItems.join('; ')}.`);
  }

  const brand = data.brandOutdated as { outdated?: boolean; outdatedRefs?: unknown[] } | boolean | undefined;
  if (brand === true || (brand && typeof brand === 'object' && (brand.outdated || (brand.outdatedRefs?.length ?? 0) > 0))) {
    parts.push('Brand snapshot outdated vs upstream refs (preview via manage_motion_media action="preview_brand_sync"; sync only on explicit user opt-in).');
  }
  const activeJob = data.activeRenderJob as MotionRenderJob | null | undefined;
  if (activeJob) {
    parts.push(`Active render: ${activeJob.jobId} (${activeJob.format}, ${activeJob.status}, ${Math.round((activeJob.progressRatio ?? 0) * 100)}%).`);
  }
  const lastRender = data.lastSucceededRender as MotionRenderJob | null | undefined;
  if (lastRender?.outputRelPath) parts.push(`Last render: ${lastRender.outputRelPath} (rev=${lastRender.revision}).`);
  const releases = Array.isArray(data.releases) ? (data.releases as MotionReleaseSnapshot[]) : [];
  if (releases.length > 0) parts.push(`Pinned releases: ${releases.length}.`);

  const resolvedComments = Array.isArray(data.resolvedComments)
    ? (data.resolvedComments as ResolvedMotionCommentAnchor[])
    : [];
  if (resolvedComments.length > 0) {
    const cmd = getHostCommandToken(clientHost, 'design-comments');
    const lines = resolvedComments.map((rc) => `  - (${rc.commentId}) ${formatMotionSpatiotemporalAnchor(rc.target, rc)}`);
    parts.push(`\nSpatiotemporal comments (${resolvedComments.length}, resolve via ${cmd}):\n${lines.join('\n')}`);
  }
  return parts.join(' ');
}

export function registerVideoMotionTools(
  server: McpServer,
  proxy: DaemonProxy,
  helpers: PolymorphicToolHelpers,
): void {
  const { runTool, toolSuccess } = helpers;
  const runMotionTool = (fn: () => Promise<CallToolResult>): Promise<CallToolResult> =>
    runTool(async () => {
      try {
        return await fn();
      } catch (error) {
        const formatted = formatMotionDaemonError(error);
        if (formatted) return formatted;
        throw error;
      }
    });

  server.registerTool(
    'get_motion_artifact',
    {
      title: 'Get Motion Video Artifact Outline, Editability, Locks, Comments & Render State',
      description:
        'Read a Tier 4 kind="motion" HyperFrames artifact: revision, composition & clip outline with Level A/B/C editability (direct / splittable / script-bound) and animationsLeftBehind, brandOutdated status, multi-layer motionLocks, spatiotemporal resolvedComments ([MM:SS.f]), activeRenderJob, lastSucceededRender, releases, and optional raw HTML/files.',
      inputSchema: {
        projectId: z.string().min(1),
        artifactId: z.string().min(1),
        compositionId: z.string().optional().describe('Optional target compositionId (e.g. "root" or "scene-01-hook")'),
        includeHtml: z.boolean().optional().describe('Whether to include composition HTML / files map in the response'),
      },
      annotations: { readOnlyHint: true },
    },
    ({ projectId, artifactId, compositionId, includeHtml }) =>
      runMotionTool(async () => {
        const params = new URLSearchParams();
        if (compositionId) params.set('compositionId', compositionId);
        if (includeHtml !== undefined) params.set('includeHtml', String(includeHtml));
        const qs = params.toString() ? `?${params.toString()}` : '';
        const data = await proxy.requestMotionJson<Record<string, unknown>>(
          `${getVideoMotionArtifactApiPrefix(projectId, artifactId)}${qs}`,
        );
        return toolSuccess(
          summarizeMotionGetResponse(projectId, artifactId, data, proxy.clientHost),
          { projectId, artifactId, ...data },
        );
      }),
  );

  server.registerTool(
    'upsert_motion_artifact',
    {
      title: 'Create or Batch-Update Motion Video Artifact',
      description:
        'Create or batch-update a Tier 4 kind="motion" HyperFrames project (index.html, hyperframes.json, compositions/*.html, BRIEF.md, SCRIPT.md, STORYBOARD.md). Automatically stamps missing data-hf-id attributes, materializes offline brand snapshots into assets/brand/, enforces 423 motionLocks and mandatory 409 expectedRevision concurrency on existing artifacts, and runs static lint + Level A editability checks.',
      inputSchema: {
        projectId: z.string().min(1),
        artifactId: z.string().min(1),
        title: z.string().optional(),
        description: z.string().optional(),
        width: z.number().int().min(120).max(7680).optional().describe('Canvas width in px (e.g. 1920 or 1080)'),
        height: z.number().int().min(120).max(7680).optional().describe('Canvas height in px (e.g. 1080 or 1920)'),
        fps: z.number().min(1).max(120).optional().describe('Playback/render frame rate (e.g. 24, 30, 60)'),
        aspectPreset: z.string().optional().describe('Optional aspect preset label (e.g. "16:9", "9:16", "1:1")'),
        files: z.record(z.string()).describe('Map of relative project file paths to UTF-8 contents'),
        refs: z.array(artifactRefSchema).optional().describe('Optional lower-tier foundation refs'),
        expectedRevision: z
          .number()
          .int()
          .nonnegative()
          .optional()
          .describe('REQUIRED when updating an existing Motion artifact (pass revision from get_motion_artifact; omit ONLY when creating a brand-new artifact)'),
      },
    },
    ({ projectId, artifactId, refs, ...rest }) =>
      runMotionTool(async () => {
        const body: Record<string, unknown> = { ...rest, ...(refs !== undefined ? { refs: refs as ArtifactRef[] } : {}) };
        const data = await proxy.requestMotionJson<Record<string, unknown>>(
          getVideoMotionArtifactApiPrefix(projectId, artifactId),
          { method: 'PUT', body: JSON.stringify(body) },
          60000,
        );
        const rev = data.revision !== undefined ? ` (rev=${String(data.revision)})` : '';
        return toolSuccess(
          `Saved Motion artifact "${projectId}/${artifactId}"${rev} (${Object.keys(rest.files).length} file(s)).`,
          { projectId, artifactId, ...data },
        );
      }),
  );

  server.registerTool(
    'patch_motion_composition',
    {
      title: 'Surgically Patch Motion Composition Copy, Timing, Tweens, Media or File',
      description:
        'Apply surgical patches to a kind="motion" artifact (set-text, set-timing with optional splitSharedTween, split-animations, replace-media, set-audio, set-style, replace-composition-file, or compositionSrc shorthand) while leaving sibling scenes, manual user copy edits, and locked elements byte-for-byte intact.',
      inputSchema: {
        projectId: z.string().min(1),
        artifactId: z.string().min(1),
        patches: z.array(motionPatchOpSchema).optional().describe('Ordered list of structured MotionPatchOp operations'),
        compositionSrc: z
          .object({
            path: z.string().min(1).describe('Relative composition file path, e.g. "compositions/scene-01-hook.html"'),
            html: z.string().describe('Replacement HTML content for that composition file'),
          })
          .optional()
          .describe('Single-composition shorthand mapped to { op: "replace-composition-file", filePath: path, html }'),
        expectedRevision: z
          .number()
          .int()
          .nonnegative()
          .describe('Required optimistic concurrency revision from get_motion_artifact to protect manual user edits'),
      },
    },
    ({ projectId, artifactId, patches, compositionSrc, expectedRevision }) =>
      runMotionTool(async () => {
        const finalPatches: MotionPatchOp[] = [...((patches ?? []) as MotionPatchOp[])];
        if (compositionSrc) {
          finalPatches.push({ op: 'replace-composition-file', filePath: compositionSrc.path, html: compositionSrc.html });
        }
        if (finalPatches.length === 0) {
          throw new Error('patch_motion_composition requires at least one patch in "patches" or a "compositionSrc" shorthand.');
        }
        const data = await proxy.requestMotionJson<Record<string, unknown>>(
          getVideoMotionArtifactApiPrefix(projectId, artifactId),
          {
            method: 'PATCH',
            body: JSON.stringify({
              patches: finalPatches,
              expectedRevision,
              author: 'agent',
            }),
          },
          45000,
        );
        const rev = data.revision !== undefined ? ` -> rev=${String(data.revision)}` : '';
        return toolSuccess(
          `Applied ${finalPatches.length} motion patch(es) to "${projectId}/${artifactId}"${rev}.`,
          { projectId, artifactId, appliedCount: finalPatches.length, ...data },
        );
      }),
  );

  server.registerTool(
    'inspect_motion_artifact',
    {
      title: 'Inspect Motion Artifact Lint, Level A Editability & Headless Visual Sweep',
      description:
        'Run instant static HyperFrames lint + Level A Editability coupling checks (detecting shared multi-selector tweens / animationsLeftBehind and unlocalized remote URLs with zero Tier B dependency), plus optional headless browser visualSweep across hero-frame timestamps.',
      inputSchema: {
        projectId: z.string().min(1),
        artifactId: z.string().min(1),
        visualSweep: z.boolean().optional().describe('Run headless multi-timestamp layout overflow & contrast sweep'),
        sampleCount: z.number().int().min(1).max(60).optional().describe('Number of timestamps to sample during visualSweep'),
        samples: z.number().int().min(1).max(60).optional().describe('Alias for sampleCount'),
        timestamps: z.array(z.number().nonnegative()).optional().describe('Explicit timestamps in seconds to sample (e.g. [2.4, 8.2])'),
        at: z.array(z.number().nonnegative()).optional().describe('Alias for timestamps (hero-frame timestamps in seconds)'),
      },
    },
    ({ projectId, artifactId, visualSweep, sampleCount, samples, timestamps, at }) =>
      runMotionTool(async () => {
        const resolvedSampleCount = sampleCount ?? samples;
        const resolvedTimestamps = timestamps ?? at;
        const body: Record<string, unknown> = {
          ...(visualSweep !== undefined ? { visualSweep } : {}),
          ...(resolvedSampleCount !== undefined ? { sampleCount: resolvedSampleCount } : {}),
          ...(resolvedTimestamps !== undefined ? { timestamps: resolvedTimestamps } : {}),
        };
        const result = await proxy.requestMotionJson<MotionInspectResult & Record<string, unknown>>(
          `${getVideoMotionArtifactApiPrefix(projectId, artifactId)}/inspect`,
          { method: 'POST', body: JSON.stringify(body) },
          90000,
        );
        const issues = Array.isArray(result.issues) ? result.issues : [];
        const errors = issues.filter((i) => i.severity === 'error').length;
        const warnings = issues.filter((i) => i.severity === 'warning').length;
        const ed = result.editabilitySummary;
        const edText = ed ? `Level A=${ed.directCount}, Level B=${ed.splittableCount}, Level C=${ed.scriptBoundCount}` : 'n/a';
        const sweepNote = result.visualSweep
          ? `, visualSweep=${result.visualSweep.sampledTimesSec.length} frame(s), overflows=${result.visualSweep.overflowDetections?.length ?? 0}`
          : '';
        return toolSuccess(
          `Inspected "${projectId}/${artifactId}" (ok=${String(result.ok)}, rev=${String(result.revision ?? 0)}, errors=${errors}, warnings=${warnings}; editability: ${edText}${sweepNote}).`,
          { projectId, artifactId, ...result },
        );
      }),
  );

  server.registerTool(
    'manage_motion_media',
    {
      title: 'Manage Motion Media, Captions, Brand Asset Sync & Delivery Releases',
      description:
        'Import local video/audio/images with immutable content-hashed filenames under assets/media/, import .srt/.vtt captions into assets/captions/transcript.json, trim/transcode clips, preview or sync upstream brand assets into assets/brand/, or pin/restore frozen releases/<releaseId>/ snapshots.',
      inputSchema: {
        projectId: z.string().min(1),
        artifactId: z.string().min(1),
        action: z.enum([
          'import',
          'import_captions',
          'trim_or_transcode',
          'sync_brand_assets',
          'preview_brand_sync',
          'pin_release',
          'restore_release',
          'save_client_probe',
        ]),
        sourcePath: z.string().optional().describe('Absolute local file path on host machine for import / captions / transcode'),
        assetRelPath: z.string().optional().describe('Relative asset path inside the motion artifact'),
        fileName: z.string().optional(),
        contentBase64: z.string().optional(),
        mediaKind: z.enum(['video', 'audio', 'image']).optional(),
        insertTrack: z.boolean().optional(),
        format: z.enum(['srt', 'vtt', 'json']).optional().describe('Caption format when action="import_captions"'),
        content: z.string().optional().describe('Caption file text when action="import_captions"'),
        trimStartSec: z.number().nonnegative().optional(),
        durationSec: z.number().positive().optional(),
        width: z.number().int().positive().optional(),
        height: z.number().int().positive().optional(),
        peaks: z.array(z.number()).optional(),
        insertToComposition: z.boolean().optional(),
        loudnorm: z.boolean().optional(),
        previewOnly: z.boolean().optional().describe('Preview brand asset diff without mutating assets/brand/'),
        jobId: z.string().optional().describe('Optional render jobId to pin when action="pin_release"'),
        label: z.string().optional().describe('Release label when action="pin_release"'),
        note: z.string().optional(),
        releaseId: z.string().optional().describe('Target releaseId when action="restore_release"'),
        expectedRevision: z
          .number()
          .int()
          .nonnegative()
          .optional()
          .describe('Optimistic concurrency revision from get_motion_artifact (required when mutating an existing Motion artifact)'),
      },
    },
    ({ projectId, artifactId, action, sourcePath, format, content, previewOnly, expectedRevision, ...rest }) =>
      runMotionTool(async () => {
        const validatedSourcePath = sourcePath !== undefined ? validateLocalMotionSourcePath(sourcePath) : undefined;
        let resolvedContent = content;
        let resolvedFormat = format;
        if (action === 'import_captions' && resolvedContent === undefined && validatedSourcePath) {
          resolvedContent = await fs.readFile(validatedSourcePath, 'utf8');
          if (!resolvedFormat) {
            const ext = path.extname(validatedSourcePath).toLowerCase();
            resolvedFormat = ext === '.vtt' ? 'vtt' : ext === '.json' ? 'json' : 'srt';
          }
        }
        const effectiveAction = action === 'preview_brand_sync' ? 'sync_brand_assets' : action;
        const effectivePreviewOnly = action === 'preview_brand_sync' ? true : previewOnly;
        const body: Record<string, unknown> = {
          ...rest,
          action: effectiveAction,
          ...(expectedRevision !== undefined ? { expectedRevision } : {}),
          ...(validatedSourcePath && !(action === 'import_captions' && resolvedContent !== undefined)
            ? { sourcePath: validatedSourcePath }
            : {}),
          ...(resolvedFormat !== undefined ? { format: resolvedFormat } : {}),
          ...(resolvedContent !== undefined ? { content: resolvedContent } : {}),
          ...(effectivePreviewOnly !== undefined ? { previewOnly: effectivePreviewOnly } : {}),
        };
        const data = await proxy.requestMotionJson<Record<string, unknown>>(
          `${getVideoMotionArtifactApiPrefix(projectId, artifactId)}/media`,
          { method: 'POST', body: JSON.stringify(body) },
          120000,
        );
        return toolSuccess(`Completed motion media action "${action}" on "${projectId}/${artifactId}".`, {
          projectId,
          artifactId,
          action,
          ...data,
        });
      }),
  );

  server.registerTool(
    'render_motion_artifact',
    {
      title: 'Start, Monitor, List or Cancel Motion Video Render Jobs',
      description:
        'Manage isolated background video renders for a kind="motion" artifact (whole video or single compositionId; formats: mp4, webm-alpha, mov-prores4444 with optional pcm_s24le lossless remux, gif, png-sequence; qualities: draft, standard, high). Renders execute against frozen CoW snapshots.',
      inputSchema: {
        projectId: z.string().min(1),
        artifactId: z.string().min(1),
        action: z.enum(['start', 'status', 'cancel', 'list']).optional().describe('Render queue action (default: "start")'),
        jobId: z.string().optional().describe('Render jobId (required for "status" and "cancel")'),
        compositionId: z.string().optional().describe('Optional sub-composition ID to export individually'),
        format: z.enum(['mp4', 'webm-alpha', 'mov-prores4444', 'gif', 'png-sequence']).optional(),
        quality: z.enum(['draft', 'standard', 'high']).optional(),
        fps: z.number().int().min(1).max(120).optional(),
        audioCodec: z.enum(['aac', 'pcm_s24le', 'none']).optional(),
        pinReleaseOnComplete: z.boolean().optional(),
        releaseLabel: z.string().optional(),
      },
    },
    ({ projectId, artifactId, action, jobId, ...rest }) =>
      runMotionTool(async () => {
        const effectiveAction = action ?? 'start';
        if ((effectiveAction === 'status' || effectiveAction === 'cancel') && !jobId?.trim()) {
          throw new Error(`render_motion_artifact action "${effectiveAction}" requires "jobId".`);
        }
        const data = await proxy.requestMotionJson<Record<string, unknown>>(
          `${getVideoMotionArtifactApiPrefix(projectId, artifactId)}/renders`,
          { method: 'POST', body: JSON.stringify({ action: effectiveAction, ...(jobId ? { jobId } : {}), ...rest }) },
          60000,
        );
        const job = (data.job ?? data) as Partial<MotionRenderJob>;
        const summary =
          effectiveAction === 'list'
            ? `Listed render jobs for "${projectId}/${artifactId}" (${Array.isArray(data.jobs) ? data.jobs.length : 0} job(s)).`
            : `Render action "${effectiveAction}" for "${projectId}/${artifactId}": job=${job.jobId ?? jobId ?? 'n/a'} status=${job.status ?? 'ok'}${job.outputRelPath ? ` output=${job.outputRelPath}` : ''}.`;
        return toolSuccess(summary, { projectId, artifactId, action: effectiveAction, ...data });
      }),
  );

  server.registerTool(
    'motion_doctor',
    {
      title: 'Diagnose or Install Managed Motion Video Toolchain',
      description:
        'Check Tier A (instant preview & timeline editing) and Tier B (~/.vibit/toolchains/motion managed Headless Browser + FFmpeg) readiness, companion worker files, and hardware acceleration. Pass install: true only after user confirmation to trigger Tier B download & SHA-256 verification.',
      inputSchema: {
        install: z.boolean().optional().describe('Set true (after user confirmation) to install managed Tier B toolchain'),
        projectId: z.string().optional().describe('Optional projectId to also run static offline readiness inspection'),
        artifactId: z.string().optional().describe('Optional artifactId to inspect alongside toolchain doctor'),
      },
    },
    ({ install, projectId, artifactId }) =>
      runMotionTool(async () => {
        const status = install
          ? await proxy.requestMotionJson<MotionToolchainStatus>(
              `${VIDEO_MOTION_GLOBAL_API_PREFIX}/toolchain/install`,
              { method: 'POST', body: JSON.stringify({ install: true }) },
              300000,
            )
          : await proxy.requestMotionJson<MotionToolchainStatus>(`${VIDEO_MOTION_GLOBAL_API_PREFIX}/doctor`);
        let artifactInspection: MotionInspectResult | undefined;
        if (projectId && artifactId) {
          artifactInspection = await proxy.requestMotionJson<MotionInspectResult>(
            `${getVideoMotionArtifactApiPrefix(projectId, artifactId)}/inspect`,
            { method: 'POST', body: JSON.stringify({ visualSweep: false }) },
          );
        }
        const tierNote = `Tier A=${status.tierAReady ? 'ready' : 'not-ready'}, Tier B=${status.tierBReady ? 'ready' : `not-ready (${status.state})`}`;
        const guidance = !status.tierBReady
          ? ' To enable video export & headless visualSweep, ask the user to click "Install" in vibit Desktop or confirm running motion_doctor({ install: true }).'
          : '';
        return toolSuccess(`Motion doctor (${tierNote}; dir=${status.toolchainsDir}).${guidance}`, {
          ...status,
          ...(artifactInspection ? { artifactInspection } : {}),
        });
      }),
  );
}
