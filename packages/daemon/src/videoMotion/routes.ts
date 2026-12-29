import type http from 'node:http';
import {
  getArtifactDir,
  VIDEO_MOTION_GLOBAL_API_PREFIX,
  type AiHostId,
  type DaemonWsEvent,
} from '@antielement/shared';
import {
  readArtifactComments,
  readManifestOrThrow,
  StoreError,
} from '../store/shared.js';
import type { MotionEngineDriver } from './engineDriver.js';
import { MotionServiceError } from './errors.js';
import { resolveMotionCommentAnchor } from './index.js';
import { enrichCommentsWithMotionAnchors } from './motionCommentsEnricher.js';
import {
  assertMotionPreviewArtifactKindAllowed,
  authorizeMotionPreviewRequest,
  getDefaultMotionPreviewTokenSigner,
  isMotionArtifactPreviewPathname,
  sendMotionPreviewRejection,
  type MotionPreviewTokenSigner,
} from './previewAuth.js';
import {
  serveHyperframesRuntimeScript,
  serveMotionArtifactPreviewFile,
  setMotionPreviewCorsHeaders,
} from './previewStreaming.js';
import { handleMotionRenderAction } from './renderQueueManager.js';
import { readMotionLocksForArtifact } from './storageAndLocks.js';
import {
  executeMotionMediaOperation,
  getMotionArtifactState,
  inspectMotionArtifact,
  patchMotionArtifact,
  updateMotionArtifactLocks,
  upsertMotionArtifact,
  type PatchMotionArtifactInput,
  type UpsertMotionArtifactInput,
} from './videoMotionService.js';

export {
  buildSignedMotionPreviewBaseUrl,
  createMotionPreviewTokenSigner,
  DEFAULT_MOTION_PREVIEW_TOKEN_TTL_MS,
  isMotionArtifactPreviewPathname,
  type MotionPreviewTokenSigner,
  type MotionPreviewTokenVerification,
} from './previewAuth.js';

export const VIDEO_MOTION_RUNTIME_PATHNAME =
  `${VIDEO_MOTION_GLOBAL_API_PREFIX}/runtime/hyperframe.runtime.iife.js` as const;

export function isPublicMotionPreviewRequest(method: string, pathname: string): boolean {
  if (method === 'OPTIONS' || method === 'GET' || method === 'HEAD') {
    return pathname === VIDEO_MOTION_RUNTIME_PATHNAME;
  }
  return false;
}

export interface VideoMotionRouteContext {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  method: string;
  url: URL;
  pathname: string;
  baseUrl: string;
  homeDir?: string;
  rawOrigin?: string;
  hasValidSessionToken?: boolean;
  isTrustedStudioOrigin?: boolean;
  previewSigner?: MotionPreviewTokenSigner;
  isMcpRequest: boolean;
  mcpHost: AiHostId | null;
  mutationId?: string;
  driver: MotionEngineDriver;
  readJsonBody: (req: http.IncomingMessage, maxBytes?: number) => Promise<Record<string, unknown>>;
  sendJson: (res: http.ServerResponse, statusCode: number, body: unknown) => void;
  broadcast: (event: DaemonWsEvent) => void;
  onMcpOperationDone?: (params: {
    projectId: string;
    artifactId: string;
    operation: string;
  }) => void;
}

function decodeUriPart(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new StoreError(400, `Malformed URI segment "${segment}".`);
  }
}

function sendMotionError(
  ctx: VideoMotionRouteContext,
  err: unknown,
): boolean {
  if (err instanceof MotionServiceError) {
    ctx.sendJson(ctx.res, err.httpStatusCode, {
      error: err.message,
      ...(err.code ? { code: err.code } : {}),
      ...(err.details ?? {}),
    });
    return true;
  }
  return false;
}

async function broadcastReanchoredMotionCommentsIfAny(params: {
  projectId: string;
  artifactId: string;
  homeDir?: string;
  broadcast: (event: DaemonWsEvent) => void;
}): Promise<void> {
  const rawComments = await readArtifactComments(
    params.projectId,
    params.artifactId,
    params.homeDir,
  ).catch(() => []);
  if (rawComments.length === 0) {
    return;
  }
  const enriched = await enrichCommentsWithMotionAnchors({
    projectId: params.projectId,
    artifactId: params.artifactId,
    comments: rawComments,
    homeDir: params.homeDir,
    resolveAnchorFn: resolveMotionCommentAnchor,
  });
  params.broadcast({
    type: 'comments.updated',
    projectId: params.projectId,
    artifactId: params.artifactId,
    comments: enriched.comments,
  });
}

/**
 * Delegated HTTP router for `/api/video-motion/*` and
 * `/api/projects/:projectId/artifacts/:artifactId/video-motion*`.
 * Returns `true` when the request was handled.
 */
