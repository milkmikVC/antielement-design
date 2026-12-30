import { execFile as execFileCb } from 'node:child_process';
import crypto from 'node:crypto';
import { applyArtifactIcons, iconOperation, resolveIcons } from './iconForgeService.js';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { WebSocketServer, WebSocket } from 'ws';
import {
  type AgentActivityPhase,
  type AgentActivityState,
  type AiHostId,
  type ArtifactLocks,
  APP_VERSION,
  BUILTIN_CURATED_FONTS,
  DAEMON_PROTOCOL_VERSION,
  DEFAULT_DAEMON_PORT_FALLBACK_COUNT,
  ensureVibitHomeMigrated,
  isNewerVersion,
  SUPPORTED_LOCALES,
  type ActiveStudioContext,
  type CaptureLivePageInput,
  type CaptureSnapshotInput,
  type CompileFontFromGridRequest,
  type CreateCommentInput,
  type CreateProjectInput,
  type DaemonInfo,
  type DaemonMcpClientEntry,
  type DaemonMcpHostStatus,
  type DaemonRunMode,
  type DaemonWsEvent,
  type DesignSystemTokenPatch,
  type DuplicateArtifactInput,
  type InjectFontsRequest,
  type ImportArtifactInput,
  type MoveArtifactInput,
  type OpenArtifactResult,
  type PatchArtifactElementInput,
  type PatchArtifactFrameInput,
  type PatchEditModeInput,
  type PrepareFontGridRequest,
  type SetAgentActivityRequest,
  type StudioActiveView,
  type SupportedLocale,
  type UpdateArtifactMetaInput,
  type UpdateCommentInput,
  type UpdateProjectInput,
  type UpsertArtifactInput,
  type UpsertArtifactPayloadInput,
  type UpsertDesignSystemPackageInput,
  type WorkspaceFontEntry,
  type WorkspaceFontScope,
} from '@antielement/shared';
import {
  buildCapturePickerScript,
  buildStandaloneCaptureClientScript,
} from './capture.js';
import { matchProjectForWorkspace } from './gitWorkspace.js';
import {
  buildWorkspaceFontExportZip,
  compileProjectFontFromGrid,
  prepareProjectFontGrid,
} from './fontForgeService.js';
import { importClaudeArtifact } from './importer.js';
import { TweakConflictError } from './motion/tweaksStore.js';
import { VendorLibInstallError } from './motion/vendorLibs.js';
import { tryHandleVendorLibRoute, type VendorLibRouteOptions } from './motion/vendorRoutes.js';
import {
  executeArtifactDomainOp,
  getArtifactLinkedAssetsBundle,
  isDomainOpsSegment,
  readDomainArtifactFileBinary,
} from './store/domainOpsRouter.js';
import {
  StoreError,
  archiveArtifact,
  captureLivePageIntoArtifact,
  captureSnapshotIntoArtifact,
  createComment,
  createProject,
  deleteArtifact,
  deleteComment,
  deleteProject,
  duplicateArtifact,
  ensureGlobalDirs,
  getArtifact,
  getArtifactDesignSystem,
  getArtifactLocks,
  getArtifactOutline,
  getDesignSystem,
  getProjectDesignSystemPackage,
  getProjectManifest,
  getProjectSnapshot,
  getWorkspaceTrustState,
  hasPendingProjectLocks,
  injectWorkspaceFonts,
  isProjectDesignSystemLocked,
  listComments,
  listProjects,
  listWorkspaceFonts,
  moveArtifact,
  patchArtifactEditMode,
  patchArtifactElement,
  patchArtifactFrame,
  patchDesignSystemToken,
  readDaemonControlSecret,
  readDesignSystemFile,
  readStudioSettings,
  readWorkspaceFontBinary,
  removeDaemonControlSecret,
  removeDaemonInfo,
  removeWorkspaceFont,
  setWorkspaceTrust,
  unarchiveArtifact,
  updateArtifactMeta,
  updateArtifactRefs,
  updateComment,
  updateProject,
  upsertArtifact,
  upsertArtifactLocks,
  upsertArtifactPayload,
  upsertDesignSystem,
  upsertDesignSystemPackage,
  waitForPendingProjectLocks,
  writeDaemonControlSecret,
  writeDaemonInfo,
  writeStudioSettings,
} from './store.js';
import {
  cancelAllMotionRendersForHome,
  createDefaultMotionEngineDriver,
  createMotionPreviewTokenSigner,
  enrichCommentsWithMotionAnchors,
  ensureMotionArtifactStarterIfEmpty,
  isMotionArtifactPreviewPathname,
  isPublicMotionPreviewRequest,
  resolveMotionCommentAnchor,
  tryHandleVideoMotionRoute,
  type MotionEngineDriver,
} from './videoMotion/index.js';

const execFileAsync = promisify(execFileCb);

export const DAEMON_VERSION = APP_VERSION;
export const DAEMON_SERVICE_NAME = 'antielement-daemon';

const MAX_JSON_BODY_BYTES = 24 * 1024 * 1024;
const MAX_CAPTURE_SNAPSHOT_BODY_BYTES = 8 * 1024 * 1024;
const MAX_TCP_PORT = 65535;
const MCP_PRUNE_INTERVAL_MS = 10_000;
const DEFAULT_MCP_CLIENT_TTL_MS = 35_000;
const ARTIFACT_RAW_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:;";

export interface StartDaemonOptions extends VendorLibRouteOptions {
  port?: number;
  host?: string;
  homeDir?: string;
  /**
   * When `port > 0` and the preferred port cannot be bound (`EADDRINUSE` or Windows `EACCES`
   * excluded-port error), try sequential subsequent ports (`port + 1`, `port + 2`, ...) up to
   * this many times before falling back to an OS-assigned ephemeral port (`0`).
   * Defaults to `DEFAULT_DAEMON_PORT_FALLBACK_COUNT` (20). Set to `0` to require the exact port.
   */
  portFallbackCount?: number;
  /** Runtime ownership mode persisted in daemon.json & /healthz. */
  mode?: DaemonRunMode;
  /** Heartbeat staleness TTL for MCP clients (defaults to 35000ms). */
  mcpClientTtlMs?: number;
  /** Maximum time (ms) `close()` waits for in-flight HTTP writes & project locks to drain. */
  drainTimeoutMs?: number;
  /** Optional dependency-injected Motion engine driver (defaults to built-in/workspace adapter). */
  motionEngineDriver?: MotionEngineDriver;
  /** Optional callback invoked when an authorized peer requests graceful shutdown via /api/daemon/shutdown. */
  onExternalShutdown?: (reason: string) => void;
}

export interface DaemonHealthPayload {
  ok: boolean;
  service?: string;
  pid: number;
  port?: number;
  version?: string;
  protocolVersion?: number;
  instanceId?: string;
  mode?: DaemonRunMode;
  draining?: boolean;
  startedAt?: string;
  uptimeMs: number;
  mcpLastSeenAt?: string | null;
  mcpActiveCount?: number;
  mcpHosts?: Record<AiHostId, DaemonMcpHostStatus>;
  mcpClients?: DaemonMcpClientEntry[];
}

export interface TakeoverDecision {
  takeover: boolean;
  reason?: 'protocol-outdated' | 'version-outdated';
}

/**
 * Determine whether an existing running Daemon should be superseded by the current app/CLI version.
 */
export function shouldTakeOverDaemon(
  health: Pick<DaemonHealthPayload, 'protocolVersion' | 'version'>,
  expected: { protocolVersion?: number; version?: string } = {},
): TakeoverDecision {
  const expectedProto = expected.protocolVersion ?? DAEMON_PROTOCOL_VERSION;
  const expectedVer = expected.version ?? DAEMON_VERSION;
  const remoteProto =
    typeof health.protocolVersion === 'number' && Number.isInteger(health.protocolVersion)
      ? health.protocolVersion
      : 1;

  if (remoteProto < expectedProto) {
    return { takeover: true, reason: 'protocol-outdated' };
  }
  if (
    typeof health.version === 'string' &&
    health.version.trim().length > 0 &&
    isNewerVersion(expectedVer, health.version.trim())
  ) {
    return { takeover: true, reason: 'version-outdated' };
  }
  return { takeover: false };
}

export interface RequestDaemonShutdownOptions {
  homeDir?: string;
  controlToken?: string;
  reason?: string;
  replacedByVersion?: string;
  allowLegacySigterm?: boolean;
  timeoutMs?: number;
  inspectProcessCommandFn?: (pid: number) => Promise<string | null>;
}

export interface RequestDaemonShutdownResult {
  stopped: boolean;
  method:
    | 'http-shutdown'
    | 'legacy-sigterm'
    | 'legacy-desktop-owner'
    | 'already-stopped'
    | 'failed';
  reason?: string;
}

/**
 * Returns true ONLY when a process command line clearly belongs to a standalone Node
 * `antielement-daemon` process and NOT an embedded Electron desktop application window.
 */
