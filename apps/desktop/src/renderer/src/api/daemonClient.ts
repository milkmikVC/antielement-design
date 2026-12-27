import type {
  ActiveStudioContext,
  ArchiveArtifactResult,
  ArtifactDesignSystemResponse,
  ArtifactDetail,
  ArtifactLocks,
  ArtifactMeta,
  CommentItem,
  CreateCommentInput,
  CreateProjectInput,
  DaemonInfo,
  DaemonWsEvent,
  DesignSystemFilePayload,
  DesignSystemPackage,
  DesignSystemTokenPatch,
  ImportArtifactInput,
  ImportArtifactResult,
  InjectFontsRequest,
  InjectFontsResult,
  ProjectManifest,
  ProjectSnapshot,
  SetStudioContextInput,
  UpdateArtifactMetaInput,
  UpdateCommentInput,
  UpdateProjectInput,
  UpsertArtifactInput,
  WorkspaceFontsResponse,
  WorkspaceTrustState,
} from '@antielement/shared';
import type {
  ArtifactRef,
  DuplicateArtifactClientInput,
  LinkedAssetsBundle,
  MoveArtifactClientInput,
  PolymorphicArtifactMeta,
  UpsertArtifactPayloadClientInput,
  WorkbenchDomainOp,
} from '../workbenches/types';

export interface MutationOptions {
  mutationId?: string;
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
  upsertDesignSystem: (
    projectId: string,
    content: string,
  ) => Promise<{ content: string; updatedAt: string }>;
  getArtifactDesignSystem: (
    projectId: string,
    artifactId: string,
  ) => Promise<ArtifactDesignSystemResponse>;
  getDesignSystemFile: (
    projectId: string,
    relPath: string,
    artifactId?: string,
  ) => Promise<DesignSystemFilePayload>;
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
  updateArtifactMeta: (
    projectId: string,
    artifactId: string,
    input: UpdateArtifactMetaInput,
  ) => Promise<{ meta: ArtifactMeta }>;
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
  ) => Promise<{
    meta: PolymorphicArtifactMeta;
    sourceManifest?: ProjectManifest;
    targetManifest?: ProjectManifest;
  }>;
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
  importArtifact: (
    projectId: string,
    input: ImportArtifactInput,
  ) => Promise<ImportArtifactResult>;
  patchArtifactEditMode: (
    projectId: string,
    artifactId: string,
    edits: Record<string, unknown>,
    options?: MutationOptions,
  ) => Promise<{ merged: Record<string, unknown>; updatedAt: string }>;
  upsertArtifactLocks: (
    projectId: string,
    artifactId: string,
    locks: ArtifactLocks,
  ) => Promise<{ locks: ArtifactLocks }>;
  createComment: (
    projectId: string,
    artifactId: string,
    input: CreateCommentInput,
  ) => Promise<{ comment: CommentItem }>;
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
    if (code) {
      this.code = code;
    }
  }
}

async function requestJson<T>(
  url: string,
  init?: RequestInit,
  sessionToken?: string,
): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(sessionToken ? { 'X-Antielement-Token': sessionToken } : {}),
      ...init?.headers,
    },
  });

  if (!response.ok) {
    let message = `HTTP ${response.status}`;
    let code: string | undefined;
    try {
      const errBody = (await response.json()) as { error?: string; code?: string };
      if (errBody.error) {
        message = errBody.error;
      }
      if (typeof errBody.code === 'string' && errBody.code.trim()) {
        code = errBody.code.trim();
      }
    } catch {
      // Ignore non-JSON error payloads.
    }
    throw new DaemonHttpError(response.status, message, code);
  }

  return (await response.json()) as T;
}

