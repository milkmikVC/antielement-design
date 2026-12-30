import type {
  ActiveStudioContext, ArchiveArtifactResult, ArtifactDesignSystemResponse, ArtifactDetail,
  ArtifactLocks, ArtifactMeta, ArtifactTweakState, CommentItem, CreateCommentInput,
  CreateProjectInput, DaemonInfo, DaemonWsEvent, DesignSystemFilePayload, DesignSystemPackage,
  DesignSystemTokenPatch, DownloadableVendorLibId, ImportArtifactInput, ImportArtifactResult,
  InjectFontsRequest, InjectFontsResult, PatchEditModeInput, PatchEditModeResult, ProjectManifest,
  ProjectSnapshot, SetStudioContextInput, TweakConflictErrorPayload, TweakConflictItem,
  UpdateArtifactMetaInput, UpdateCommentInput, UpdateProjectInput, UpsertArtifactInput,
  VendorLibStatus, VendorScriptEndpointId, WorkspaceFontsResponse, WorkspaceTrustState,
} from '@antielement/shared';
import type {
  ArtifactRef, DuplicateArtifactClientInput, LinkedAssetsBundle, MoveArtifactClientInput,
  PolymorphicArtifactMeta, UpsertArtifactPayloadClientInput, WorkbenchDomainOp,
} from '../workbenches/types';

export interface MutationOptions {
  mutationId?: string;
}

export interface InstallVendorLibOptions {
  projectId?: string;
  artifactId?: string;
}