export function isStandaloneDaemonCommandLine(commandLine: string): boolean {
  const normalized = commandLine.trim().replace(/\\/g, '/').toLowerCase();
  if (!normalized) {
    return false;
  }
  if (
    normalized.includes('vibit.app') ||
    normalized.includes('vibit.exe') ||
    normalized.includes('antielement design.app') ||
    normalized.includes('antielement design.exe') ||
    normalized.includes('electron.app') ||
    /(?:^|\/)electron(?:\.exe)?(?=$|[\s"'])/.test(normalized)
  ) {
    return false;
  }
  return (
    normalized.includes('antielement-daemon') ||
    normalized.includes('packages/daemon/dist/index.') ||
    normalized.includes('packages/daemon/src/index.')
  );
}

async function inspectProcessCommandLine(pid: number): Promise<string | null> {
  if (!Number.isInteger(pid) || pid <= 0) {
    return null;
  }
  try {
    if (process.platform === 'win32') {
      const systemRoot = process.env.SystemRoot?.trim() || process.env.WINDIR?.trim();
      const psExe = systemRoot
        ? path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
        : 'powershell.exe';
      const { stdout } = await execFileAsync(
        psExe,
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `(Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = ${pid}" -ErrorAction SilentlyContinue).CommandLine`,
        ],
        { timeout: 2_000, maxBuffer: 256 * 1024, windowsHide: true },
      );
      return stdout.trim() || null;
    }
    const { stdout } = await execFileAsync('ps', ['-p', String(pid), '-o', 'command='], {
      timeout: 1_500,
      maxBuffer: 256 * 1024,
    });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

function isDaemonPortClosedError(err: unknown): boolean {
  const queue: unknown[] = [err];
  const seen = new Set<unknown>();
  while (queue.length > 0) {
    const cur = queue.shift();
    if (!cur || seen.has(cur)) {
      continue;
    }
    seen.add(cur);
    if (typeof cur === 'object') {
      const obj = cur as { code?: unknown; name?: unknown; message?: unknown; cause?: unknown };
      if (obj.name === 'TimeoutError' || obj.name === 'AbortError') {
        return false;
      }
      if (typeof obj.code === 'string') {
        if (
          obj.code === 'ECONNREFUSED' ||
          obj.code === 'ENOTFOUND' ||
          obj.code === 'EHOSTUNREACH'
        ) {
          return true;
        }
      }
      if (typeof obj.message === 'string' && /\bECONNREFUSED\b/i.test(obj.message)) {
        return true;
      }
      if (obj.cause) {
        queue.push(obj.cause);
      }
    }
  }
  return false;
}

async function waitForDaemonStopped(
  info: Pick<DaemonInfo, 'host' | 'port' | 'instanceId'>,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + Math.max(200, timeoutMs);
  const url = `http://${info.host}:${info.port}/healthz`;
  let sawDraining = false;
  while (Date.now() < deadline) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      break;
    }
    const perProbeTimeout = Math.min(1_000, Math.max(200, remaining));
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(perProbeTimeout) });
      if (res.ok) {
        const json = (await res.json().catch(() => null)) as Partial<DaemonHealthPayload> | null;
        if (json && !isAntielementDaemonHealthPayload(json)) {
          return true;
        }
        if (info.instanceId && json?.instanceId && json.instanceId !== info.instanceId) {
          return true;
        }
        if (json?.draining === true) {
          sawDraining = true;
        } else if (sawDraining) {
          // Daemon explicitly aborted shutdown after drain timeout to protect an active write.
          return false;
        }
      }
      // Non-2xx (e.g. 503 draining or 500 under load) or matching live instance -> still running.
    } catch (err) {
      // ONLY treat definitive port-closed errors (ECONNREFUSED) as stopped; NEVER timeouts!
      if (isDaemonPortClosedError(err)) {
        return true;
      }
    }
    const sleepMs = Math.min(60, Math.max(0, deadline - Date.now()));
    if (sleepMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, sleepMs));
    }
  }
  return false;
}

/**
 * Request an older running vibit Daemon to shut down cleanly so a newer instance can take over.
 * Uses authenticated `POST /api/daemon/shutdown` (reading the private 0600 `daemon-control.json`
 * secret) for protocol v2+ Daemons, and NEVER falls through to SIGTERM if HTTP shutdown is rejected.
 * For legacy pre-v2 Daemons, gentle SIGTERM is sent ONLY after verifying the PID is a standalone
 * `antielement-daemon` process (never killing an open Electron desktop application window).
 */
export async function requestDaemonShutdown(
  info: DaemonInfo,
  options: RequestDaemonShutdownOptions = {},
): Promise<RequestDaemonShutdownResult> {
  const timeoutMs = Math.max(400, options.timeoutMs ?? 6_000);
  const baseUrl = `http://${info.host}:${info.port}`;

  let resolvedToken = options.controlToken?.trim() || null;
  if (!resolvedToken) {
    const secret = await readDaemonControlSecret(options.homeDir);
    if (
      secret &&
      secret.pid === info.pid &&
      (!info.instanceId || secret.instanceId === info.instanceId)
    ) {
      resolvedToken = secret.controlToken;
    }
  }

  const isModernDaemon = Boolean(resolvedToken) || (info.protocolVersion ?? 1) >= 2;

  if (isModernDaemon) {
    if (!resolvedToken) {
      return {
        stopped: false,
        method: 'failed',
        reason: 'Daemon control secret is unavailable; refusing unauthenticated shutdown.',
      };
    }
    try {
      const res = await fetch(`${baseUrl}/api/daemon/shutdown`, {
        method: 'POST',
        signal: AbortSignal.timeout(1_200),
        headers: {
          'Content-Type': 'application/json',
          'X-Antielement-Control-Token': resolvedToken,
        },
        body: JSON.stringify({
          reason: options.reason ?? 'upgrade-takeover',
          replacedByVersion: options.replacedByVersion ?? DAEMON_VERSION,
        }),
      });
      if (res.ok) {
        const stopped = await waitForDaemonStopped(info, timeoutMs);
        return stopped
          ? { stopped: true, method: 'http-shutdown' }
          : { stopped: false, method: 'failed', reason: 'Timed out waiting for graceful shutdown.' };
      }
      return {
        stopped: false,
        method: 'failed',
        reason: `Daemon rejected graceful shutdown (HTTP ${res.status}).`,
      };
    } catch {
      const alreadyStopped = await waitForDaemonStopped(info, 250);
      if (alreadyStopped) {
        return { stopped: true, method: 'already-stopped' };
      }
      return {
        stopped: false,
        method: 'failed',
        reason: 'Graceful shutdown request failed before Daemon exited.',
      };
    }
  }

  if (!options.allowLegacySigterm) {
    return {
      stopped: false,
      method: 'failed',
      reason: 'Legacy Daemon does not support authenticated HTTP shutdown.',
    };
  }

  // Strictly verify identity via /healthz before considering gentle SIGTERM on a legacy Daemon.
  if (!Number.isInteger(info.pid) || info.pid <= 0 || info.pid === process.pid) {
    return { stopped: false, method: 'failed', reason: 'Invalid or current PID.' };
  }
  try {
    const res = await fetch(`${baseUrl}/healthz`, { signal: AbortSignal.timeout(600) });
    if (!res.ok) {
      return { stopped: true, method: 'already-stopped' };
    }
    const payload = (await res.json()) as Partial<DaemonHealthPayload>;
    if (!isAntielementDaemonHealthPayload(payload) || payload.pid !== info.pid) {
      return {
        stopped: false,
        method: 'failed',
        reason: 'Running service PID does not match daemon.json; refusing to signal.',
      };
    }
    if ((payload.protocolVersion ?? 1) >= 2) {
      return {
        stopped: false,
        method: 'failed',
        reason: 'Target Daemon supports protocol v2+; refusing legacy SIGTERM.',
      };
    }
  } catch {
    return { stopped: true, method: 'already-stopped' };
  }

  // Never send SIGTERM to an embedded Electron desktop window; only signal confirmed standalone daemons.
  const inspectCmd = options.inspectProcessCommandFn ?? inspectProcessCommandLine;
  const cmdLine = await inspectCmd(info.pid);
  if (!cmdLine || !isStandaloneDaemonCommandLine(cmdLine)) {
    return {
      stopped: false,
      method: 'legacy-desktop-owner',
      reason:
        'Older local service is hosted inside an open vibit desktop window. Close the older desktop window to upgrade.',
    };
  }

  try {
    process.kill(info.pid, 'SIGTERM');
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ESRCH') {
      return { stopped: true, method: 'already-stopped' };
    }
    return {
      stopped: false,
      method: 'failed',
      reason: err instanceof Error ? err.message : 'Failed to signal legacy Daemon.',
    };
  }

  const stopped = await waitForDaemonStopped(info, timeoutMs);
  return stopped
    ? { stopped: true, method: 'legacy-sigterm' }
    : { stopped: false, method: 'failed', reason: 'Legacy Daemon did not exit after SIGTERM.' };
}

export function isPortConflictError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'EADDRINUSE' || code === 'EACCES';
}

export function buildPortCandidates(
  requestedPort: number,
  fallbackCount = DEFAULT_DAEMON_PORT_FALLBACK_COUNT,
): number[] {
  const normalizedPort =
    Number.isInteger(requestedPort) && requestedPort >= 0 && requestedPort <= MAX_TCP_PORT
      ? requestedPort
      : 0;
  if (normalizedPort === 0 || fallbackCount <= 0) {
    return [normalizedPort];
  }

  const candidates: number[] = [];
  const maxPort = Math.min(MAX_TCP_PORT, normalizedPort + fallbackCount);
  for (let p = normalizedPort; p <= maxPort; p += 1) {
    candidates.push(p);
  }
  // Ultimate fallback: let the OS choose any free ephemeral port if the sequential range is full.
  candidates.push(0);
  return candidates;
}

export function isAntielementDaemonHealthPayload(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object') {
    return false;
  }
  const obj = payload as Record<string, unknown>;
  if (obj.ok !== true) {
    return false;
  }
  if (obj.service === DAEMON_SERVICE_NAME) {
    return true;
  }
  // Backward compatibility with daemons started before `service` was added to /healthz.
  return typeof obj.pid === 'number' && typeof obj.uptimeMs === 'number';
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

function parseOptionalPidHeader(raw: string | string[] | undefined): number | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) {
    return null;
  }
  const parsed = Number.parseInt(value.trim(), 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

export interface DaemonInstance {
  info: DaemonInfo;
  broadcast: (event: DaemonWsEvent) => void;
  close: (options?: { refuseOnDrainTimeout?: boolean; drainTimeoutMs?: number }) => Promise<void>;
}

export class DaemonDrainTimeoutError extends Error {
  constructor(
    message = 'Daemon refused to shut down because project writes are still in progress.',
  ) {
    super(message);
    this.name = 'DaemonDrainTimeoutError';
  }
}

class HttpRequestError extends Error {
  readonly statusCode: 400 | 403 | 413;

  constructor(statusCode: 400 | 403 | 413, message: string) {
    super(message);
    this.name = 'HttpRequestError';
    this.statusCode = statusCode;
  }
}

function isTrustedStudioOrigin(originHeader: string | undefined): boolean {
  if (!originHeader || !originHeader.trim()) {
    return true; // Non-browser clients (MCP, Node CLI, curl) send no Origin header
  }
  const trimmed = originHeader.trim();
  if (
    trimmed.startsWith('file://') ||
    trimmed.startsWith('chrome-extension://') ||
    trimmed.startsWith('edge-extension://') ||
    trimmed.startsWith('moz-extension://')
  ) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return (
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' ||
        parsed.hostname === 'localhost' ||
        parsed.hostname === '[::1]')
    );
  } catch {
    return false;
  }
}

function isTrustedWorkspaceControlCaller(
  originHeader: string | undefined,
  hasValidSessionToken: boolean,
): boolean {
  if (hasValidSessionToken) {
    return true;
  }
  // Browser requests (including ordinary local dev servers on http://localhost:*) MUST present
  // the Desktop session token (`X-Antielement-Token`) to read or change workspace trust.
  // Only non-browser local clients with no Origin header (CLI/tests) may omit it; MCP is separately blocked on PUT.
  return !originHeader || !originHeader.trim();
}

