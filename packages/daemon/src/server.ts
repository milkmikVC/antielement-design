import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, WebSocket } from 'ws';
import {
  type ArtifactLocks,
  APP_VERSION,
  SUPPORTED_LOCALES,
  type ActiveStudioContext,
  type CreateCommentInput,
  type CreateProjectInput,
  type DaemonInfo,
  type DaemonWsEvent,
  type DesignSystemTokenPatch,
  type ImportArtifactInput,
  type OpenArtifactResult,
  type PatchArtifactFrameInput,
  type StudioActiveView,
  type SupportedLocale,
  type UpdateArtifactMetaInput,
  type UpdateCommentInput,
  type UpdateProjectInput,
  type UpsertArtifactInput,
  type UpsertDesignSystemPackageInput,
} from '@antielement/shared';
import { importClaudeArtifact } from './importer.js';
import {
  StoreError,
  createComment,
  createProject,
  deleteArtifact,
  deleteComment,
  deleteProject,
  ensureGlobalDirs,
  getArtifact,
  getArtifactDesignSystem,
  getArtifactLocks,
  getDesignSystem,
  getProjectDesignSystemPackage,
  getProjectManifest,
  getProjectSnapshot,
  isProjectDesignSystemLocked,
  listComments,
  listProjects,
  patchArtifactEditMode,
  patchArtifactFrame,
  patchDesignSystemToken,
  readDesignSystemFile,
  readStudioSettings,
  removeDaemonInfo,
  updateArtifactMeta,
  updateComment,
  updateProject,
  upsertArtifact,
  upsertArtifactLocks,
  upsertDesignSystem,
  upsertDesignSystemPackage,
  writeDaemonInfo,
  writeStudioSettings,
} from './store.js';

export const DAEMON_VERSION = APP_VERSION;

const MAX_JSON_BODY_BYTES = 10 * 1024 * 1024;
const ARTIFACT_RAW_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:;";

export interface StartDaemonOptions {
  port?: number;
  host?: string;
  homeDir?: string;
}

export interface DaemonInstance {
  info: DaemonInfo;
  broadcast: (event: DaemonWsEvent) => void;
  close: () => Promise<void>;
}

class HttpRequestError extends Error {
  readonly statusCode: 400 | 403 | 413;

  constructor(statusCode: 400 | 403 | 413, message: string) {
    super(message);
    this.name = 'HttpRequestError';
    this.statusCode = statusCode;
  }
}