export interface DaemonClient {
  baseUrl: string;
  sessionToken?: string;
  setStudioContext: (input: SetStudioContextInput) => Promise<{ context: ActiveStudioContext }>;
  getTrustedWorkspaces: () => Promise<WorkspaceTrustState>;
  setWorkspaceTrust: (workspacePath: string, trusted: boolean) => Promise<WorkspaceTrustState>;
  listProjects: () => Promise<ProjectManifest[]>;
  createProject: (input: CreateProjectInput) => Promise<ProjectManifest>;
  updateProject: (projectId: string, input: UpdateProjectInput) => Promise<ProjectManifest>;
  getProjectSnapshot: (projectId: string) => Promise<ProjectSnapshot>;
  upsertDesignSystem: (projectId: string, content: string) => Promise<{ content: string; updatedAt: string }>;
  getArtifactDesignSystem: (projectId: string, artifactId: string) => Promise<ArtifactDesignSystemResponse>;
  getDesignSystemFile: (projectId: string, relPath: string, artifactId?: string) => Promise<DesignSystemFilePayload>;
  patchDesignSystemToken: (
    projectId: string,
    artifactId: string,
    patch: DesignSystemTokenPatch,
    options?: MutationOptions,
  ) => Promise<{ updatedAt: string; package: DesignSystemPackage; syncedDesignMd: boolean }>;
  getArtifact: (projectId: string, artifactId: string) => Promise<ArtifactDetail>;
  upsertArtifact: (
    projectId: string,
    artifactId: string,
    input: UpsertArtifactInput,
    options?: MutationOptions,
  ) => Promise<{ meta: ArtifactMeta; editModeDefaults: Record<string, unknown> | null }>;
  updateArtifactMeta: (projectId: string, artifactId: string, input: UpdateArtifactMetaInput) => Promise<{ meta: ArtifactMeta }>;
  archiveArtifact: (projectId: string, artifactId: string) => Promise<ArchiveArtifactResult>;
  unarchiveArtifact: (projectId: string, artifactId: string) => Promise<{ meta: ArtifactMeta }>;
  deleteArtifact: (projectId: string, artifactId: string) => Promise<void>;
  duplicateArtifact: (
    projectId: string,
    artifactId: string,
    input?: DuplicateArtifactClientInput,
  ) => Promise<{ meta: PolymorphicArtifactMeta; manifest?: ProjectManifest }>;
  moveArtifact: (
    projectId: string,
    artifactId: string,
    input: MoveArtifactClientInput,
  ) => Promise<{ meta: PolymorphicArtifactMeta; sourceManifest?: ProjectManifest; targetManifest?: ProjectManifest }>;
  upsertArtifactPayload: (
    projectId: string,
    artifactId: string,
    input: UpsertArtifactPayloadClientInput,
    options?: MutationOptions,
  ) => Promise<{ meta: PolymorphicArtifactMeta; payload?: Record<string, unknown> }>;
  updateArtifactRefs: (
    projectId: string,
    artifactId: string,
    refs: ArtifactRef[],
    options?: MutationOptions,
  ) => Promise<{ meta: PolymorphicArtifactMeta; effectiveRefs?: ArtifactRef[] }>;
  invokeArtifactDomainOp: <T = unknown>(
    projectId: string,
    artifactId: string,
    domain: WorkbenchDomainOp,
    body: Record<string, unknown>,
    options?: MutationOptions,
  ) => Promise<T>;
  getLinkedAssets: (projectId: string, artifactId: string) => Promise<LinkedAssetsBundle>;
  listFonts: (projectId: string, artifactId?: string) => Promise<WorkspaceFontsResponse>;
  injectFonts: (projectId: string, input: InjectFontsRequest) => Promise<InjectFontsResult>;
  removeFont: (
    projectId: string,
    fontId: string,
    opts?: { scope?: 'project' | 'artifact'; artifactId?: string },
  ) => Promise<{ deleted: boolean; scope: 'project' | 'artifact'; artifactId?: string; updatedAt: string }>;
  listVendorLibs: () => Promise<{ libs: VendorLibStatus[] }>;
  getVendorLibScript: (libId: VendorScriptEndpointId) => Promise<string | null>;
  installVendorLib: (
    libId: DownloadableVendorLibId,
    options?: InstallVendorLibOptions,
  ) => Promise<{ lib: VendorLibStatus }>;
  importArtifact: (projectId: string, input: ImportArtifactInput) => Promise<ImportArtifactResult>;
  patchArtifactEditMode: (
    projectId: string,
    artifactId: string,
    input: PatchEditModeInput | Record<string, unknown>,
    options?: MutationOptions,
  ) => Promise<PatchEditModeResult>;
  upsertArtifactLocks: (projectId: string, artifactId: string, locks: ArtifactLocks) => Promise<{ locks: ArtifactLocks }>;
  createComment: (projectId: string, artifactId: string, input: CreateCommentInput) => Promise<{ comment: CommentItem }>;
  updateComment: (
    projectId: string,
    artifactId: string,
    commentId: string,
    input: UpdateCommentInput,
  ) => Promise<{ comment: CommentItem }>;
  deleteComment: (projectId: string, artifactId: string, commentId: string) => Promise<void>;
}

export class DaemonHttpError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = 'DaemonHttpError';
    this.status = status;
    if (code) this.code = code;
  }
}

export class DaemonTweakConflictError extends DaemonHttpError {
  readonly payload: TweakConflictErrorPayload;
  readonly conflicts: TweakConflictItem[];
  readonly tweakState: ArtifactTweakState;
  readonly updatedAt: string;
  readonly appliedKeys: string[];

  constructor(payload: TweakConflictErrorPayload) {
    super(409, payload.error || 'Tweak conflict detected', 'TWEAK_CONFLICT');
    this.name = 'DaemonTweakConflictError';
    this.payload = payload;
    this.conflicts = payload.conflicts;
    this.tweakState = payload.tweakState;
    this.updatedAt = payload.updatedAt;
    this.appliedKeys = Array.isArray(payload.appliedKeys) ? [...payload.appliedKeys] : [];
  }
}

export function isDaemonTweakConflictError(err: unknown): err is DaemonTweakConflictError {
  return err instanceof DaemonTweakConflictError;
}