function isPublicCrossOriginCaptureEndpoint(method: string, pathname: string): boolean {
  if (isPublicMotionPreviewRequest(method, pathname)) return true;
  if (method === 'OPTIONS') return true;
  if (method === 'GET') {
    if (
      pathname === '/healthz' ||
      pathname === '/capture-client.js' ||
      pathname === '/capture-picker.js' ||
      pathname === '/api/projects' ||
      /^\/api\/projects\/[^/]+\/(?:fonts\/files|artifacts\/[^/]+\/(?:fonts\/)?files|design-system\/fonts\/files)\/[^/]+$/.test(
        pathname,
      )
    ) {
      return true;
    }
  }
  if (
    method === 'POST' &&
    /^\/api\/projects\/[^/]+\/artifacts\/[^/]+\/capture-snapshot$/.test(pathname)
  ) {
    return true;
  }
  return false;
}

function setCorsHeaders(res: http.ServerResponse, allowOrigin = '*'): void {
  res.setHeader('Access-Control-Allow-Origin', allowOrigin);
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, If-None-Match, X-Antielement-Token, X-Antielement-Mutation-Id, X-Antielement-Client, X-Antielement-Host, X-Antielement-Mcp-Pid, X-Antielement-Mcp-Version, X-Antielement-Mcp-Instance, X-Antielement-Control-Token',
  );
  res.setHeader('Access-Control-Expose-Headers', 'ETag');
}