function setCorsHeaders(res: http.ServerResponse): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function sendJson(res: http.ServerResponse, statusCode: number, body: unknown): void {
  setCorsHeaders(res);
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function sendHtml(res: http.ServerResponse, statusCode: number, html: string): void {
  setCorsHeaders(res);
  res.writeHead(statusCode, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': Buffer.byteLength(html),
    'Content-Security-Policy': ARTIFACT_RAW_CSP,
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(html);
}

async function readJsonBody(
  req: http.IncomingMessage,
  maxBytes = MAX_JSON_BODY_BYTES,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > maxBytes) {
      throw new HttpRequestError(413, `Request body exceeds ${maxBytes} bytes limit.`);
    }
    chunks.push(buf);
  }

  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (raw.length === 0) {
    return {};
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new HttpRequestError(
      400,
      `Invalid JSON request body: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new HttpRequestError(400, 'Request body must be a JSON object.');
  }

  return parsed as Record<string, unknown>;
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new HttpRequestError(400, `Malformed URI segment "${segment}".`);
  }
}

/**
 * Starts the local HTTP + WebSocket Daemon and registers its port/PID in daemon.json.
 */
export async function startDaemon(options: StartDaemonOptions = {}): Promise<DaemonInstance> {
  const host = options.host ?? '127.0.0.1';
  const requestedPort = options.port ?? 0;
  const homeDir = options.homeDir;
  const startedAtMs = Date.now();

  await ensureGlobalDirs(homeDir);

  let info: DaemonInfo | null = null;
  let wss!: WebSocketServer;
  let activeContext: ActiveStudioContext | null = null;
  let persistedLocale: SupportedLocale | undefined = (await readStudioSettings(homeDir))?.locale;
  let lastMcpSeenAt: string | null = null;
  let lastMcpBroadcastMs = 0;

  const broadcast = (event: DaemonWsEvent): void => {
    if (!wss) {
      return;
    }
    const encoded = JSON.stringify(event);
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(encoded);
      }
    }
  };

  const handleRequest = async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> => {
    const method = (req.method ?? 'GET').toUpperCase();
    if (method === 'OPTIONS') {
      setCorsHeaders(res);
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url ?? '/', `http://${host}`);
    const pathname = url.pathname;

    if (req.headers['x-antielement-client'] === 'antigravity-mcp') {
      const nowMs = Date.now();
      const firstConnect = lastMcpSeenAt === null;
      lastMcpSeenAt = new Date(nowMs).toISOString();
      if (firstConnect || nowMs - lastMcpBroadcastMs >= 5000) {
        lastMcpBroadcastMs = nowMs;
        broadcast({ type: 'mcp.connected', lastSeenAt: lastMcpSeenAt });
      }
    }

    if (method === 'GET' && pathname === '/healthz') {
      sendJson(res, 200, {
        ok: true,
        pid: process.pid,
        port: info?.port ?? requestedPort,
        version: DAEMON_VERSION,
        uptimeMs: Date.now() - startedAtMs,
        mcpLastSeenAt: lastMcpSeenAt,
      });
      return;
    }

    if (pathname === '/api/studio/context') {
      if (method === 'GET') {
        sendJson(res, 200, {
          context: activeContext,
          ...(persistedLocale ? { locale: persistedLocale } : {}),
        });
        return;
      }
      if (method === 'PUT') {
        const body = await readJsonBody(req);
        const nextProjectId =
          typeof body.projectId === 'string' && body.projectId.trim() ? body.projectId.trim() : null;
        const nextArtifactId =
          typeof body.artifactId === 'string' && body.artifactId.trim() ? body.artifactId.trim() : null;
        const nextFrameId =
          typeof body.frameId === 'string' && body.frameId.trim() ? body.frameId.trim() : null;
        const rawView = body.view;
        let nextView: StudioActiveView = nextProjectId && nextArtifactId ? 'canvas' : 'home';
        if (rawView === 'home' || rawView === 'canvas' || rawView === 'full-window') {
          nextView = rawView;
        } else if (rawView !== undefined) {
          throw new HttpRequestError(400, 'Invalid "view" in studio context.');
        }
        if (body.locale !== undefined) {
          if (
            typeof body.locale !== 'string' ||
            !(SUPPORTED_LOCALES as readonly string[]).includes(body.locale)
          ) {
            throw new HttpRequestError(400, 'Invalid "locale" in studio context.');
          }
          persistedLocale = body.locale as SupportedLocale;
          await writeStudioSettings({ locale: persistedLocale }, homeDir);
        }
        activeContext = {
          view: nextView,
          projectId: nextProjectId,
          artifactId: nextArtifactId,
          frameId: nextFrameId,
          ...(persistedLocale ? { locale: persistedLocale } : {}),
          updatedAt: new Date().toISOString(),
        };
        sendJson(res, 200, { context: activeContext });
        return;
      }
    }

    if (pathname === '/api/studio/open' && method === 'POST') {
      const body = await readJsonBody(req);
      const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';
      const artifactId = typeof body.artifactId === 'string' ? body.artifactId.trim() : '';
      const frameId =
        typeof body.frameId === 'string' && body.frameId.trim() ? body.frameId.trim() : null;
      const focusWindow = body.focusWindow === true;

      if (!projectId || !artifactId) {
        throw new HttpRequestError(400, '"projectId" and "artifactId" are required.');
      }

      const manifest = await getProjectManifest(projectId, homeDir);
      const artifact = manifest.artifacts.find((a) => a.id === artifactId);
      if (!artifact) {
        throw new StoreError(
          404,
          `Artifact "${artifactId}" not found in project "${projectId}".`,
        );
      }

      const alreadyActive = Boolean(
        activeContext &&
          (activeContext.view === 'canvas' || activeContext.view === 'full-window') &&
          activeContext.projectId === projectId &&
          activeContext.artifactId === artifactId,
      );

      let connectedClients = 0;
      if (wss) {
        for (const client of wss.clients) {
          if (client.readyState === WebSocket.OPEN) {
            connectedClients += 1;
          }
        }
      }

      broadcast({
        type: 'studio.openArtifact',
        projectId,
        artifactId,
        ...(frameId ? { frameId } : {}),
        ...(focusWindow ? { focusWindow: true } : {}),
        manifest,
      });

      if (connectedClients > 0 && !alreadyActive) {
        activeContext = {
          view: 'canvas',
          projectId,
          artifactId,
          frameId: frameId ?? null,
          ...(persistedLocale ? { locale: persistedLocale } : {}),
          updatedAt: new Date().toISOString(),
        };
      }

      const result: OpenArtifactResult = {
        opened: connectedClients > 0,
        alreadyActive,
        connectedClients,
        projectId,
        artifactId,
        artifactTitle: artifact.title,
        ...(frameId ? { frameId } : {}),
      };
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/projects') {
      if (method === 'GET') {
        const projects = await listProjects(homeDir);
        sendJson(res, 200, { projects });
        return;
      }
      if (method === 'POST') {
        const body = await readJsonBody(req);
        const project = await createProject(body as unknown as CreateProjectInput, homeDir);
        const projects = await listProjects(homeDir);
        broadcast({ type: 'projects.updated', projects });
        sendJson(res, 201, { project });
        return;
      }
    }

    const parts = pathname.split('/').filter(Boolean);
    if (parts[0] !== 'api' || parts[1] !== 'projects' || !parts[2]) {
      sendJson(res, 404, { error: 'Not found' });
      return;
    }

    const projectId = decodeSegment(parts[2]);

    // /api/projects/:projectId
    if (parts.length === 3) {
      if (method === 'GET') {
        const snapshot = await getProjectSnapshot(projectId, homeDir);
        sendJson(res, 200, snapshot);
        return;
      }
      if (method === 'PATCH') {
        const body = await readJsonBody(req);
        if (
          req.headers['x-antielement-client'] === 'antigravity-mcp' &&
          body.designSystemLocked !== undefined
        ) {
          throw new HttpRequestError(
            403,
            'Lock state can only be changed by the user in Antielement Design.',
          );
        }
        const project = await updateProject(
          projectId,
          body as unknown as UpdateProjectInput,
          homeDir,
        );
        const projects = await listProjects(homeDir);
        broadcast({ type: 'project.updated', projectId, manifest: project });
        broadcast({ type: 'projects.updated', projects });
        sendJson(res, 200, { project });
        return;
      }
      if (method === 'DELETE') {
        await deleteProject(projectId, homeDir);
        const projects = await listProjects(homeDir);
        broadcast({ type: 'projects.updated', projects });
        sendJson(res, 200, { deleted: true });
        return;
      }
    }

    // /api/projects/:projectId/design-system
    if (parts.length === 4 && parts[3] === 'design-system') {
      if (method === 'GET') {
        const [content, manifest] = await Promise.all([
          getDesignSystem(projectId, homeDir),
          getProjectManifest(projectId, homeDir),
        ]);
        sendJson(res, 200, { content, locked: isProjectDesignSystemLocked(manifest) });
        return;
      }
      if (method === 'PUT') {
        const body = await readJsonBody(req);
        const result = await upsertDesignSystem(projectId, body.content as string, homeDir);
        broadcast({
          type: 'designSystem.updated',
          projectId,
          updatedAt: result.updatedAt,
        });
        sendJson(res, 200, result);
        return;
      }
    }

    // /api/projects/:projectId/design-system/package
    if (parts.length === 5 && parts[3] === 'design-system' && parts[4] === 'package') {
      if (method === 'GET') {
        const payload = await getProjectDesignSystemPackage(projectId, homeDir);
        sendJson(res, 200, payload);
        return;
      }
      if (method === 'PUT') {
        const body = await readJsonBody(req, 32 * 1024 * 1024);
        const result = await upsertDesignSystemPackage(
          projectId,
          body as unknown as UpsertDesignSystemPackageInput,
          homeDir,
        );
        if (result.syncedDesignMd) {
          broadcast({
            type: 'designSystem.updated',
            projectId,
            updatedAt: result.package.syncedAt ?? new Date().toISOString(),
          });
        }
        if (result.artifact) {
          broadcast({
            type: 'artifact.updated',
            projectId,
            artifactId: result.artifact.meta.id,
            updatedAt: result.artifact.meta.updatedAt,
          });
          broadcast({ type: 'project.updated', projectId, manifest: result.artifact.manifest });
        }
        sendJson(res, 200, result);
        return;
      }
    }

    // /api/projects/:projectId/design-system/file
    if (parts.length === 5 && parts[3] === 'design-system' && parts[4] === 'file' && method === 'GET') {
      const relPath = url.searchParams.get('path') ?? '';
      const artifactIdParam = url.searchParams.get('artifactId') ?? undefined;
      const payload = await readDesignSystemFile(projectId, relPath, artifactIdParam, homeDir);
      sendJson(res, 200, payload);
      return;
    }

    // /api/projects/:projectId/import
    if (parts.length === 4 && parts[3] === 'import' && method === 'POST') {
      const body = await readJsonBody(req, 32 * 1024 * 1024);
      const result = await importClaudeArtifact(
        projectId,
        body as unknown as ImportArtifactInput,
        homeDir,
      );
      broadcast({
        type: 'artifact.updated',
        projectId,
        artifactId: result.meta.id,
        updatedAt: result.meta.updatedAt,
      });
      broadcast({ type: 'project.updated', projectId, manifest: result.manifest });
      if (result.syncedDesignMd) {
        broadcast({
          type: 'designSystem.updated',
          projectId,
          updatedAt: result.meta.updatedAt,
        });
      }
      sendJson(res, 200, result);
      return;
    }

    // /api/projects/:projectId/artifacts/:artifactId(...)
    if (parts[3] === 'artifacts' && parts[4]) {
      const artifactId = decodeSegment(parts[4]);

      if (parts.length === 5) {
        if (method === 'GET') {
          const detail = await getArtifact(projectId, artifactId, homeDir);
          sendJson(res, 200, detail);
          return;
        }
        if (method === 'PUT') {
          const body = await readJsonBody(req);
          const result = await upsertArtifact(
            projectId,
            artifactId,
            body as unknown as UpsertArtifactInput,
            homeDir,
          );
          broadcast({
            type: 'artifact.updated',
            projectId,
            artifactId,
            updatedAt: result.manifest.updatedAt,
          });
          broadcast({ type: 'project.updated', projectId, manifest: result.manifest });
          sendJson(res, 200, {
            meta: result.meta,
            editModeDefaults: result.editModeDefaults,
          });
          return;
        }
        if (method === 'PATCH') {
          const body = await readJsonBody(req);
          if (
            req.headers['x-antielement-client'] === 'antigravity-mcp' &&
            body.locked !== undefined
          ) {
            throw new HttpRequestError(
              403,
              'Lock state can only be changed by the user in Antielement Design.',
            );
          }
          const result = await updateArtifactMeta(
            projectId,
            artifactId,
            body as unknown as UpdateArtifactMetaInput,
            homeDir,
          );
          broadcast({ type: 'project.updated', projectId, manifest: result.manifest });
          sendJson(res, 200, { meta: result.meta });
          return;
        }
        if (method === 'DELETE') {
          const manifest = await deleteArtifact(projectId, artifactId, homeDir);
          broadcast({ type: 'artifact.deleted', projectId, artifactId });
          broadcast({ type: 'project.updated', projectId, manifest });
          sendJson(res, 200, { deleted: true });
          return;
        }
      }

      if (parts.length === 6 && parts[5] === 'locks') {
        if (method === 'GET') {
          const locks = await getArtifactLocks(projectId, artifactId, homeDir);
          sendJson(res, 200, { locks });
          return;
        }
        if (method === 'PUT') {
          if (req.headers['x-antielement-client'] === 'antigravity-mcp') {
            throw new HttpRequestError(
              403,
              'Lock state can only be changed by the user in Antielement Design.',
            );
          }
          const body = await readJsonBody(req);
          const locks = await upsertArtifactLocks(
            projectId,
            artifactId,
            body as unknown as ArtifactLocks,
            homeDir,
          );
          broadcast({ type: 'locks.updated', projectId, artifactId, locks });
          sendJson(res, 200, { locks });
          return;
        }
      }

      if (parts.length === 7 && parts[5] === 'frames' && parts[6] && method === 'PATCH') {
        const frameId = decodeSegment(parts[6]);
        const body = await readJsonBody(req);
        const result = await patchArtifactFrame(
          projectId,
          artifactId,
          frameId,
          body as unknown as PatchArtifactFrameInput,
          homeDir,
        );
        broadcast({
          type: 'artifact.updated',
          projectId,
          artifactId,
          updatedAt: result.manifest.updatedAt,
        });
        broadcast({ type: 'project.updated', projectId, manifest: result.manifest });
        sendJson(res, 200, {
          meta: result.meta,
          frameId: result.frameId,
          created: result.created,
          editModeDefaults: result.editModeDefaults,
        });
        return;
      }

      if (parts.length === 6 && parts[5] === 'design-system' && method === 'GET') {
        const payload = await getArtifactDesignSystem(projectId, artifactId, homeDir);
        sendJson(res, 200, payload);
        return;
      }

      if (
        parts.length === 7 &&
        parts[5] === 'design-system' &&
        parts[6] === 'tokens' &&
        method === 'PATCH'
      ) {
        const body = await readJsonBody(req);
        const result = await patchDesignSystemToken(
          projectId,
          artifactId,
          body as unknown as DesignSystemTokenPatch,
          homeDir,
        );
        broadcast({
          type: 'artifact.updated',
          projectId,
          artifactId,
          updatedAt: result.updatedAt,
        });
        if (result.syncedDesignMd) {
          broadcast({
            type: 'designSystem.updated',
            projectId,
            updatedAt: result.updatedAt,
          });
        }
        sendJson(res, 200, result);
        return;
      }

      if (parts.length === 6 && parts[5] === 'raw' && method === 'GET') {
        const detail = await getArtifact(projectId, artifactId, homeDir);
        sendHtml(res, 200, detail.html);
        return;
      }

      if (parts.length === 6 && parts[5] === 'editmode' && method === 'PATCH') {
        const body = await readJsonBody(req);
        const edits =
          typeof body.edits === 'object' && body.edits !== null && !Array.isArray(body.edits)
            ? (body.edits as Record<string, unknown>)
            : body;
        const result = await patchArtifactEditMode(projectId, artifactId, edits, homeDir);
        broadcast({
          type: 'artifact.updated',
          projectId,
          artifactId,
          updatedAt: result.updatedAt,
        });
        sendJson(res, 200, result);
        return;
      }

      // /api/projects/:projectId/artifacts/:artifactId/comments(/:commentId)
      if (parts[5] === 'comments') {
        if (parts.length === 6) {
          if (method === 'GET') {
            const frameIdParam = url.searchParams.get('frameId') ?? undefined;
            const statusParam = url.searchParams.get('status') ?? undefined;
            if (statusParam !== undefined && statusParam !== 'open' && statusParam !== 'resolved') {
              throw new HttpRequestError(
                400,
                'Query parameter "status" must be "open" or "resolved".',
              );
            }
            const comments = await listComments(
              projectId,
              artifactId,
              {
                frameId: frameIdParam,
                status: statusParam,
              },
              homeDir,
            );
            sendJson(res, 200, { comments });
            return;
          }
          if (method === 'POST') {
            const body = await readJsonBody(req);
            const result = await createComment(
              projectId,
              artifactId,
              body as unknown as CreateCommentInput,
              homeDir,
            );
            activeContext = {
              view: activeContext?.view === 'full-window' ? 'full-window' : 'canvas',
              projectId,
              artifactId,
              frameId: result.comment.anchor.frameId ?? activeContext?.frameId ?? null,
              ...(persistedLocale ? { locale: persistedLocale } : {}),
              updatedAt: result.comment.updatedAt,
            };
            broadcast({
              type: 'comments.updated',
              projectId,
              artifactId,
              comments: result.comments,
            });
            sendJson(res, 201, { comment: result.comment });
            return;
          }
        }

        if (parts.length === 7 && parts[6]) {
          const commentId = decodeSegment(parts[6]);
          if (method === 'PATCH') {
            const body = await readJsonBody(req);
            const result = await updateComment(
              projectId,
              artifactId,
              commentId,
              body as unknown as UpdateCommentInput,
              homeDir,
            );
            broadcast({
              type: 'comments.updated',
              projectId,
              artifactId,
              comments: result.comments,
            });
            sendJson(res, 200, { comment: result.comment });
            return;
          }
          if (method === 'DELETE') {
            const comments = await deleteComment(projectId, artifactId, commentId, homeDir);
            broadcast({ type: 'comments.updated', projectId, artifactId, comments });
            sendJson(res, 200, { deleted: true });
            return;
          }
        }
      }
    }

    sendJson(res, 404, { error: 'Not found' });
  };

  const server = http.createServer((req, res) => {
    void handleRequest(req, res).catch((error) => {
      if (error instanceof StoreError || error instanceof HttpRequestError) {
        sendJson(res, error.statusCode, { error: error.message });
        return;
      }
      sendJson(res, 500, {
        error: error instanceof Error ? error.message : 'Internal server error',
      });
    });
  });

  wss = new WebSocketServer({ server, path: '/ws' });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(requestedPort, host, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const address = server.address() as AddressInfo | null;
  if (!address) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    throw new Error('Failed to bind Daemon HTTP server address.');
  }

  info = {
    pid: process.pid,
    port: address.port,
    host,
    startedAt: new Date(startedAtMs).toISOString(),
    version: DAEMON_VERSION,
  };

  await writeDaemonInfo(info, homeDir);

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) {
      return;
    }
    closed = true;

    for (const client of wss.clients) {
      client.terminate();
    }

    await new Promise<void>((resolve) => {
      wss.close(() => resolve());
    });

    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });

    await removeDaemonInfo(process.pid, homeDir);
  };

  return { info, broadcast, close };
}