const PATCH_EDIT_MODE_ENVELOPE_KEYS = new Set([
  'op', 'edits', 'keys', 'baseUpdatedAt', 'baseDesignDefaults', 'baseUserOverrides',
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function normalizePatchEditModeInput(
  input: PatchEditModeInput | Record<string, unknown>,
): PatchEditModeInput {
  if (isPlainRecord(input)) {
    if (input.op === 'set' || input.op === 'reset' || input.op === 'dismiss-incompatible') {
      return input as PatchEditModeInput;
    }
    const keys = Object.keys(input);
    const allEnvelopeKeys = keys.length > 0 && keys.every((k) => PATCH_EDIT_MODE_ENVELOPE_KEYS.has(k));
    if (allEnvelopeKeys && (isPlainRecord(input.edits) || Array.isArray(input.keys))) {
      const inferredOp = Array.isArray(input.keys) && !input.edits ? 'reset' : 'set';
      return { ...(input as PatchEditModeInput), op: inferredOp };
    }
  }
  return { op: 'set', edits: isPlainRecord(input) ? input : {} };
}

async function throwForFailedResponse(response: Response): Promise<never> {
  let message = `HTTP ${response.status}`;
  let code: string | undefined;
  let parsedBody: Record<string, unknown> | null = null;
  try {
    parsedBody = (await response.json()) as Record<string, unknown>;
    if (typeof parsedBody.error === 'string' && parsedBody.error) message = parsedBody.error;
    if (typeof parsedBody.code === 'string' && parsedBody.code.trim()) code = parsedBody.code.trim();
  } catch {
    // Ignore non-JSON error payloads.
  }

  if (response.status === 409 && code === 'TWEAK_CONFLICT' && parsedBody) {
    const conflicts = Array.isArray(parsedBody.conflicts)
      ? (parsedBody.conflicts as TweakConflictItem[])
      : [];
    const fallbackUpdatedAt =
      typeof parsedBody.updatedAt === 'string' ? parsedBody.updatedAt : new Date().toISOString();
    const tweakState = isPlainRecord(parsedBody.tweakState)
      ? (parsedBody.tweakState as unknown as ArtifactTweakState)
      : {
          schemaVersion: 1 as const,
          designDefaults: {},
          userOverrides: {},
          effectiveValues: {},
          updatedAt: fallbackUpdatedAt,
        };
    const appliedKeys = Array.isArray(parsedBody.appliedKeys)
      ? parsedBody.appliedKeys.filter((k): k is string => typeof k === 'string')
      : undefined;
    throw new DaemonTweakConflictError({
      code: 'TWEAK_CONFLICT',
      error: message,
      conflicts,
      tweakState,
      updatedAt: fallbackUpdatedAt,
      ...(appliedKeys ? { appliedKeys } : {}),
    });
  }

  throw new DaemonHttpError(response.status, message, code);
}

async function requestJson<T>(url: string, init?: RequestInit, sessionToken?: string): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(sessionToken ? { 'X-Antielement-Token': sessionToken } : {}),
      ...init?.headers,
    },
  });
  if (!response.ok) await throwForFailedResponse(response);
  return (await response.json()) as T;
}