function timingSafeTokenMatch(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  if (a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

const KNOWN_AI_HOSTS: readonly AiHostId[] = ['antigravity', 'codex'];

function parseMcpClientHost(headers: http.IncomingHttpHeaders): AiHostId | null {
  const rawHost = headers['x-antielement-host'];
  if (typeof rawHost === 'string') {
    const normalized = rawHost.trim().toLowerCase();
    if (normalized === 'antigravity' || normalized === 'codex') {
      return normalized;
    }
  }
  const rawClient = headers['x-antielement-client'];
  if (typeof rawClient === 'string') {
    const normalized = rawClient.trim().toLowerCase();
    if (normalized === 'antigravity-mcp' || normalized === 'antigravity') {
      return 'antigravity';
    }
    if (normalized === 'codex-mcp' || normalized === 'codex') {
      return 'codex';
    }
  }
  return null;
}

function sendBinary(
  res: http.ServerResponse,
  statusCode: number,
  buf: Buffer,
  mimeType: string,
): void {
  setCorsHeaders(res);
  res.writeHead(statusCode, {
    'Content-Type': mimeType,
    'Content-Length': buf.byteLength,
    'Cache-Control': 'public, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(buf);
}

function attachFontFileUrls(
  fonts: WorkspaceFontEntry[],
  baseUrl: string,
  projectId: string,
  artifactId?: string,
): WorkspaceFontEntry[] {
  const encProj = encodeURIComponent(projectId);
  return fonts.map((font) => {
    if (font.kind !== 'file' || !font.file) {
      return font;
    }
    const encFile = encodeURIComponent(font.file);
    const versionTag = font.forge?.revision || font.updatedAt || '';
    const vParam = versionTag ? `v=${encodeURIComponent(versionTag)}` : '';
    if (font.scope === 'artifact') {
      const targetArt = font.artifactId ?? artifactId;
      if (!targetArt) return font;
      const qs = vParam ? `?${vParam}` : '';
      return {
        ...font,
        fileUrl: `${baseUrl}/api/projects/${encProj}/artifacts/${encodeURIComponent(targetArt)}/fonts/files/${encFile}${qs}`,
      };
    }
    if (font.scope === 'design-system') {
      const params = new URLSearchParams();
      if (artifactId) params.set('artifactId', artifactId);
      if (versionTag) params.set('v', versionTag);
      const qStr = params.toString();
      const qs = qStr ? `?${qStr}` : '';
      return {
        ...font,
        fileUrl: `${baseUrl}/api/projects/${encProj}/design-system/fonts/files/${encFile}${qs}`,
      };
    }
    const qs = vParam ? `?${vParam}` : '';
    return {
      ...font,
      fileUrl: `${baseUrl}/api/projects/${encProj}/fonts/files/${encFile}${qs}`,
    };
  });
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

async function readJsonObjectOrArray(
  req: http.IncomingMessage,
  maxBytes = MAX_JSON_BODY_BYTES,
): Promise<Record<string, unknown> | unknown[]> {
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

  if (typeof parsed !== 'object' || parsed === null) {
    throw new HttpRequestError(400, 'Request body must be a JSON object or array.');
  }

  return Array.isArray(parsed) ? parsed : (parsed as Record<string, unknown>);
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
  const portFallbackCount =
    options.portFallbackCount ??
    (requestedPort > 0 ? DEFAULT_DAEMON_PORT_FALLBACK_COUNT : 0);
  const homeDir = options.homeDir;
  const runMode: DaemonRunMode = options.mode ?? 'standalone';
  const mcpClientTtlMs = Math.max(500, options.mcpClientTtlMs ?? DEFAULT_MCP_CLIENT_TTL_MS);
  const instanceId = crypto.randomUUID();
  const controlToken = crypto.randomBytes(24).toString('hex');
  const startedAtMs = Date.now();
  const sessionToken = crypto.randomBytes(24).toString('hex');

  await ensureVibitHomeMigrated({ overrideHome: homeDir });
  await ensureGlobalDirs(homeDir);
  const motionDriver =
    options.motionEngineDriver ?? createDefaultMotionEngineDriver({ homeDir });
  const motionPreviewSigner = createMotionPreviewTokenSigner();

  let info: DaemonInfo | null = null;
  let wss: WebSocketServer | null = null;
  let activeContext: ActiveStudioContext | null = null;
  let persistedLocale: SupportedLocale | undefined = (await readStudioSettings(homeDir))?.locale;
  let shuttingDown = false;
  let closeHandle:
    | ((options?: { refuseOnDrainTimeout?: boolean; drainTimeoutMs?: number }) => Promise<void>)
    | null = null;
  const mcpClients = new Map<
    string,
    {
      host: AiHostId;
      instanceId: string;
      pid: number | null;
      version: string | null;
      lastSeenAt: string;
      lastSeenAtMs: number;
    }
  >();
  let lastMcpSeenAt: string | null = null;
  const lastMcpBroadcastMsByHost: Record<AiHostId, number> = {
    antigravity: 0,
    codex: 0,
  };
  const activitiesByKey = new Map<
    string,
    { state: AgentActivityState; timer: ReturnType<typeof setTimeout> }
  >();
  let agentActivitySeq = 0;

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

  const pruneExpiredActivities = (): void => {
    const now = Date.now();
    for (const [key, entry] of activitiesByKey.entries()) {
      if (Date.parse(entry.state.expiresAt) <= now) {
        clearTimeout(entry.timer);
        activitiesByKey.delete(key);
      }
    }
  };

  const getLiveAgentActivity = (filter?: {
    host?: AiHostId;
    projectId?: string;
    artifactId?: string | null;
  }): AgentActivityState | null => {
    pruneExpiredActivities();
    let best: AgentActivityState | null = null;
    let bestScore = -1;
    for (const { state } of activitiesByKey.values()) {
      if (filter?.host && state.host !== filter.host) {
        continue;
      }
      if (filter?.projectId && state.projectId !== filter.projectId) {
        continue;
      }
      if (
        filter?.artifactId !== undefined &&
        (state.artifactId ?? null) !== (filter.artifactId ?? null)
      ) {
        continue;
      }
      const isActivePhase = state.phase === 'working' || state.phase === 'applying';
      const matchesContext = Boolean(
        activeContext &&
          activeContext.projectId === state.projectId &&
          (!state.artifactId || activeContext.artifactId === state.artifactId),
      );
      const priority = (isActivePhase ? 1_000_000 : 0) + (matchesContext ? 100_000 : 0);
      const updatedMs = Date.parse(state.updatedAt) || 0;
      const score = priority * 1e13 + updatedMs;
      if (score > bestScore) {
        bestScore = score;
        best = state;
      }
    }
    return best;
  };

  const activityKeyFor = (
    hostName: AiHostId | undefined,
    projectId: string,
    artifactId: string | null,
  ): string => `${hostName ?? 'default'}:${projectId}:${artifactId ?? '*'}`;

  const setAgentActivity = (input: SetAgentActivityRequest | null): AgentActivityState | null => {
    if (!input) {
      for (const entry of activitiesByKey.values()) {
        clearTimeout(entry.timer);
      }
      activitiesByKey.clear();
      broadcast({
        type: 'agent.activity',
        activity: null,
      });
      return null;
    }

    const nextArtifactId =
      typeof input.artifactId === 'string' && input.artifactId.trim()
        ? input.artifactId.trim()
        : null;

    if (input.phase === 'idle') {
      let cleared = false;
      for (const [key, entry] of activitiesByKey.entries()) {
        const sameHost = !input.host || entry.state.host === input.host;
        const sameProject = !input.projectId || entry.state.projectId === input.projectId;
        const sameArtifact =
          nextArtifactId === null || (entry.state.artifactId ?? null) === nextArtifactId;
        if (sameHost && sameProject && sameArtifact) {
          clearTimeout(entry.timer);
          activitiesByKey.delete(key);
          cleared = true;
        }
      }
      const fallback = getLiveAgentActivity();
      if (cleared || !fallback) {
        broadcast({
          type: 'agent.activity',
          activity: fallback,
          projectId: fallback?.projectId ?? input.projectId,
          artifactId: fallback?.artifactId ?? nextArtifactId,
        });
      }
      return fallback;
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const nextFrameId =
      typeof input.frameId === 'string' && input.frameId.trim() ? input.frameId.trim() : null;
    const key = activityKeyFor(input.host, input.projectId, nextArtifactId);
    const existingEntry = activitiesByKey.get(key);
    const prev = existingEntry?.state ?? getLiveAgentActivity({
      host: input.host,
      projectId: input.projectId,
      artifactId: nextArtifactId,
    });
    const sameTarget = Boolean(
      prev &&
        prev.projectId === input.projectId &&
        (prev.artifactId ?? null) === nextArtifactId &&
        prev.host === input.host,
    );

    if (existingEntry) {
      clearTimeout(existingEntry.timer);
      activitiesByKey.delete(key);
    }

    // If a working task had artifactId = null (project-level) and now completes on a specific artifact,
    // clear that same host's project-level working entry so it doesn't linger.
    if (input.phase !== 'working' && nextArtifactId !== null) {
      const wildcardKey = activityKeyFor(input.host, input.projectId, null);
      const wildcard = activitiesByKey.get(wildcardKey);
      if (wildcard) {
        clearTimeout(wildcard.timer);
        activitiesByKey.delete(wildcardKey);
      }
    }

    const ttlMs =
      input.phase === 'working'
        ? Math.max(5_000, Math.min(180_000, Math.round(input.ttlMs ?? 90_000)))
        : input.phase === 'applying'
          ? 6_000
          : input.phase === 'done'
            ? 3_000
            : 4_500;

    const cleanMessage =
      typeof input.message === 'string' && input.message.trim()
        ? input.message.trim().slice(0, 140)
        : undefined;

    agentActivitySeq += 1;
    const resolvedHost = input.host ?? (sameTarget && prev ? prev.host : undefined);
    const next: AgentActivityState = {
      id: sameTarget && prev ? prev.id : `act_${nowMs}_${agentActivitySeq}`,
      projectId: input.projectId,
      artifactId: nextArtifactId,
      frameId: nextFrameId,
      ...(resolvedHost ? { host: resolvedHost } : {}),
      phase: input.phase,
      ...(cleanMessage ? { message: cleanMessage } : {}),
      ...(input.operation ? { operation: input.operation } : {}),
      startedAt: sameTarget && prev ? prev.startedAt : nowIso,
      updatedAt: nowIso,
      expiresAt: new Date(nowMs + ttlMs).toISOString(),
    };

    const timer = setTimeout(() => {
      const cur = activitiesByKey.get(key);
      if (cur && cur.state.id === next.id) {
        activitiesByKey.delete(key);
        const remaining = getLiveAgentActivity();
        broadcast({
          type: 'agent.activity',
          activity: remaining,
          projectId: remaining?.projectId ?? next.projectId,
          artifactId: remaining?.artifactId ?? next.artifactId ?? null,
        });
      }
    }, ttlMs);
    timer.unref?.();
    activitiesByKey.set(key, { state: next, timer });

    const displayed = getLiveAgentActivity() ?? next;
    broadcast({
      type: 'agent.activity',
      activity: displayed,
      projectId: displayed.projectId,
      artifactId: displayed.artifactId ?? null,
    });
    return next;
  };

  const getMcpClientsSnapshot = (): DaemonMcpClientEntry[] =>
    [...mcpClients.values()]
      .sort((a, b) => b.lastSeenAtMs - a.lastSeenAtMs)
      .map((entry) => ({
        host: entry.host,
        instanceId: entry.instanceId,
        pid: entry.pid,
        version: entry.version,
        lastSeenAt: entry.lastSeenAt,
      }));

  const getMcpHostsSummary = (): Record<AiHostId, DaemonMcpHostStatus> => {
    const summary: Record<AiHostId, DaemonMcpHostStatus> = {
      antigravity: { connected: false, lastSeenAt: null, activeCount: 0 },
      codex: { connected: false, lastSeenAt: null, activeCount: 0 },
    };
    const latestMsByHost: Record<AiHostId, number> = {
      antigravity: -1,
      codex: -1,
    };
    for (const entry of mcpClients.values()) {
      const bucket = summary[entry.host];
      bucket.activeCount += 1;
      bucket.connected = true;
      if (entry.lastSeenAtMs > latestMsByHost[entry.host]) {
        latestMsByHost[entry.host] = entry.lastSeenAtMs;
        bucket.lastSeenAt = entry.lastSeenAt;
      }
    }
    return summary;
  };

  const getActiveHosts = (): AiHostId[] => {
    const active = new Set<AiHostId>();
    for (const entry of mcpClients.values()) {
      active.add(entry.host);
    }
    return KNOWN_AI_HOSTS.filter((h) => active.has(h));
  };

  const hasClientsForHost = (targetHost: AiHostId): boolean => {
    for (const entry of mcpClients.values()) {
      if (entry.host === targetHost) {
        return true;
      }
    }
    return false;
  };

  const recomputeMcpLastSeen = (): string | null => {
    let latest: string | null = null;
    let latestMs = -1;
    for (const entry of mcpClients.values()) {
      if (entry.lastSeenAtMs > latestMs) {
        latestMs = entry.lastSeenAtMs;
        latest = entry.lastSeenAt;
      }
    }
    lastMcpSeenAt = latest;
    return latest;
  };

  const pruneDeadMcpClients = (): void => {
    const hadHost: Record<AiHostId, boolean> = {
      antigravity: hasClientsForHost('antigravity'),
      codex: hasClientsForHost('codex'),
    };
    const nowMs = Date.now();
    let removedAny = false;
    for (const [key, entry] of mcpClients.entries()) {
      const deadPid = entry.pid !== null && !isProcessAlive(entry.pid);
      const staleHeartbeat = nowMs - entry.lastSeenAtMs > mcpClientTtlMs;
      if (deadPid || staleHeartbeat) {
        mcpClients.delete(key);
        removedAny = true;
      }
    }
    if (removedAny) {
      recomputeMcpLastSeen();
      const activeHosts = getActiveHosts();
      for (const h of KNOWN_AI_HOSTS) {
        if (hadHost[h] && !hasClientsForHost(h)) {
          broadcast({ type: 'mcp.disconnected', host: h, activeHosts });
        }
      }
    }
  };

  const handleRequest = async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> => {
    const method = (req.method ?? 'GET').toUpperCase();
    const url = new URL(req.url ?? '/', `http://${host}`);
    const pathname = url.pathname;
    const rawOrigin = Array.isArray(req.headers.origin)
      ? req.headers.origin[0]
      : req.headers.origin;
    const rawSessionToken = Array.isArray(req.headers['x-antielement-token'])
      ? req.headers['x-antielement-token'][0]
      : req.headers['x-antielement-token'];
    const hasValidSessionToken = Boolean(
      rawSessionToken && rawSessionToken.trim() === sessionToken,
    );
    const isStudioOrigin = isTrustedStudioOrigin(rawOrigin);
    const isTrustedOrigin = isStudioOrigin || hasValidSessionToken;
    const isMotionPreviewPath = isMotionArtifactPreviewPathname(pathname);
    const isPublicMotionRuntime = isPublicMotionPreviewRequest(method, pathname);

    if (method === 'OPTIONS' && !isMotionPreviewPath && !isPublicMotionRuntime) {
      // Packaged Electron `file://` renderer sends `Origin: null` on preflight before attaching
      // `X-Antielement-Token`; allow the preflight and enforce the token on the actual request.
      if (
        isTrustedOrigin ||
        rawOrigin?.trim() === 'null' ||
        isPublicCrossOriginCaptureEndpoint('POST', pathname) ||
        isPublicCrossOriginCaptureEndpoint('GET', pathname)
      ) {
        setCorsHeaders(res, rawOrigin || '*');
        res.writeHead(204);
        res.end();
        return;
      }
      res.writeHead(403);
      res.end();
      return;
    }

    if (
      !isMotionPreviewPath &&
      rawOrigin &&
      !isTrustedOrigin &&
      !isPublicCrossOriginCaptureEndpoint(method, pathname)
    ) {
      throw new HttpRequestError(
        403,
        `Cross-origin request from "${rawOrigin}" is not permitted on ${method} ${pathname}.`,
      );
    }
    const rawMutationId = req.headers['x-antielement-mutation-id'];
    const mutationId =
      typeof rawMutationId === 'string' && rawMutationId.trim() ? rawMutationId.trim() : undefined;
    const baseUrl = `http://${info?.host ?? host}:${info?.port ?? requestedPort}`;
    const mcpHost = parseMcpClientHost(req.headers);

    if (method === 'POST' && pathname === '/api/daemon/shutdown') {
      const rawToken = req.headers['x-antielement-control-token'];
      const suppliedToken = typeof rawToken === 'string' ? rawToken.trim() : '';
      if (!suppliedToken || !timingSafeTokenMatch(controlToken, suppliedToken)) {
        throw new HttpRequestError(403, 'Invalid or missing Daemon control token.');
      }
      const body = await readJsonBody(req).catch((): Record<string, unknown> => ({}));
      const reason =
        typeof body.reason === 'string' && body.reason.trim()
          ? body.reason.trim()
          : 'external-shutdown';
      const replacedByVersion =
        typeof body.replacedByVersion === 'string' && body.replacedByVersion.trim()
          ? body.replacedByVersion.trim()
          : undefined;

      if (!shuttingDown) {
        shuttingDown = true;
        broadcast({
          type: 'daemon.replacing',
          reason,
          ...(replacedByVersion ? { replacedByVersion } : {}),
        });
        setImmediate(() => {
          const handle = closeHandle;
          if (!handle) {
            return;
          }
          void handle({ refuseOnDrainTimeout: true })
            .then(() => {
              options.onExternalShutdown?.(reason);
            })
            .catch((err) => {
              if (err instanceof DaemonDrainTimeoutError) {
                console.warn(`[antielement-daemon] ${err.message}`);
                return;
              }
              console.error('[antielement-daemon] Graceful shutdown error:', err);
            });
        });
      }
      sendJson(res, 200, { ok: true, pid: process.pid, instanceId });
      return;
    }

    if (shuttingDown && pathname !== '/healthz') {
      sendJson(res, 503, { error: 'Daemon is shutting down for replacement.' });
      return;
    }

    if (method === 'GET' && pathname === '/capture-client.js') {
      const script = buildStandaloneCaptureClientScript(baseUrl);
      setCorsHeaders(res);
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Content-Length': Buffer.byteLength(script),
        'Cache-Control': 'no-store',
      });
      res.end(script);
      return;
    }

    if (method === 'GET' && pathname === '/capture-picker.js') {
      const script = buildCapturePickerScript(baseUrl);
      setCorsHeaders(res);
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Content-Length': Buffer.byteLength(script),
        'Cache-Control': 'no-store',
      });
      res.end(script);
      return;
    }

    if (method === 'POST' && pathname === '/api/mcp/disconnect') {
      const body = await readJsonBody(req).catch((): Record<string, unknown> => ({}));
      const rawInstance = req.headers['x-antielement-mcp-instance'];
      const headerInstance =
        typeof rawInstance === 'string' && rawInstance.trim() ? rawInstance.trim() : null;
      const bodyInstance =
        typeof body.instanceId === 'string' && body.instanceId.trim()
          ? body.instanceId.trim()
          : null;
      const targetInstance = headerInstance ?? bodyInstance;
      const headerPid = parseOptionalPidHeader(req.headers['x-antielement-mcp-pid']);
      const bodyPid =
        typeof body.pid === 'number' && Number.isInteger(body.pid) && body.pid > 0
          ? body.pid
          : null;
      const targetPid = headerPid ?? bodyPid;
      const hadHost: Record<AiHostId, boolean> = {
        antigravity: hasClientsForHost('antigravity'),
        codex: hasClientsForHost('codex'),
      };
      const targetHost = mcpHost ?? 'antigravity';
      if (targetInstance) {
        mcpClients.delete(`${targetHost}:${targetInstance}`);
      } else if (targetPid !== null) {
        mcpClients.delete(`${targetHost}:pid:${targetPid}`);
        for (const [key, entry] of mcpClients.entries()) {
          if (entry.host === targetHost && entry.pid === targetPid) {
            mcpClients.delete(key);
          }
        }
      } else {
        mcpClients.delete(`${targetHost}:legacy`);
      }
      pruneDeadMcpClients();
      recomputeMcpLastSeen();
      const activeHosts = getActiveHosts();
      for (const h of KNOWN_AI_HOSTS) {
        if (hadHost[h] && !hasClientsForHost(h)) {
          broadcast({ type: 'mcp.disconnected', host: h, activeHosts });
        }
      }
      sendJson(res, 200, {
        ok: true,
        activeClients: mcpClients.size,
        mcpHosts: getMcpHostsSummary(),
      });
      return;
    }

    const isMcpRequest = mcpHost !== null;
    if (isMcpRequest) {
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const mcpPid = parseOptionalPidHeader(req.headers['x-antielement-mcp-pid']);
      const rawVer = req.headers['x-antielement-mcp-version'];
      const mcpVersion =
        typeof rawVer === 'string' && rawVer.trim() ? rawVer.trim() : null;
      const rawInstance = req.headers['x-antielement-mcp-instance'];
      const mcpInstanceId =
        typeof rawInstance === 'string' && rawInstance.trim()
          ? rawInstance.trim()
          : mcpPid !== null
            ? `pid:${mcpPid}`
            : 'legacy';
      const clientKey = `${mcpHost}:${mcpInstanceId}`;
      const wasHostDisconnected = !hasClientsForHost(mcpHost);
      mcpClients.set(clientKey, {
        host: mcpHost,
        instanceId: mcpInstanceId,
        pid: mcpPid,
        version: mcpVersion,
        lastSeenAt: nowIso,
        lastSeenAtMs: nowMs,
      });
      lastMcpSeenAt = nowIso;
      if (wasHostDisconnected || nowMs - lastMcpBroadcastMsByHost[mcpHost] >= 5000) {
        lastMcpBroadcastMsByHost[mcpHost] = nowMs;
        broadcast({ type: 'mcp.connected', lastSeenAt: nowIso, host: mcpHost });
      }
    }

    if (method === 'GET' && pathname === '/healthz') {
      pruneDeadMcpClients();
      sendJson(res, 200, {
        ok: true,
        service: DAEMON_SERVICE_NAME,
        pid: process.pid,
        port: info?.port ?? requestedPort,
        version: DAEMON_VERSION,
        protocolVersion: DAEMON_PROTOCOL_VERSION,
        instanceId,
        mode: runMode,
        ...(shuttingDown ? { draining: true } : {}),
        startedAt: info?.startedAt ?? new Date(startedAtMs).toISOString(),
        uptimeMs: Date.now() - startedAtMs,
        mcpLastSeenAt: lastMcpSeenAt,
        mcpActiveCount: mcpClients.size,
        mcpHosts: getMcpHostsSummary(),
        mcpClients: getMcpClientsSnapshot(),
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

    if (pathname === '/api/studio/activity') {
      if (method === 'GET') {
        sendJson(res, 200, { activity: getLiveAgentActivity() });
        return;
      }
      if (method === 'PUT') {
        const body = await readJsonBody(req);
        const rawPhase = body.phase;
        if (
          rawPhase !== 'working' &&
          rawPhase !== 'applying' &&
          rawPhase !== 'done' &&
          rawPhase !== 'error' &&
          rawPhase !== 'idle'
        ) {
          throw new HttpRequestError(
            400,
            'Invalid "phase" in studio activity (expected working, applying, done, error, or idle).',
          );
        }
        const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';
        if (rawPhase !== 'idle' && !projectId) {
          throw new HttpRequestError(400, '"projectId" is required when setting studio activity.');
        }
        const artifactId =
          typeof body.artifactId === 'string' && body.artifactId.trim()
            ? body.artifactId.trim()
            : null;
        const frameId =
          typeof body.frameId === 'string' && body.frameId.trim() ? body.frameId.trim() : null;
        const message = typeof body.message === 'string' ? body.message : undefined;
        const operation = typeof body.operation === 'string' ? body.operation : undefined;
        const ttlMs = typeof body.ttlMs === 'number' && Number.isFinite(body.ttlMs) ? body.ttlMs : undefined;
        const activity = setAgentActivity(
          rawPhase === 'idle'
            ? {
                projectId: projectId || getLiveAgentActivity()?.projectId || '',
                artifactId,
                ...(mcpHost ? { host: mcpHost } : {}),
                phase: 'idle',
              }
            : {
                projectId,
                artifactId,
                frameId,
                ...(mcpHost ? { host: mcpHost } : {}),
                phase: rawPhase as AgentActivityPhase,
                message,
                operation,
                ttlMs,
              },
        );
        sendJson(res, 200, { activity });
        return;
      }
    }

    if (pathname === '/api/studio/trusted-workspaces') {
      if (!isTrustedWorkspaceControlCaller(rawOrigin, hasValidSessionToken)) {
        throw new HttpRequestError(
          403,
          'Workspace trust settings require vibit desktop authentication.',
        );
      }
      if (method === 'GET') {
        const trustState = await getWorkspaceTrustState(homeDir);
        sendJson(res, 200, trustState);
        return;
      }
      if (method === 'PUT') {
        if (isMcpRequest) {
          throw new HttpRequestError(
            403,
            'Workspace trust can only be changed by the user in vibit.',
          );
        }
        const body = await readJsonBody(req);
        const workspacePath =
          typeof body.workspacePath === 'string' ? body.workspacePath.trim() : '';
        if (!workspacePath || typeof body.trusted !== 'boolean') {
          throw new HttpRequestError(
            400,
            '"workspacePath" (string) and "trusted" (boolean) are required.',
          );
        }
        const trustState = await setWorkspaceTrust(workspacePath, body.trusted, homeDir);
        sendJson(res, 200, trustState);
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
      if (artifact.archived) {
        throw new StoreError(
          409,
          `Artifact "${artifactId}" is archived. Unarchive it before opening.`,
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

      const skipped = alreadyActive && !focusWindow;
      if (!skipped) {
        broadcast({
          type: 'studio.openArtifact',
          projectId,
          artifactId,
          ...(!alreadyActive && frameId ? { frameId } : {}),
          ...(focusWindow ? { focusWindow: true } : {}),
          ...(alreadyActive ? { alreadyActive: true } : {}),
          manifest,
        });
      }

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

      const liveAct = isMcpRequest ? getLiveAgentActivity({ host: mcpHost }) : null;
      if (
        isMcpRequest &&
        liveAct &&
        liveAct.phase === 'working' &&
        liveAct.projectId === projectId &&
        (!liveAct.artifactId || liveAct.artifactId === artifactId)
      ) {
        setAgentActivity({
          projectId,
          artifactId,
          frameId: frameId ?? liveAct.frameId ?? null,
          host: mcpHost,
          phase: 'done',
          operation: 'open_artifact',
        });
      }

      const result: OpenArtifactResult = {
        opened: connectedClients > 0,
        alreadyActive,
        ...(skipped ? { skipped: true } : {}),
        connectedClients,
        projectId,
        artifactId,
        artifactTitle: artifact.title,
        ...(frameId ? { frameId } : {}),
      };
      sendJson(res, 200, result);
      return;
    }

    if (
      pathname.startsWith('/api/vendor-libs') &&
      await tryHandleVendorLibRoute({
        req,
        res,
        method,
        pathname,
        homeDir,
        options,
        decodeSegment,
        readJsonBody,
        sendJson,
        setCorsHeaders,
        broadcast,
      })
    ) {
      return;
    }

    if (
      await tryHandleVideoMotionRoute({
        req,
        res,
        method,
        url,
        pathname,
        baseUrl,
        homeDir,
        rawOrigin,
        hasValidSessionToken,
        isTrustedStudioOrigin: isStudioOrigin,
        previewSigner: motionPreviewSigner,
        isMcpRequest,
        mcpHost,
        mutationId,
        driver: motionDriver,
        readJsonBody,
        sendJson,
        broadcast,
        onMcpOperationDone: ({ projectId: pid, artifactId: aid, operation }) => {
          if (getLiveAgentActivity({ host: mcpHost ?? undefined })?.phase !== 'working') {
            setAgentActivity({
              projectId: pid,
              artifactId: aid,
              host: mcpHost ?? undefined,
              phase: 'done',
              operation,
            });
          }
        },
      })
    ) {
      return;
    }

    if (pathname === '/api/projects') {
      if (method === 'GET') {
        const projects = await listProjects(homeDir);
        if (rawOrigin && !isTrustedOrigin) {
          // Cross-origin bookmarklet/page callers only need minimal picker fields (never leak paths/artifacts).
          sendJson(res, 200, {
            projects: projects.map((p) => ({ id: p.id, name: p.name })),
          });
          return;
        }
        const workspacePathParam = url.searchParams.get('workspacePath')?.trim();
        if (workspacePathParam) {
          const workspaceMatch = await matchProjectForWorkspace(projects, workspacePathParam);
          sendJson(res, 200, { projects, workspaceMatch });
          return;
        }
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

    if (parts.length === 5 && parts[3] === 'icons' && method === 'POST') {
      const operation = parts[4]!;
      const body = await readJsonBody(req, operation === 'compile' ? 25 * 1024 * 1024 : 128 * 1024);
      if (operation === 'apply') {
        const { meta, manifest } = await applyArtifactIcons(projectId, body, homeDir);
        broadcast({ type: 'artifact.updated', projectId, artifactId: meta.id, updatedAt: meta.updatedAt });
        broadcast({ type: 'project.updated', projectId, manifest });
        sendJson(res, 200, { artifactId: meta.id, updatedAt: meta.updatedAt, names: body.names });
      } else {
        sendJson(res, 200, await iconOperation(projectId, operation, body, homeDir));
      }
      return;
    }

    // /api/projects/:projectId
    if (parts.length === 3) {
      if (method === 'GET') {
        const snapshot = await getProjectSnapshot(projectId, homeDir);
        sendJson(res, 200, snapshot);
        return;
      }
      if (method === 'PATCH') {
        const body = await readJsonBody(req);
        if (isMcpRequest && body.designSystemLocked !== undefined) {
          throw new HttpRequestError(
            403,
            'Lock state can only be changed by the user in vibit.',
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

    // /api/projects/:projectId/fonts
    if (parts.length === 4 && parts[3] === 'fonts') {
      if (method === 'GET') {
        const artifactIdParam = url.searchParams.get('artifactId') ?? undefined;
        const result = await listWorkspaceFonts(projectId, artifactIdParam, homeDir);
        sendJson(res, 200, {
          ...result,
          fonts: attachFontFileUrls(result.fonts, baseUrl, projectId, artifactIdParam),
          builtinFonts: [...BUILTIN_CURATED_FONTS],
        });
        return;
      }
      if (method === 'POST') {
        const body = await readJsonBody(req, 32 * 1024 * 1024);
        const result = await injectWorkspaceFonts(
          projectId,
          body as unknown as InjectFontsRequest,
          homeDir,
        );
        broadcast({
          type: 'fonts.updated',
          projectId,
          ...(result.artifactId ? { artifactId: result.artifactId } : {}),
          scope: result.scope,
          updatedAt: result.updatedAt,
        });
        if (isMcpRequest && getLiveAgentActivity({ host: mcpHost })?.phase !== 'working') {
          setAgentActivity({
            projectId,
            artifactId: result.artifactId ?? null,
            host: mcpHost,
            phase: 'done',
            operation: 'inject_fonts',
          });
        }
        sendJson(res, 200, {
          ...result,
          injected: attachFontFileUrls(result.injected, baseUrl, projectId, result.artifactId),
          fonts: attachFontFileUrls(result.fonts, baseUrl, projectId, result.artifactId),
        });
        return;
      }
    }

    // /api/projects/:projectId/fonts/forge/prepare
    if (
      parts.length === 6 &&
      parts[3] === 'fonts' &&
      parts[4] === 'forge' &&
      parts[5] === 'prepare' &&
      method === 'POST'
    ) {
      const body = await readJsonBody(req, 4 * 1024 * 1024);
      const result = await prepareProjectFontGrid(
        projectId,
        body as unknown as PrepareFontGridRequest,
        homeDir,
      );
      sendJson(res, 200, result);
      return;
    }

    // /api/projects/:projectId/fonts/forge/compile
    if (
      parts.length === 6 &&
      parts[3] === 'fonts' &&
      parts[4] === 'forge' &&
      parts[5] === 'compile' &&
      method === 'POST'
    ) {
      const body = await readJsonBody(req, 32 * 1024 * 1024);
      const result = await compileProjectFontFromGrid(
        projectId,
        body as unknown as CompileFontFromGridRequest,
        { host: mcpHost ?? undefined, homeDir },
      );
      if (result.autoInjected && result.scope) {
        broadcast({
          type: 'fonts.updated',
          projectId,
          ...(result.artifactId ? { artifactId: result.artifactId } : {}),
          scope: result.scope,
          updatedAt: result.updatedAt,
        });
        if (isMcpRequest && getLiveAgentActivity({ host: mcpHost })?.phase !== 'working') {
          setAgentActivity({
            projectId,
            artifactId: result.artifactId ?? null,
            host: mcpHost,
            phase: 'done',
            operation: 'compile_font_from_grid',
          });
        }
      }
      sendJson(res, 200, {
        ...result,
        ...(result.injected
          ? { injected: attachFontFileUrls(result.injected, baseUrl, projectId, result.artifactId) }
          : {}),
        ...(result.fonts
          ? { fonts: attachFontFileUrls(result.fonts, baseUrl, projectId, result.artifactId) }
          : {}),
      });
      return;
    }

    // /api/projects/:projectId/fonts/:fontId/export
    if (
      parts.length === 6 &&
      parts[3] === 'fonts' &&
      parts[4] &&
      parts[4] !== 'files' &&
      parts[4] !== 'forge' &&
      parts[5] === 'export' &&
      method === 'GET'
    ) {
      const fontId = decodeSegment(parts[4]);
      const scopeParam = url.searchParams.get('scope');
      const scope: WorkspaceFontScope | undefined =
        scopeParam === 'project' || scopeParam === 'artifact' || scopeParam === 'design-system'
          ? scopeParam
          : undefined;
      const artifactIdParam = url.searchParams.get('artifactId') ?? undefined;
      const includeFamilyStylesParam = url.searchParams.get('includeFamilyStyles');
      const includeFamilyStyles =
        includeFamilyStylesParam === '1' || includeFamilyStylesParam === 'true';
      const { zipBuffer, fileName } = await buildWorkspaceFontExportZip(
        projectId,
        fontId,
        { scope, artifactId: artifactIdParam, includeFamilyStyles },
        homeDir,
      );
      setCorsHeaders(res);
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Length': zipBuffer.byteLength,
        'Content-Disposition': `attachment; filename="${fileName}"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(zipBuffer);
      return;
    }

    // /api/projects/:projectId/fonts/files/:fileName
    if (
      parts.length === 6 &&
      parts[3] === 'fonts' &&
      parts[4] === 'files' &&
      parts[5] &&
      method === 'GET'
    ) {
      const fileName = decodeSegment(parts[5]);
      const { buffer, mimeType } = await readWorkspaceFontBinary(
        projectId,
        'project',
        fileName,
        undefined,
        homeDir,
      );
      sendBinary(res, 200, buffer, mimeType);
      return;
    }

    // /api/projects/:projectId/fonts/:fontId
    if (parts.length === 5 && parts[3] === 'fonts' && parts[4] && method === 'DELETE') {
      const fontId = decodeSegment(parts[4]);
      const scopeParam = url.searchParams.get('scope');
      const scope =
        scopeParam === 'project' || scopeParam === 'artifact' ? scopeParam : undefined;
      const artifactIdParam = url.searchParams.get('artifactId') ?? undefined;
      const result = await removeWorkspaceFont(
        projectId,
        fontId,
        { scope, artifactId: artifactIdParam },
        homeDir,
      );
      broadcast({
        type: 'fonts.updated',
        projectId,
        ...(result.artifactId ? { artifactId: result.artifactId } : {}),
        scope: result.scope,
        updatedAt: result.updatedAt,
      });
      sendJson(res, 200, result);
      return;
    }

    // /api/projects/:projectId/design-system/fonts/files/:fileName
    if (
      parts.length === 7 &&
      parts[3] === 'design-system' &&
      parts[4] === 'fonts' &&
      parts[5] === 'files' &&
      parts[6] &&
      method === 'GET'
    ) {
      const fileName = decodeSegment(parts[6]);
      const artifactIdParam = url.searchParams.get('artifactId') ?? undefined;
      const { buffer, mimeType } = await readWorkspaceFontBinary(
        projectId,
        'design-system',
        fileName,
        artifactIdParam,
        homeDir,
      );
      sendBinary(res, 200, buffer, mimeType);
      return;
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
          if (isMcpRequest) {
            setAgentActivity({
              projectId,
              artifactId: result.artifact.meta.id,
              host: mcpHost,
              phase: 'done',
              operation: 'upsert_design_system_package',
            });
          }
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
      if (isMcpRequest) {
        setAgentActivity({
          projectId,
          artifactId: result.meta.id,
          host: mcpHost,
          phase: 'done',
          operation: 'import_claude_bundle',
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
          await ensureMotionArtifactStarterIfEmpty(projectId, artifactId, homeDir);
          const detail = await getArtifact(projectId, artifactId, homeDir);
          if (detail.meta.kind === 'motion' && detail.comments.length > 0) {
            const enriched = await enrichCommentsWithMotionAnchors({
              projectId,
              artifactId,
              comments: detail.comments,
              homeDir,
              resolveAnchorFn: resolveMotionCommentAnchor,
            });
            sendJson(res, 200, { ...detail, comments: enriched.comments });
            return;
          }
          sendJson(res, 200, detail);
          return;
        }
        if (method === 'PUT') {
          const body = await readJsonBody(req);
          const preserveStyleOverrides =
            body.preserveStyleOverrides !== undefined
              ? body.preserveStyleOverrides === true
              : isMcpRequest;
          const result = await upsertArtifact(
            projectId,
            artifactId,
            {
              ...(body as unknown as UpsertArtifactInput),
              preserveStyleOverrides,
            },
            homeDir,
            html => resolveIcons(projectId, html, homeDir),
          );
          broadcast({
            type: 'artifact.updated',
            projectId,
            artifactId,
            updatedAt: result.manifest.updatedAt,
            ...(mutationId ? { mutationId } : {}),
          });
          broadcast({ type: 'project.updated', projectId, manifest: result.manifest });
          if (isMcpRequest) {
            setAgentActivity({
              projectId,
              artifactId,
              host: mcpHost,
              phase: 'done',
              operation: 'upsert_artifact',
            });
          }
          sendJson(res, 200, {
            meta: result.meta,
            editModeDefaults: result.editModeDefaults,
            tweakState: result.tweakState,
            vendorLibs: result.vendorLibs,
            preservedStyleOverridesCount: result.preservedStyleOverridesCount,
          });
          return;
        }
        if (method === 'PATCH') {
          const body = await readJsonBody(req);
          if (isMcpRequest && body.locked !== undefined) {
            throw new HttpRequestError(
              403,
              'Lock state can only be changed by the user in vibit.',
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

      if (parts.length === 6 && parts[5] === 'payload' && method === 'PUT') {
        const body = await readJsonBody(req);
        const result = await upsertArtifactPayload(
          projectId,
          artifactId,
          body as unknown as UpsertArtifactPayloadInput,
          homeDir,
        );
        broadcast({
          type: 'artifact.updated',
          projectId,
          artifactId,
          updatedAt: result.manifest.updatedAt,
          ...(mutationId ? { mutationId } : {}),
        });
        broadcast({ type: 'project.updated', projectId, manifest: result.manifest });
        if (isMcpRequest) {
          setAgentActivity({
            projectId,
            artifactId,
            host: mcpHost,
            phase: 'done',
            operation: 'upsert_typed_artifact',
          });
        }
        sendJson(res, 200, {
          meta: result.meta,
          payload: result.payload,
          manifest: result.manifest,
        });
        return;
      }

      if (parts.length === 6 && parts[5] === 'refs' && method === 'PATCH') {
        const body = await readJsonObjectOrArray(req);
        const rawRefs = Array.isArray(body) ? body : body.refs;
        const result = await updateArtifactRefs(projectId, artifactId, rawRefs, homeDir);
        broadcast({
          type: 'artifact.updated',
          projectId,
          artifactId,
          updatedAt: result.manifest.updatedAt,
          ...(mutationId ? { mutationId } : {}),
        });
        broadcast({ type: 'project.updated', projectId, manifest: result.manifest });
        sendJson(res, 200, {
          meta: result.meta,
          refs: result.refs,
          effectiveRefs: result.effectiveRefs,
          manifest: result.manifest,
        });
        return;
      }

      if (parts.length === 6 && parts[5] === 'duplicate' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = await duplicateArtifact(
          projectId,
          artifactId,
          body as unknown as DuplicateArtifactInput,
          homeDir,
        );
        if (!result.meta.archived) {
          broadcast({
            type: 'artifact.updated',
            projectId,
            artifactId: result.meta.id,
            updatedAt: result.meta.updatedAt,
            ...(mutationId ? { mutationId } : {}),
          });
        }
        broadcast({ type: 'project.updated', projectId, manifest: result.manifest });
        sendJson(res, 200, { meta: result.meta, manifest: result.manifest });
        return;
      }

      if (parts.length === 6 && parts[5] === 'move' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = await moveArtifact(
          projectId,
          artifactId,
          body as unknown as MoveArtifactInput,
          homeDir,
        );
        if (
          activeContext &&
          activeContext.projectId === projectId &&
          activeContext.artifactId === artifactId
        ) {
          activeContext = {
            ...activeContext,
            projectId: result.targetProjectId,
            artifactId: result.meta.id,
            updatedAt: new Date().toISOString(),
          };
        }
        broadcast({ type: 'artifact.deleted', projectId, artifactId });
        broadcast({ type: 'project.updated', projectId, manifest: result.sourceManifest });
        if (!result.meta.archived) {
          broadcast({
            type: 'artifact.updated',
            projectId: result.targetProjectId,
            artifactId: result.meta.id,
            updatedAt: result.meta.updatedAt,
            ...(mutationId ? { mutationId } : {}),
          });
        }
        broadcast({
          type: 'project.updated',
          projectId: result.targetProjectId,
          manifest: result.targetManifest,
        });
        const projects = await listProjects(homeDir);
        broadcast({ type: 'projects.updated', projects });
        sendJson(res, 200, result);
        return;
      }

      if (parts.length === 6 && parts[5] === 'archive' && method === 'POST') {
        const result = await archiveArtifact(projectId, artifactId, homeDir);
        if (
          activeContext &&
          activeContext.projectId === projectId &&
          activeContext.artifactId === artifactId
        ) {
          activeContext = {
            view: 'home',
            projectId: null,
            artifactId: null,
            frameId: null,
            ...(persistedLocale ? { locale: persistedLocale } : {}),
            updatedAt: new Date().toISOString(),
          };
        }
        broadcast({ type: 'project.updated', projectId, manifest: result.manifest });
        sendJson(res, 200, {
          meta: result.meta,
          originalBytes: result.originalBytes,
          compressedBytes: result.compressedBytes,
          savedBytes: result.savedBytes,
        });
        return;
      }

      if (parts.length === 6 && parts[5] === 'unarchive' && method === 'POST') {
        const result = await unarchiveArtifact(projectId, artifactId, homeDir);
        broadcast({ type: 'project.updated', projectId, manifest: result.manifest });
        sendJson(res, 200, { meta: result.meta });
        return;
      }

      if (parts.length === 6 && parts[5] === 'locks') {
        if (method === 'GET') {
          const locks = await getArtifactLocks(projectId, artifactId, homeDir);
          sendJson(res, 200, { locks });
          return;
        }
        if (method === 'PUT') {
          if (isMcpRequest) {
            throw new HttpRequestError(
              403,
              'Lock state can only be changed by the user in vibit.',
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
        const preserveStyleOverrides =
          body.preserveStyleOverrides !== undefined
            ? body.preserveStyleOverrides === true
            : isMcpRequest;
        const result = await patchArtifactFrame(
          projectId,
          artifactId,
          frameId,
          {
            ...(body as unknown as PatchArtifactFrameInput),
            preserveStyleOverrides,
          },
          homeDir,
        );
        broadcast({
          type: 'artifact.updated',
          projectId,
          artifactId,
          updatedAt: result.manifest.updatedAt,
          ...(mutationId ? { mutationId } : {}),
        });
        broadcast({ type: 'project.updated', projectId, manifest: result.manifest });
        if (isMcpRequest) {
          setAgentActivity({
            projectId,
            artifactId,
            frameId: result.frameId,
            host: mcpHost,
            phase: 'done',
            operation: 'patch_artifact_frame',
          });
        }
        sendJson(res, 200, {
          meta: result.meta,
          frameId: result.frameId,
          created: result.created,
          editModeDefaults: result.editModeDefaults,
          tweakState: result.tweakState,
          vendorLibs: result.vendorLibs,
          preservedStyleOverridesCount: result.preservedStyleOverridesCount,
          tailwindCompiled: result.tailwindCompiled,
          tailwindCssPath: result.tailwindCssPath,
        });
        return;
      }

      if (parts.length === 6 && parts[5] === 'outline' && method === 'GET') {
        const frameId = url.searchParams.get('frameId') || undefined;
        const dcId = url.searchParams.get('dcId') || undefined;
        const query = url.searchParams.get('query') || undefined;
        const rawDepth = url.searchParams.get('maxDepth');
        const maxDepth = rawDepth ? Number.parseInt(rawDepth, 10) : undefined;
        const outline = await getArtifactOutline(
          projectId,
          artifactId,
          {
            frameId,
            dcId,
            query,
            ...(Number.isInteger(maxDepth) ? { maxDepth } : {}),
          },
          homeDir,
        );
        sendJson(res, 200, outline);
        return;
      }

      if (
        parts.length === 9 &&
        parts[5] === 'frames' &&
        parts[6] &&
        parts[7] === 'elements' &&
        parts[8] &&
        method === 'PATCH'
      ) {
        const frameId = decodeSegment(parts[6]);
        const dcId = decodeSegment(parts[8]);
        const body = await readJsonBody(req);
        const result = await patchArtifactElement(
          projectId,
          artifactId,
          frameId,
          dcId,
          body as unknown as PatchArtifactElementInput,
          homeDir,
        );
        broadcast({
          type: 'artifact.updated',
          projectId,
          artifactId,
          updatedAt: result.manifest.updatedAt,
          ...(mutationId ? { mutationId } : {}),
        });
        broadcast({ type: 'project.updated', projectId, manifest: result.manifest });
        if (isMcpRequest) {
          setAgentActivity({
            projectId,
            artifactId,
            frameId: result.frameId,
            phase: 'done',
            operation: 'patch_artifact_element',
          });
        }
        sendJson(res, 200, {
          meta: result.meta,
          frameId: result.frameId,
          dcId: result.dcId,
          mode: result.mode,
          preservedStyleOverridesCount: result.preservedStyleOverridesCount,
          tailwindCompiled: result.tailwindCompiled,
          tailwindCssPath: result.tailwindCssPath,
        });
        return;
      }

      if (parts.length === 6 && parts[5] === 'capture' && method === 'POST') {
        const body = await readJsonBody(req);
        const { result, locks, manifest } = await captureLivePageIntoArtifact(
          projectId,
          artifactId,
          body as unknown as CaptureLivePageInput,
          homeDir,
        );
        if (!result.authRequired && manifest) {
          const savedArtifactId = result.artifactId;
          broadcast({
            type: 'artifact.updated',
            projectId,
            artifactId: savedArtifactId,
            updatedAt: manifest.updatedAt,
            ...(mutationId ? { mutationId } : {}),
          });
          broadcast({ type: 'project.updated', projectId, manifest });
          if (result.baselineLocked && locks) {
            broadcast({ type: 'locks.updated', projectId, artifactId: savedArtifactId, locks });
          }
          if (isMcpRequest) {
            setAgentActivity({
              projectId,
              artifactId: savedArtifactId,
              frameId: result.proposalFrameId ?? result.baselineFrameId ?? null,
              phase: 'done',
              operation: 'capture_live_page',
            });
          }
        }
        sendJson(res, 200, result);
        return;
      }

      if (parts.length === 6 && parts[5] === 'capture-snapshot' && method === 'POST') {
        const body = await readJsonBody(req, MAX_CAPTURE_SNAPSHOT_BODY_BYTES);
        const rawInput = body as unknown as CaptureSnapshotInput;
        const input: CaptureSnapshotInput =
          rawOrigin && !isTrustedOrigin
            ? { ...rawInput, onConflict: 'unique' }
            : rawInput;
        const { result, locks, manifest } = await captureSnapshotIntoArtifact(
          projectId,
          artifactId,
          input,
          homeDir,
        );
        const savedArtifactId = result.artifactId;
        broadcast({
          type: 'artifact.updated',
          projectId,
          artifactId: savedArtifactId,
          updatedAt: manifest.updatedAt,
          ...(mutationId ? { mutationId } : {}),
        });
        broadcast({ type: 'project.updated', projectId, manifest });
        if (result.baselineLocked) {
          broadcast({ type: 'locks.updated', projectId, artifactId: savedArtifactId, locks });
        }
        if (input.openInStudio === true) {
          const alreadyActive = Boolean(
            activeContext &&
              activeContext.projectId === projectId &&
              activeContext.artifactId === savedArtifactId &&
              (activeContext.view === 'canvas' || activeContext.view === 'full-window'),
          );
          broadcast({
            type: 'studio.openArtifact',
            projectId,
            artifactId: savedArtifactId,
            frameId: result.proposalFrameId ?? result.baselineFrameId ?? null,
            focusWindow: true,
            alreadyActive,
            manifest,
          });
        }
        sendJson(res, 200, result);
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
          ...(mutationId ? { mutationId } : {}),
        });
        if (result.syncedDesignMd) {
          broadcast({
            type: 'designSystem.updated',
            projectId,
            updatedAt: result.updatedAt,
            ...(mutationId ? { mutationId } : {}),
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
        let result: Awaited<ReturnType<typeof patchArtifactEditMode>>;
        try {
          result = await patchArtifactEditMode(
            projectId,
            artifactId,
            body as PatchEditModeInput | Record<string, unknown>,
            homeDir,
          );
        } catch (err) {
          if (err instanceof TweakConflictError && err.appliedKeys.length > 0) {
            broadcast({
              type: 'artifact.updated',
              projectId,
              artifactId,
              updatedAt: err.updatedAt,
              ...(mutationId ? { mutationId } : {}),
            });
          }
          throw err;
        }
        broadcast({
          type: 'artifact.updated',
          projectId,
          artifactId,
          updatedAt: result.updatedAt,
          ...(mutationId ? { mutationId } : {}),
        });
        if (isMcpRequest) {
          setAgentActivity({
            projectId,
            artifactId,
            host: mcpHost,
            phase: 'done',
            operation: 'patch_artifact_editmode',
          });
        }
        sendJson(res, 200, result);
        return;
      }

      // /api/projects/:projectId/artifacts/:artifactId/{icon-ops,font-ops,palette-ops,logo-ops}
      if (parts.length === 6 && parts[5] && isDomainOpsSegment(parts[5]) && method === 'POST') {
        const domain = parts[5];
        const body = await readJsonBody(req);
        const result = await executeArtifactDomainOp({
          projectId,
          artifactId,
          domain,
          body,
          mutationId,
          homeDir,
        });
        for (const ev of result.broadcasts) {
          broadcast(ev);
        }
        if (isMcpRequest && result.broadcasts.length > 0) {
          setAgentActivity({
            projectId,
            artifactId: result.touchedArtifactId,
            host: mcpHost,
            phase: 'done',
            operation: domain,
          });
        }
        sendJson(res, 200, result.response);
        return;
      }

      // /api/projects/:projectId/artifacts/:artifactId/linked-assets
      if (parts.length === 6 && parts[5] === 'linked-assets' && method === 'GET') {
        const inlineBase64 = url.searchParams.get('inlineBase64') !== 'false';
        const bundle = await getArtifactLinkedAssetsBundle({
          projectId,
          artifactId,
          baseUrl,
          inlineBase64,
          homeDir,
        });
        sendJson(res, 200, bundle);
        return;
      }

      // /api/projects/:projectId/artifacts/:artifactId/files/:fileName
      if (parts.length === 7 && parts[5] === 'files' && parts[6] && method === 'GET') {
        const fileName = decodeSegment(parts[6]);
        const { buffer, mimeType } = await readDomainArtifactFileBinary(
          projectId,
          artifactId,
          fileName,
          homeDir,
        );
        sendBinary(res, 200, buffer, mimeType);
        return;
      }

      // /api/projects/:projectId/artifacts/:artifactId/fonts/files/:fileName
      if (
        parts.length === 8 &&
        parts[5] === 'fonts' &&
        parts[6] === 'files' &&
        parts[7] &&
        method === 'GET'
      ) {
        const fileName = decodeSegment(parts[7]);
        const { buffer, mimeType } = await readWorkspaceFontBinary(
          projectId,
          'artifact',
          fileName,
          artifactId,
          homeDir,
        );
        sendBinary(res, 200, buffer, mimeType);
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
            const enriched = await enrichCommentsWithMotionAnchors({
              projectId,
              artifactId,
              comments,
              homeDir,
              resolveAnchorFn: resolveMotionCommentAnchor,
            });
            sendJson(res, 200, enriched);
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
            const enriched = await enrichCommentsWithMotionAnchors({
              projectId,
              artifactId,
              comments: result.comments,
              homeDir,
              resolveAnchorFn: resolveMotionCommentAnchor,
            });
            const createdComment =
              enriched.comments.find((c) => c.id === result.comment.id) ?? result.comment;
            broadcast({
              type: 'comments.updated',
              projectId,
              artifactId,
              comments: enriched.comments,
            });
            sendJson(res, 201, { comment: createdComment });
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
            const enriched = await enrichCommentsWithMotionAnchors({
              projectId,
              artifactId,
              comments: result.comments,
              homeDir,
              resolveAnchorFn: resolveMotionCommentAnchor,
            });
            const updatedComment =
              enriched.comments.find((c) => c.id === result.comment.id) ?? result.comment;
            broadcast({
              type: 'comments.updated',
              projectId,
              artifactId,
              comments: enriched.comments,
            });
            sendJson(res, 200, { comment: updatedComment });
            return;
          }
          if (method === 'DELETE') {
            const comments = await deleteComment(projectId, artifactId, commentId, homeDir);
            const enriched = await enrichCommentsWithMotionAnchors({
              projectId,
              artifactId,
              comments,
              homeDir,
              resolveAnchorFn: resolveMotionCommentAnchor,
            });
            broadcast({
              type: 'comments.updated',
              projectId,
              artifactId,
              comments: enriched.comments,
            });
            sendJson(res, 200, { deleted: true });
            return;
          }
        }
      }
    }

    sendJson(res, 404, { error: 'Not found' });
  };

  const drainTimeoutMs = Math.max(500, options.drainTimeoutMs ?? 10_000);
  const inFlightRequests = new Set<Promise<void>>();

  const server = http.createServer((req, res) => {
    const rawPathname = (req.url ?? '/').split('?')[0];
    const shouldTrackForDrain =
      rawPathname !== '/healthz' && rawPathname !== '/api/daemon/shutdown';

    const task = handleRequest(req, res).catch((error) => {
      const errMcpHost = parseMcpClientHost(req.headers);
      const liveAct = errMcpHost ? getLiveAgentActivity({ host: errMcpHost }) : null;
      if (errMcpHost && liveAct && liveAct.phase === 'working') {
        setAgentActivity({
          projectId: liveAct.projectId,
          artifactId: liveAct.artifactId ?? null,
          frameId: liveAct.frameId ?? null,
          host: errMcpHost,
          phase: 'error',
          message: error instanceof Error ? error.message : 'Operation failed',
        });
      }
      if (error instanceof TweakConflictError) {
        sendJson(res, 409, error.payload);
        return;
      }
      if (error instanceof VendorLibInstallError) {
        sendJson(res, error.statusCode, {
          error: error.message,
          code: error.code,
        });
        return;
      }
      if (error instanceof StoreError) {
        sendJson(res, error.statusCode, {
          error: error.message,
          ...(error.code ? { code: error.code } : {}),
        });
        return;
      }
      if (error instanceof HttpRequestError) {
        sendJson(res, error.statusCode, { error: error.message });
        return;
      }
      sendJson(res, 500, {
        error: error instanceof Error ? error.message : 'Internal server error',
      });
    });

    if (shouldTrackForDrain) {
      inFlightRequests.add(task);
      void task.finally(() => {
        inFlightRequests.delete(task);
      });
    } else {
      void task;
    }
  });

  const candidates = buildPortCandidates(requestedPort, portFallbackCount);
  let bound = false;
  let lastListenError: unknown = null;

  for (const candidatePort of candidates) {
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (err: Error) => {
          server.off('listening', onListening);
          reject(err);
        };
        const onListening = () => {
          server.off('error', onError);
          resolve();
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(candidatePort, host);
      });
      bound = true;
      break;
    } catch (error) {
      lastListenError = error;
      if (!isPortConflictError(error)) {
        throw error;
      }
    }
  }

  if (!bound) {
    throw lastListenError instanceof Error
      ? lastListenError
      : new Error('Failed to bind Daemon HTTP server to any available port.');
  }

  // Attach WebSocketServer ONLY after the HTTP server has successfully bound a port,
  // preventing ws from re-emitting listen errors (`EADDRINUSE`/`EACCES`) as uncaught exceptions.
  server.on('error', (err) => {
    console.error('[antielement-daemon] HTTP server error:', err);
  });
  wss = new WebSocketServer({ server, path: '/ws' });
  wss.on('error', (err) => {
    console.error('[antielement-daemon] WebSocket server error:', err);
  });
  wss.on('connection', (ws) => {
    const live = getLiveAgentActivity();
    if (live && ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: 'agent.activity',
          activity: live,
          projectId: live.projectId,
          artifactId: live.artifactId ?? null,
        } satisfies DaemonWsEvent),
      );
    }
  });

  const pruneTimer = setInterval(() => {
    pruneDeadMcpClients();
  }, MCP_PRUNE_INTERVAL_MS);
  pruneTimer.unref?.();

  const address = server.address() as AddressInfo | null;
  if (!address) {
    clearInterval(pruneTimer);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    throw new Error('Failed to bind Daemon HTTP server address.');
  }

  info = {
    pid: process.pid,
    port: address.port,
    host,
    startedAt: new Date(startedAtMs).toISOString(),
    version: DAEMON_VERSION,
    sessionToken,
    instanceId,
    protocolVersion: DAEMON_PROTOCOL_VERSION,
    mode: runMode,
  };

  await writeDaemonControlSecret(
    { pid: process.pid, instanceId, controlToken, sessionToken },
    homeDir,
  );
  await writeDaemonInfo(info, homeDir);

  let closePromise: Promise<void> | null = null;
  let closedFinal = false;
  const close = (closeOpts?: {
    refuseOnDrainTimeout?: boolean;
    drainTimeoutMs?: number;
  }): Promise<void> => {
    if (closedFinal) {
      return Promise.resolve();
    }
    if (closePromise) {
      return closePromise;
    }
    const refuseOnDrainTimeout = Boolean(closeOpts?.refuseOnDrainTimeout);
    // For voluntary exit (CLI SIGINT/SIGTERM, Electron before-quit), wait until all in-flight
    // writes complete instead of truncating mid-write at drainTimeoutMs. Only bounded takeover
    // shutdowns (refuseOnDrainTimeout=true) enforce a finite deadline and refuse shutdown if busy.
    const useBoundedDrain =
      refuseOnDrainTimeout || closeOpts?.drainTimeoutMs !== undefined;
    const effectiveDrainTimeoutMs = useBoundedDrain
      ? Math.max(100, closeOpts?.drainTimeoutMs ?? drainTimeoutMs)
      : Number.POSITIVE_INFINITY;
    shuttingDown = true;
    const p = (async () => {
      // Drain all in-flight HTTP write handlers and project write locks BEFORE closing sockets
      // or removing discovery files, so an active artifact/manifest write never gets truncated.
      const drainDeadline = useBoundedDrain
        ? Date.now() + effectiveDrainTimeoutMs
        : Number.POSITIVE_INFINITY;
      while (inFlightRequests.size > 0 && (!useBoundedDrain || Date.now() < drainDeadline)) {
        if (!useBoundedDrain) {
          await Promise.allSettled([...inFlightRequests]);
          continue;
        }
        const remaining = drainDeadline - Date.now();
        if (remaining <= 0) {
          break;
        }
        let timer: ReturnType<typeof setTimeout> | null = null;
        const timedOut = await Promise.race([
          Promise.allSettled([...inFlightRequests]).then(() => false),
          new Promise<boolean>((resolve) => {
            timer = setTimeout(() => resolve(true), remaining);
            timer.unref?.();
          }),
        ]);
        if (timer) {
          clearTimeout(timer);
        }
        if (timedOut) {
          break;
        }
      }
      const locksDrained = !useBoundedDrain
        ? await waitForPendingProjectLocks(homeDir, Number.POSITIVE_INFINITY)
        : drainDeadline - Date.now() > 0
          ? await waitForPendingProjectLocks(homeDir, drainDeadline - Date.now())
          : !hasPendingProjectLocks(homeDir);
      const requestsDrained = inFlightRequests.size === 0;

      if (refuseOnDrainTimeout && (!requestsDrained || !locksDrained)) {
        // Active writes are still executing past the drain timeout: refuse to terminate so the
        // in-flight write completes atomically without leaving an orphaned HTML or empty manifest.
        shuttingDown = false;
        closePromise = null;
        throw new DaemonDrainTimeoutError(
          `Daemon refused to shut down after ${effectiveDrainTimeoutMs}ms because writes are still in progress.`,
        );
      }

      closedFinal = true;
      clearInterval(pruneTimer);

      for (const entry of activitiesByKey.values()) {
        clearTimeout(entry.timer);
      }
      activitiesByKey.clear();

      await cancelAllMotionRendersForHome(homeDir);

      await Promise.all([
        removeDaemonInfo(process.pid, homeDir, instanceId),
        removeDaemonControlSecret(process.pid, homeDir, instanceId),
      ]);

      if (wss) {
        for (const client of wss.clients) {
          client.terminate();
        }
        await new Promise<void>((resolve) => {
          wss?.close(() => resolve());
        });
      }

      server.closeAllConnections?.();

      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    })();
    closePromise = p;
    return p;
  };
  closeHandle = close;

  return { info, broadcast, close };
}