export function createDaemonClient(daemonInfo: DaemonInfo): DaemonClient {
  const baseUrl = `http://${daemonInfo.host}:${daemonInfo.port}`;
  const sessionToken = daemonInfo.sessionToken;
  const authedRequestJson = <T,>(url: string, init?: RequestInit): Promise<T> =>
    requestJson<T>(url, init, sessionToken);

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
        {
          method: 'PUT',
          body: JSON.stringify({ workspacePath, trusted }),
        },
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
        {
          method: 'PATCH',
          body: JSON.stringify(input),
        },
      );
      return data.project;
    },
    getProjectSnapshot(projectId) {
      return authedRequestJson<ProjectSnapshot>(
        `${baseUrl}/api/projects/${encodeURIComponent(projectId)}`,
      );
    },
    upsertDesignSystem(projectId, content) {
      return authedRequestJson<{ content: string; updatedAt: string }>(
        `${baseUrl}/api/projects/${encodeURIComponent(projectId)}/design-system`,
        {
          method: 'PUT',
          body: JSON.stringify({ content }),
        },
      );
    },
    getArtifactDesignSystem(projectId, artifactId) {
      return authedRequestJson<ArtifactDesignSystemResponse>(
        `${baseUrl}/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/design-system`,
      );
    },
    getDesignSystemFile(projectId, relPath, artifactId) {
      const params = new URLSearchParams({ path: relPath });
      if (artifactId) {
        params.set('artifactId', artifactId);
      }
      return authedRequestJson<DesignSystemFilePayload>(
        `${baseUrl}/api/projects/${encodeURIComponent(projectId)}/design-system/file?${params.toString()}`,
      );
    },
    patchDesignSystemToken(projectId, artifactId, patch, options) {
      return authedRequestJson<{
        updatedAt: string;
        package: DesignSystemPackage;
        syncedDesignMd: boolean;
      }>(
        `${baseUrl}/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/design-system/tokens`,
        {
          method: 'PATCH',
          headers: options?.mutationId
            ? { 'X-Antielement-Mutation-Id': options.mutationId }
            : undefined,
          body: JSON.stringify(patch),
        },
      );
    },
    getArtifact(projectId, artifactId) {
      return authedRequestJson<ArtifactDetail>(
        `${baseUrl}/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}`,
      );
    },
    upsertArtifact(projectId, artifactId, input, options) {
      return authedRequestJson<{ meta: ArtifactMeta; editModeDefaults: Record<string, unknown> | null }>(
        `${baseUrl}/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}`,
        {
          method: 'PUT',
          headers: options?.mutationId
            ? { 'X-Antielement-Mutation-Id': options.mutationId }
            : undefined,
          body: JSON.stringify(input),
        },
      );
    },
    updateArtifactMeta(projectId, artifactId, input) {
      return authedRequestJson<{ meta: ArtifactMeta }>(
        `${baseUrl}/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}`,
        {
          method: 'PATCH',
          body: JSON.stringify(input),
        },
      );
    },
    archiveArtifact(projectId, artifactId) {
      return authedRequestJson<ArchiveArtifactResult>(
        `${baseUrl}/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/archive`,
        {
          method: 'POST',
        },
      );
    },
    unarchiveArtifact(projectId, artifactId) {
      return authedRequestJson<{ meta: ArtifactMeta }>(
        `${baseUrl}/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/unarchive`,
        {
          method: 'POST',
        },
      );
    },
    async deleteArtifact(projectId, artifactId) {
      await authedRequestJson<{ deleted: boolean }>(
        `${baseUrl}/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}`,
        { method: 'DELETE' },
      );
    },
    duplicateArtifact(projectId, artifactId, input) {
      return authedRequestJson<{ meta: PolymorphicArtifactMeta; manifest?: ProjectManifest }>(
        `${baseUrl}/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/duplicate`,
        {
          method: 'POST',
          body: JSON.stringify(input ?? {}),
        },
      );
    },
    moveArtifact(projectId, artifactId, input) {
      return authedRequestJson<{
        meta: PolymorphicArtifactMeta;
        sourceManifest?: ProjectManifest;
        targetManifest?: ProjectManifest;
      }>(
        `${baseUrl}/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/move`,
        {
          method: 'POST',
          body: JSON.stringify(input),
        },
      );
    },
    upsertArtifactPayload(projectId, artifactId, input, options) {
      return authedRequestJson<{ meta: PolymorphicArtifactMeta; payload?: Record<string, unknown> }>(
        `${baseUrl}/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/payload`,
        {
          method: 'PUT',
          headers: options?.mutationId
            ? { 'X-Antielement-Mutation-Id': options.mutationId }
            : undefined,
          body: JSON.stringify(input),
        },
      );
    },
    updateArtifactRefs(projectId, artifactId, refs, options) {
      return authedRequestJson<{ meta: PolymorphicArtifactMeta; effectiveRefs?: ArtifactRef[] }>(
        `${baseUrl}/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/refs`,
        {
          method: 'PATCH',
          headers: options?.mutationId
            ? { 'X-Antielement-Mutation-Id': options.mutationId }
            : undefined,
          body: JSON.stringify({ refs }),
        },
      );
    },
    invokeArtifactDomainOp<T = unknown>(
      projectId: string,
      artifactId: string,
      domain: WorkbenchDomainOp,
      body: Record<string, unknown>,
      options?: MutationOptions,
    ) {
      return authedRequestJson<T>(
        `${baseUrl}/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/${encodeURIComponent(domain)}`,
        {
          method: 'POST',
          headers: options?.mutationId
            ? { 'X-Antielement-Mutation-Id': options.mutationId }
            : undefined,
          body: JSON.stringify(body),
        },
      );
    },
    getLinkedAssets(projectId, artifactId) {
      return authedRequestJson<LinkedAssetsBundle>(
        `${baseUrl}/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/linked-assets`,
      );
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
        {
          method: 'POST',
          body: JSON.stringify(input),
        },
      );
    },
    removeFont(projectId, fontId, opts) {
      const params = new URLSearchParams();
      if (opts?.scope) params.set('scope', opts.scope);
      if (opts?.artifactId) params.set('artifactId', opts.artifactId);
      const query = params.toString();
      const suffix = query ? `?${query}` : '';
      return authedRequestJson<{
        deleted: boolean;
        scope: 'project' | 'artifact';
        artifactId?: string;
        updatedAt: string;
      }>(
        `${baseUrl}/api/projects/${encodeURIComponent(projectId)}/fonts/${encodeURIComponent(fontId)}${suffix}`,
        { method: 'DELETE' },
      );
    },
    importArtifact(projectId, input) {
      return authedRequestJson<ImportArtifactResult>(
        `${baseUrl}/api/projects/${encodeURIComponent(projectId)}/import`,
        {
          method: 'POST',
          body: JSON.stringify(input),
        },
      );
    },
    patchArtifactEditMode(projectId, artifactId, edits, options) {
      return authedRequestJson<{ merged: Record<string, unknown>; updatedAt: string }>(
        `${baseUrl}/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/editmode`,
        {
          method: 'PATCH',
          headers: options?.mutationId
            ? { 'X-Antielement-Mutation-Id': options.mutationId }
            : undefined,
          body: JSON.stringify({ edits }),
        },
      );
    },
    upsertArtifactLocks(projectId, artifactId, locks) {
      return authedRequestJson<{ locks: ArtifactLocks }>(
        `${baseUrl}/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/locks`,
        {
          method: 'PUT',
          body: JSON.stringify(locks),
        },
      );
    },
    createComment(projectId, artifactId, input) {
      return authedRequestJson<{ comment: CommentItem }>(
        `${baseUrl}/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/comments`,
        {
          method: 'POST',
          body: JSON.stringify(input),
        },
      );
    },
    updateComment(projectId, artifactId, commentId, input) {
      return authedRequestJson<{ comment: CommentItem }>(
        `${baseUrl}/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/comments/${encodeURIComponent(commentId)}`,
        {
          method: 'PATCH',
          body: JSON.stringify(input),
        },
      );
    },
    async deleteComment(projectId, artifactId, commentId) {
      await authedRequestJson<{ deleted: boolean }>(
        `${baseUrl}/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/comments/${encodeURIComponent(commentId)}`,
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
    if (disposed) {
      return;
    }
    ws = new WebSocket(wsUrl);

    ws.onopen = () => {
      attempt = 0;
      onStatusChange?.(true);
    };

    ws.onmessage = (msg) => {
      try {
        const parsed = JSON.parse(String(msg.data)) as DaemonWsEvent;
        onEvent(parsed);
      } catch {
        // Ignore malformed WS frames.
      }
    };

    ws.onclose = () => {
      onStatusChange?.(false);
      if (disposed) {
        return;
      }
      attempt += 1;
      if (attempt >= 2) {
        // Ask the desktop main process to rediscover daemon.json or take over as owner.
        onFailoverNeeded?.();
      }
      const delay = Math.min(5000, 400 * Math.pow(1.6, Math.min(attempt - 1, 6)));
      reconnectTimer = window.setTimeout(connect, delay);
    };

    ws.onerror = () => {
      ws?.close();
    };
  };

  connect();

  return () => {
    disposed = true;
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
    }
    ws?.close();
  };
}