export async function tryHandleVideoMotionRoute(
  ctx: VideoMotionRouteContext,
): Promise<boolean> {
  const { method, pathname } = ctx;

  try {
    // 1. Global /api/video-motion/* endpoints
    if (pathname === VIDEO_MOTION_RUNTIME_PATHNAME) {
      if (method === 'OPTIONS') {
        setMotionPreviewCorsHeaders(ctx.res, '*');
        ctx.res.writeHead(204, {
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        ctx.res.end();
        return true;
      }
      if (method === 'GET' || method === 'HEAD') {
        serveHyperframesRuntimeScript(ctx.req, ctx.res);
        return true;
      }
    }

    if (pathname === `${VIDEO_MOTION_GLOBAL_API_PREFIX}/doctor` && method === 'GET') {
      const status = await ctx.driver.toolchain.getStatus();
      ctx.sendJson(ctx.res, 200, status);
      return true;
    }

    if (pathname === `${VIDEO_MOTION_GLOBAL_API_PREFIX}/toolchain/install` && method === 'POST') {
      const initial = await ctx.driver.toolchain.getStatus();
      const status = await ctx.driver.toolchain.ensureInstalled({
        onProgress: (ratio) => {
          ctx.broadcast({
            type: 'motion.toolchain.updated',
            status: {
              ...initial,
              state: ratio >= 1 ? 'verifying' : 'downloading',
              downloadProgressRatio: ratio,
              checkedAt: new Date().toISOString(),
            },
          });
        },
      });
      ctx.broadcast({ type: 'motion.toolchain.updated', status });
      ctx.sendJson(ctx.res, 200, status);
      return true;
    }

    // 2. Artifact-scoped /api/projects/:projectId/artifacts/:artifactId/video-motion* endpoints
    const parts = pathname.split('/').filter(Boolean);
    if (
      parts.length < 6 ||
      parts[0] !== 'api' ||
      parts[1] !== 'projects' ||
      parts[3] !== 'artifacts' ||
      parts[5] !== 'video-motion'
    ) {
      return false;
    }

    const isPreviewRoute = parts[6] === 'preview' || parts[6] === 'preview-s';
    if (isPreviewRoute) {
      try {
        const projectId = decodeUriPart(parts[2]!);
        const artifactId = decodeUriPart(parts[4]!);
        const variant = parts[6] as 'preview' | 'preview-s';
        const signer = ctx.previewSigner ?? getDefaultMotionPreviewTokenSigner();

        let pathToken: string | undefined;
        let rawTail = '';
        if (variant === 'preview-s') {
          const marker = '/video-motion/preview-s/';
          const idx = pathname.indexOf(marker);
          const afterMarker = idx >= 0 ? pathname.slice(idx + marker.length) : '';
          const slashIdx = afterMarker.indexOf('/');
          const rawTokenSeg = slashIdx >= 0 ? afterMarker.slice(0, slashIdx) : afterMarker;
          pathToken = rawTokenSeg ? decodeUriPart(rawTokenSeg) : undefined;
          rawTail = slashIdx >= 0 ? afterMarker.slice(slashIdx + 1) : '';
        } else {
          const marker = '/video-motion/preview/';
          const idx = pathname.indexOf(marker);
          rawTail = idx >= 0 ? pathname.slice(idx + marker.length) : '';
        }

        const auth = authorizeMotionPreviewRequest({
          method,
          variant,
          pathToken,
          url: ctx.url,
          reqHeaders: ctx.req.headers,
          rawOrigin: ctx.rawOrigin,
          hasValidSessionToken: Boolean(ctx.hasValidSessionToken),
          isTrustedStudioOrigin: Boolean(ctx.isTrustedStudioOrigin),
          projectId,
          artifactId,
          signer,
        });
        if (!auth.allowed) {
          sendMotionPreviewRejection(ctx.res, auth.statusCode, auth.message, method);
          return true;
        }

        await assertMotionPreviewArtifactKindAllowed({
          projectId,
          artifactId,
          homeDir: ctx.homeDir,
        });

        const decodedRel = rawTail
          ? rawTail
              .split('/')
              .map((seg) => decodeUriPart(seg))
              .join('/')
          : '';
        const artifactDir = getArtifactDir(projectId, artifactId, ctx.homeDir);
        serveMotionArtifactPreviewFile({
          req: ctx.req,
          res: ctx.res,
          artifactDir,
          rawRelPath: decodedRel,
          corsMode: auth.corsMode,
          allowOrigin: auth.allowOrigin,
        });
        return true;
      } catch (previewErr) {
        if (previewErr instanceof StoreError) {
          const status = (previewErr as unknown as { statusCode: number }).statusCode || 403;
          sendMotionPreviewRejection(ctx.res, status, previewErr.message, method);
          return true;
        }
        sendMotionPreviewRejection(ctx.res, 500, 'Internal preview error.', method);
        return true;
      }
    }

    const projectId = decodeUriPart(parts[2]!);
    const artifactId = decodeUriPart(parts[4]!);

    // /api/projects/:projectId/artifacts/:artifactId/video-motion
    if (parts.length === 6) {
      if (method === 'GET') {
        const compositionId = ctx.url.searchParams.get('compositionId') ?? undefined;
        const includeHtmlParam = ctx.url.searchParams.get('includeHtml');
        const includeHtml = includeHtmlParam !== 'false';
        const state = await getMotionArtifactState({
          projectId,
          artifactId,
          baseUrl: ctx.baseUrl,
          compositionId,
          includeHtml,
          homeDir: ctx.homeDir,
          previewSigner: ctx.previewSigner,
          resolveAnchorFn: resolveMotionCommentAnchor,
        });
        ctx.sendJson(ctx.res, 200, state);
        return true;
      }

      if (method === 'PUT') {
        const body = await ctx.readJsonBody(ctx.req, 32 * 1024 * 1024);
        const author: 'user' | 'agent' = ctx.isMcpRequest
          ? 'agent'
          : body.author === 'agent'
            ? 'agent'
            : 'user';
        const result = await upsertMotionArtifact({
          projectId,
          artifactId,
          input: {
            ...(body as unknown as UpsertMotionArtifactInput),
            author,
          },
          driver: ctx.driver,
          homeDir: ctx.homeDir,
        });
        ctx.broadcast({
          type: 'motion.updated',
          projectId,
          artifactId,
          revision: result.revision,
          updatedAt: result.meta.updatedAt,
          ...(ctx.mutationId ? { mutationId: ctx.mutationId } : {}),
        });
        ctx.broadcast({
          type: 'artifact.updated',
          projectId,
          artifactId,
          updatedAt: result.meta.updatedAt,
          ...(ctx.mutationId ? { mutationId: ctx.mutationId } : {}),
        });
        ctx.broadcast({ type: 'project.updated', projectId, manifest: result.manifest });
        await broadcastReanchoredMotionCommentsIfAny({
          projectId,
          artifactId,
          homeDir: ctx.homeDir,
          broadcast: ctx.broadcast,
        });
        if (ctx.isMcpRequest) {
          ctx.onMcpOperationDone?.({
            projectId,
            artifactId,
            operation: 'upsert_motion_artifact',
          });
        }
        const fullState = await getMotionArtifactState({
          projectId,
          artifactId,
          baseUrl: ctx.baseUrl,
          includeHtml: true,
          homeDir: ctx.homeDir,
          previewSigner: ctx.previewSigner,
          resolveAnchorFn: resolveMotionCommentAnchor,
        });
        ctx.sendJson(ctx.res, 200, {
          ...fullState,
          inspect: result.inspect,
          manifest: result.manifest,
        });
        return true;
      }

      if (method === 'PATCH') {
        const body = await ctx.readJsonBody(ctx.req, 16 * 1024 * 1024);
        const defaultAuthor: 'user' | 'agent' = ctx.isMcpRequest ? 'agent' : 'user';
        const author: 'user' | 'agent' = ctx.isMcpRequest
          ? 'agent'
          : body.author === 'agent'
            ? 'agent'
            : 'user';
        const result = await patchMotionArtifact({
          projectId,
          artifactId,
          input: {
            ...(body as unknown as PatchMotionArtifactInput),
            author,
          },
          defaultAuthor,
          homeDir: ctx.homeDir,
        });
        ctx.broadcast({
          type: 'motion.updated',
          projectId,
          artifactId,
          revision: result.revision,
          updatedAt: result.meta.updatedAt,
          ...(ctx.mutationId ? { mutationId: ctx.mutationId } : {}),
        });
        ctx.broadcast({
          type: 'artifact.updated',
          projectId,
          artifactId,
          updatedAt: result.meta.updatedAt,
          ...(ctx.mutationId ? { mutationId: ctx.mutationId } : {}),
        });
        ctx.broadcast({ type: 'project.updated', projectId, manifest: result.manifest });
        await broadcastReanchoredMotionCommentsIfAny({
          projectId,
          artifactId,
          homeDir: ctx.homeDir,
          broadcast: ctx.broadcast,
        });
        if (ctx.isMcpRequest) {
          ctx.onMcpOperationDone?.({
            projectId,
            artifactId,
            operation: 'patch_motion_composition',
          });
        }
        const postPatchState = await getMotionArtifactState({
          projectId,
          artifactId,
          baseUrl: ctx.baseUrl,
          includeHtml: false,
          homeDir: ctx.homeDir,
          previewSigner: ctx.previewSigner,
          resolveAnchorFn: resolveMotionCommentAnchor,
        });
        ctx.sendJson(ctx.res, 200, {
          ...result,
          previewToken: postPatchState.previewToken,
          previewBaseUrl: postPatchState.previewBaseUrl,
          preparedPreviewHtml: postPatchState.preparedPreviewHtml,
          resolvedComments: postPatchState.resolvedComments,
          motionLocks: postPatchState.motionLocks,
          files: postPatchState.files,
        });
        return true;
      }
    }

    // GET/PUT .../video-motion/locks
    if (parts.length === 7 && parts[6] === 'locks') {
      if (method === 'GET') {
        const manifest = await readManifestOrThrow(projectId, ctx.homeDir);
        const meta = manifest.artifacts.find((a) => a.id === artifactId);
        if (!meta) {
          throw new StoreError(404, `Artifact "${artifactId}" not found in project "${projectId}".`);
        }
        const { fullLocks, motionLocks } = await readMotionLocksForArtifact(
          projectId,
          artifactId,
          manifest,
          meta,
          ctx.homeDir,
        );
        ctx.sendJson(ctx.res, 200, { motionLocks, locks: fullLocks });
        return true;
      }
      if (method === 'PUT') {
        if (ctx.isMcpRequest) {
          ctx.sendJson(ctx.res, 403, {
            error: 'Lock state can only be changed by the user in vibit.',
          });
          return true;
        }
        const body = await ctx.readJsonBody(ctx.req);
        const { locks, motionLocks } = await updateMotionArtifactLocks({
          projectId,
          artifactId,
          input: body,
          homeDir: ctx.homeDir,
        });
        ctx.broadcast({ type: 'locks.updated', projectId, artifactId, locks });
        ctx.sendJson(ctx.res, 200, { motionLocks, locks });
        return true;
      }
    }

    // POST .../video-motion/inspect
    if (parts.length === 7 && parts[6] === 'inspect' && method === 'POST') {
      const body = await ctx.readJsonBody(ctx.req).catch((): Record<string, unknown> => ({}));
      const sampleCount =
        typeof body.sampleCount === 'number'
          ? body.sampleCount
          : typeof body.samples === 'number'
            ? body.samples
            : undefined;
      const timestamps = Array.isArray(body.timestamps)
        ? (body.timestamps as number[])
        : Array.isArray(body.at)
          ? (body.at as number[])
          : undefined;
      const result = await inspectMotionArtifact({
        projectId,
        artifactId,
        driver: ctx.driver,
        visualSweep: body.visualSweep === true,
        sampleCount,
        timestamps,
        homeDir: ctx.homeDir,
      });
      ctx.sendJson(ctx.res, 200, result);
      return true;
    }

    // POST .../video-motion/media
    if (parts.length === 7 && parts[6] === 'media' && method === 'POST') {
      const body = await ctx.readJsonBody(ctx.req, 64 * 1024 * 1024);
      if (ctx.isMcpRequest) {
        body.author = 'agent';
      }
      const outcome = await executeMotionMediaOperation({
        projectId,
        artifactId,
        body,
        driver: ctx.driver,
        homeDir: ctx.homeDir,
      });
      if (outcome.mutatedProject && outcome.meta && outcome.manifest && outcome.revision) {
        ctx.broadcast({
          type: 'motion.updated',
          projectId,
          artifactId,
          revision: outcome.revision,
          updatedAt: outcome.meta.updatedAt,
          ...(ctx.mutationId ? { mutationId: ctx.mutationId } : {}),
        });
        ctx.broadcast({
          type: 'artifact.updated',
          projectId,
          artifactId,
          updatedAt: outcome.meta.updatedAt,
          ...(ctx.mutationId ? { mutationId: ctx.mutationId } : {}),
        });
        ctx.broadcast({ type: 'project.updated', projectId, manifest: outcome.manifest });
        await broadcastReanchoredMotionCommentsIfAny({
          projectId,
          artifactId,
          homeDir: ctx.homeDir,
          broadcast: ctx.broadcast,
        });
      }
      if (ctx.isMcpRequest) {
        ctx.onMcpOperationDone?.({
          projectId,
          artifactId,
          operation: 'manage_motion_media',
        });
      }
      ctx.sendJson(ctx.res, 200, outcome.response);
      return true;
    }

    // POST .../video-motion/renders
    if (parts.length === 7 && parts[6] === 'renders' && method === 'POST') {
      const body = await ctx.readJsonBody(ctx.req);
      const result = await handleMotionRenderAction({
        projectId,
        artifactId,
        homeDir: ctx.homeDir,
        driver: ctx.driver,
        broadcast: ctx.broadcast,
        body,
      });
      ctx.sendJson(ctx.res, 200, result);
      return true;
    }

    return false;
  } catch (err) {
    if (sendMotionError(ctx, err)) {
      return true;
    }
    throw err;
  }
}