export function createDaemonClient(daemonInfo: DaemonInfo): DaemonClient {
  const baseUrl = `http://${daemonInfo.host}:${daemonInfo.port}`;
  const sessionToken = daemonInfo.sessionToken;
  const authedRequestJson = <T,>(url: string, init?: RequestInit): Promise<T> =>
    requestJson<T>(url, init, sessionToken);
  const mutationHeader = (options?: MutationOptions) =>
    options?.mutationId ? { 'X-Antielement-Mutation-Id': options.mutationId } : undefined;
  const artifactUrl = (projectId: string, artifactId: string, suffix = '') =>
    `${baseUrl}/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}${suffix}`;

  return {
    baseUrl,
    ...(sessionToken ? { sessionToken } : {}),
    setStudioContext(input) {
      return authedRequestJson<{ context: ActiveStudioContext }>(`${baseUrl}/api/studio/context`, {
        method: 'PUT',
        body: JSON.stringify(input),
      });
    },
    async getTrustedWorkspaces() {
      const data = await authedRequestJson<Partial<WorkspaceTrustState>>(
        `${baseUrl}/api/studio/trusted-workspaces`,
      );
      return {
        trustedWorkspaces: Array.isArray(data.trustedWorkspaces) ? data.trustedWorkspaces : [],
        deniedWorkspaces: Array.isArray(data.deniedWorkspaces) ? data.deniedWorkspaces : [],
      };
    },
    async setWorkspaceTrust(workspacePath, trusted) {
      const data = await authedRequestJson<Partial<WorkspaceTrustState>>(
        `${baseUrl}/api/studio/trusted-workspaces`,
        { method: 'PUT', body: JSON.stringify({ workspacePath, trusted }) },
      );
      return {
        trustedWorkspaces: Array.isArray(data.trustedWorkspaces) ? data.trustedWorkspaces : [],
        deniedWorkspaces: Array.isArray(data.deniedWorkspaces) ? data.deniedWorkspaces : [],
      };
    },
    async listProjects() {
      const data = await authedRequestJson<{ projects: ProjectManifest[] }>(`${baseUrl}/api/projects`);
      return data.projects;
    },
    async createProject(input) {
      const data = await authedRequestJson<{ project: ProjectManifest }>(`${baseUrl}/api/projects`, {
        method: 'POST',
        body: JSON.stringify(input),
      });
      return data.project;
    },
    async updateProject(projectId, input) {
      const data = await authedRequestJson<{ project: ProjectManifest }>(
        `${baseUrl}/api/projects/${encodeURIComponent(projectId)}`,
        { method: 'PATCH', body: JSON.stringify(input) },
      );
      return data.project;
    },
    getProjectSnapshot(projectId) {
      return authedRequestJson<ProjectSnapshot>(`${baseUrl}/api/projects/${encodeURIComponent(projectId)}`);
    },
    upsertDesignSystem(projectId, content) {
      return authedRequestJson<{ content: string; updatedAt: string }>(
        `${baseUrl}/api/projects/${encodeURIComponent(projectId)}/design-system`,
        { method: 'PUT', body: JSON.stringify({ content }) },
      );
    },
    getArtifactDesignSystem(projectId, artifactId) {
      return authedRequestJson<ArtifactDesignSystemResponse>(artifactUrl(projectId, artifactId, '/design-system'));
    },
    getDesignSystemFile(projectId, relPath, artifactId) {
      const params = new URLSearchParams({ path: relPath });
      if (artifactId) params.set('artifactId', artifactId);
      return authedRequestJson<DesignSystemFilePayload>(
        `${baseUrl}/api/projects/${encodeURIComponent(projectId)}/design-system/file?${params.toString()}`,
      );
    },
    patchDesignSystemToken(projectId, artifactId, patch, options) {
      return authedRequestJson<{ updatedAt: string; package: DesignSystemPackage; syncedDesignMd: boolean }>(
        artifactUrl(projectId, artifactId, '/design-system/tokens'),
        { method: 'PATCH', headers: mutationHeader(options), body: JSON.stringify(patch) },
      );
    },
    getArtifact(projectId, artifactId) {
      return authedRequestJson<ArtifactDetail>(artifactUrl(projectId, artifactId));
    },
    upsertArtifact(projectId, artifactId, input, options) {
      return authedRequestJson<{ meta: ArtifactMeta; editModeDefaults: Record<string, unknown> | null }>(
        artifactUrl(projectId, artifactId),
        { method: 'PUT', headers: mutationHeader(options), body: JSON.stringify(input) },
      );
    },
    updateArtifactMeta(projectId, artifactId, input) {
      return authedRequestJson<{ meta: ArtifactMeta }>(artifactUrl(projectId, artifactId), {
        method: 'PATCH',
        body: JSON.stringify(input),
      });
    },
    archiveArtifact(projectId, artifactId) {
      return authedRequestJson<ArchiveArtifactResult>(artifactUrl(projectId, artifactId, '/archive'), {
        method: 'POST',
      });
    },
    unarchiveArtifact(projectId, artifactId) {
      return authedRequestJson<{ meta: ArtifactMeta }>(artifactUrl(projectId, artifactId, '/unarchive'), {
        method: 'POST',
      });
    },
    async deleteArtifact(projectId, artifactId) {
      await authedRequestJson<{ deleted: boolean }>(artifactUrl(projectId, artifactId), { method: 'DELETE' });
    },
    duplicateArtifact(projectId, artifactId, input) {
      return authedRequestJson<{ meta: PolymorphicArtifactMeta; manifest?: ProjectManifest }>(
        artifactUrl(projectId, artifactId, '/duplicate'),
        { method: 'POST', body: JSON.stringify(input ?? {}) },
      );
    },
    moveArtifact(projectId, artifactId, input) {
      return authedRequestJson<{
        meta: PolymorphicArtifactMeta;
        sourceManifest?: ProjectManifest;
        targetManifest?: ProjectManifest;
      }>(artifactUrl(projectId, artifactId, '/move'), { method: 'POST', body: JSON.stringify(input) });
    },
    upsertArtifactPayload(projectId, artifactId, input, options) {
      return authedRequestJson<{ meta: PolymorphicArtifactMeta; payload?: Record<string, unknown> }>(
        artifactUrl(projectId, artifactId, '/payload'),
        { method: 'PUT', headers: mutationHeader(options), body: JSON.stringify(input) },
      );
    },
    updateArtifactRefs(projectId, artifactId, refs, options) {
      return authedRequestJson<{ meta: PolymorphicArtifactMeta; effectiveRefs?: ArtifactRef[] }>(
        artifactUrl(projectId, artifactId, '/refs'),
        { method: 'PATCH', headers: mutationHeader(options), body: JSON.stringify({ refs }) },
      );
    },
    invokeArtifactDomainOp<T = unknown>(
      projectId: string,
      artifactId: string,
      domain: WorkbenchDomainOp,
      body: Record<string, unknown>,
      options?: MutationOptions,
    ) {
      return authedRequestJson<T>(artifactUrl(projectId, artifactId, `/${encodeURIComponent(domain)}`), {
        method: 'POST',
        headers: mutationHeader(options),
        body: JSON.stringify(body),
      });
    },
    getLinkedAssets(projectId, artifactId) {
      return authedRequestJson<LinkedAssetsBundle>(artifactUrl(projectId, artifactId, '/linked-assets'));
    },
    listFonts(projectId, artifactId) {
      const qs = artifactId ? `?artifactId=${encodeURIComponent(artifactId)}` : '';
      return authedRequestJson<WorkspaceFontsResponse>(
        `${baseUrl}/api/projects/${encodeURIComponent(projectId)}/fonts${qs}`,
      );
    },
    injectFonts(projectId, input) {
      return authedRequestJson<InjectFontsResult>(
        `${baseUrl}/api/projects/${encodeURIComponent(projectId)}/fonts`,
        { method: 'POST', body: JSON.stringify(input) },
      );
    },
    removeFont(projectId, fontId, opts) {
      const params = new URLSearchParams();
      if (opts?.scope) params.set('scope', opts.scope);
      if (opts?.artifactId) params.set('artifactId', opts.artifactId);
      const query = params.toString();
      return authedRequestJson<{
        deleted: boolean;
        scope: 'project' | 'artifact';
        artifactId?: string;
        updatedAt: string;
      }>(
        `${baseUrl}/api/projects/${encodeURIComponent(projectId)}/fonts/${encodeURIComponent(fontId)}${query ? `?${query}` : ''}`,
        { method: 'DELETE' },
      );
    },
    listVendorLibs() {
      return authedRequestJson<{ libs: VendorLibStatus[] }>(`${baseUrl}/api/vendor-libs`);
    },
    async getVendorLibScript(libId) {
      const response = await fetch(`${baseUrl}/api/vendor-libs/${encodeURIComponent(libId)}/script`, {
        headers: sessionToken ? { 'X-Antielement-Token': sessionToken } : undefined,
      });
      if (response.status === 404) return null;
      if (!response.ok) await throwForFailedResponse(response);
      const contentType = response.headers.get('content-type') ?? '';
      if (contentType.includes('application/json')) {
        const payload = (await response.json()) as { script?: string | null };
        return typeof payload.script === 'string' ? payload.script : null;
      }
      return await response.text();
    },
    installVendorLib(libId, options) {
      return authedRequestJson<{ lib: VendorLibStatus }>(
        `${baseUrl}/api/vendor-libs/${encodeURIComponent(libId)}/install`,
        { method: 'POST', body: JSON.stringify(options ?? {}) },
      );
    },
    importArtifact(projectId, input) {
      return authedRequestJson<ImportArtifactResult>(
        `${baseUrl}/api/projects/${encodeURIComponent(projectId)}/import`,
        { method: 'POST', body: JSON.stringify(input) },
      );
    },
    patchArtifactEditMode(projectId, artifactId, input, options) {
      return authedRequestJson<PatchEditModeResult>(artifactUrl(projectId, artifactId, '/editmode'), {
        method: 'PATCH',
        headers: mutationHeader(options),
        body: JSON.stringify(normalizePatchEditModeInput(input)),
      });
    },
    upsertArtifactLocks(projectId, artifactId, locks) {
      return authedRequestJson<{ locks: ArtifactLocks }>(artifactUrl(projectId, artifactId, '/locks'), {
        method: 'PUT',
        body: JSON.stringify(locks),
      });
    },
    createComment(projectId, artifactId, input) {
      return authedRequestJson<{ comment: CommentItem }>(artifactUrl(projectId, artifactId, '/comments'), {
        method: 'POST',
        body: JSON.stringify(input),
      });
    },
    updateComment(projectId, artifactId, commentId, input) {
      return authedRequestJson<{ comment: CommentItem }>(
        artifactUrl(projectId, artifactId, `/comments/${encodeURIComponent(commentId)}`),
        { method: 'PATCH', body: JSON.stringify(input) },
      );
    },
    async deleteComment(projectId, artifactId, commentId) {
      await authedRequestJson<{ deleted: boolean }>(
        artifactUrl(projectId, artifactId, `/comments/${encodeURIComponent(commentId)}`),
        { method: 'DELETE' },
      );
    },
  };
}

export function connectDaemonWs(
  daemonInfo: DaemonInfo,
  onEvent: (event: DaemonWsEvent) => void,
  onStatusChange?: (connected: boolean) => void,
  onFailoverNeeded?: () => void,
): () => void {
  const wsUrl = `ws://${daemonInfo.host}:${daemonInfo.port}/ws`;
  let ws: WebSocket | null = null;
  let disposed = false;
  let reconnectTimer: number | null = null;
  let attempt = 0;

  const connect = () => {
    if (disposed) return;
    ws = new WebSocket(wsUrl);
    ws.onopen = () => {
      attempt = 0;
      onStatusChange?.(true);
    };
    ws.onmessage = (msg) => {
      try {
        const event = JSON.parse(String(msg.data)) as DaemonWsEvent;
        if (event.type === 'studio.readCanvasView') {
          const bridge = window.antielement;
          if (!bridge || !daemonInfo.sessionToken || disposed) return;
          const url = `http://${daemonInfo.host}:${daemonInfo.port}/api/studio/canvas-view/${encodeURIComponent(event.requestId)}`;
          void bridge.readCanvasView(event.request).then(
            result => ({ result }),
            error => ({ error: error instanceof Error ? error.message : 'Cannot inspect canvas.' }),
          ).then(reply => {
            if (!disposed) return requestJson(url, { method: 'POST', body: JSON.stringify(reply) }, daemonInfo.sessionToken);
          }).catch(() => { /* The original request may have timed out or disconnected. */ });
          return;
        }
        onEvent(event);
      } catch {
        // Ignore malformed WS frames.
      }
    };
    ws.onclose = () => {
      onStatusChange?.(false);
      if (disposed) return;
      attempt += 1;
      if (attempt >= 2) onFailoverNeeded?.();
      const delay = Math.min(5000, 400 * Math.pow(1.6, Math.min(attempt - 1, 6)));
      reconnectTimer = window.setTimeout(connect, delay);
    };
    ws.onerror = () => ws?.close();
  };

  connect();
  return () => {
    disposed = true;
    if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
    ws?.close();
  };
}
