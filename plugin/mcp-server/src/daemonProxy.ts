import crypto from 'node:crypto';
import { watch as fsWatch, type FSWatcher } from 'node:fs';
import fs from 'node:fs/promises';
import {
  APP_VERSION,
  getDaemonInfoPath,
  getGlobalHomeDir,
  getStudioSettingsPath,
  getVideoMotionArtifactApiPrefix,
  SUPPORTED_LOCALES,
  type ActiveStudioContext,
  type AgentActivityState,
  type AiHostId,
  type ArtifactDesignSystemResponse,
  type ArtifactDetail,
  type ArtifactMeta,
  type ArtifactOutlineResponse,
  type ArtifactRef,
  type ArtifactTweakState,
  type CanvasOutlineOptions,
  type CanvasViewRequest,
  type CanvasViewResult,
  type PatchArtifactElementsInput,
  type PatchArtifactElementsResult,
  type CaptureLivePageInput,
  type CaptureLivePageResult,
  type CommentItem,
  type CompileFontFromGridRequest,
  type CompileFontFromGridResult,
  type CreateProjectInput,
  type DaemonInfo,
  type DesignSystemFilePayload,
  type DuplicateArtifactInput,
  type EffectiveTweaks,
  type ElementPatchMode,
  type ImportArtifactInput,
  type ImportArtifactResult,
  type InjectFontsRequest,
  type InjectFontsResult,
  type MoveArtifactInput,
  type OpenArtifactRequest,
  type OpenArtifactResult,
  type PatchArtifactElementInput,
  type PatchArtifactFrameInput,
  type PatchArtifactSourceInput,
  type PatchArtifactSourceResult,
  type PatchEditModeInput,
  type PrepareFontGridRequest,
  type PrepareFontGridResult,
  type ProjectManifest,
  type ProjectSnapshot,
  type ResolvedMotionCommentAnchor,
  type SetAgentActivityRequest,
  type StudioSettings,
  type StyleOverrideRule,
  type SupportedLocale,
  type TweakPatchOp,
  type UpdateArtifactMetaInput,
  type UpdateProjectInput,
  type UpsertArtifactInput,
  type UpsertArtifactPayloadInput,
  type UpsertDesignSystemPackageInput,
  type UpsertDesignSystemPackageResult,
  type VendorLibStatus,
  type WorkspaceFontsResponse,
  type WorkspaceMatchResult,
} from '@antielement/shared';
import { sanitizeArtifactDetailForMcp, sanitizeTweakState, sanitizeVendorLibStatusList } from './motionMetadataFormatter.js';
import {
  DaemonHttpError,
  DaemonUnavailableError,
  isPreConnectFailure,
  readDaemonHttpError,
} from './daemonErrors.js';

export { DaemonHttpError, DaemonUnavailableError };

export type McpTweakPatchOp = TweakPatchOp | 'reset-all';

export interface PatchEditModeProxyInput extends Omit<PatchEditModeInput, 'op'> {
  op?: McpTweakPatchOp;
}

export interface DaemonHealth {
  ok: boolean;
  pid: number;
  port: number;
  version: string;
  uptimeMs: number;
}

export interface StudioStatePayload {
  daemonOnline: boolean;
  daemonInfo?: DaemonInfo;
  clientHost?: AiHostId;
  appLocale?: SupportedLocale;
  projects: ProjectManifest[];
  activeProjectId?: string;
  activeArtifactId?: string;
  snapshot?: ProjectSnapshot;
  comments?: CommentItem[];
  error?: string;
}

async function readPersistedLocale(homeDir?: string): Promise<SupportedLocale | undefined> {
  try {
    const raw = await fs.readFile(getStudioSettingsPath(homeDir), 'utf8');
    const parsed = JSON.parse(raw) as StudioSettings;
    if (
      parsed &&
      typeof parsed.locale === 'string' &&
      (SUPPORTED_LOCALES as readonly string[]).includes(parsed.locale)
    ) {
      return parsed.locale;
    }
  } catch {
    // Missing or unreadable settings.json — fall back to host/browser locale.
  }
  return undefined;
}

export interface ActiveArtifactResolution {
  source: 'electron-active' | 'latest-open-comments' | 'none';
  activeContext: ActiveStudioContext | null;
  projectId?: string;
  projectName?: string;
  artifact?: ArtifactMeta;
  openComments: CommentItem[];
  styleOverrides?: StyleOverrideRule[];
  tweakState?: ArtifactTweakState | null;
  otherArtifactsWithOpenComments: Array<{
    projectId: string;
    projectName: string;
    artifactId: string;
    artifactTitle: string;
    openCount: number;
    latestUpdatedAt: string;
  }>;
}

export function normalizeClientHost(raw?: string | null): AiHostId {
  const normalized = (raw ?? '').trim().toLowerCase();
  if (normalized === 'codex' || normalized === 'codex-mcp' || normalized === 'chatgpt') {
    return 'codex';
  }
  return 'antigravity';
}

export interface DaemonProxyOptions {
  homeDir?: string;
  clientHost?: AiHostId;
  instanceId?: string;
}

function sanitizePublicDaemonInfo(raw: DaemonInfo & { controlToken?: unknown }): DaemonInfo {
  return {
    pid: raw.pid,
    port: raw.port,
    host: raw.host,
    startedAt: raw.startedAt,
    version: raw.version,
    ...(raw.instanceId ? { instanceId: raw.instanceId } : {}),
    ...(raw.protocolVersion !== undefined ? { protocolVersion: raw.protocolVersion } : {}),
    ...(raw.mode ? { mode: raw.mode } : {}),
  };
}

function isReadOnlyMethod(method: string | undefined): boolean {
  const normalized = (method ?? 'GET').toUpperCase();
  return normalized === 'GET' || normalized === 'HEAD' || normalized === 'OPTIONS';
}

export function createDaemonProxy(homeDirOrOptions?: string | DaemonProxyOptions) {
  const homeDir =
    typeof homeDirOrOptions === 'string' ? homeDirOrOptions : homeDirOrOptions?.homeDir;
  const clientHost: AiHostId =
    typeof homeDirOrOptions === 'string'
      ? 'antigravity'
      : normalizeClientHost(homeDirOrOptions?.clientHost ?? process.env.ANTIELEMENT_CLIENT);
  const clientInstanceId =
    typeof homeDirOrOptions === 'string'
      ? crypto.randomUUID()
      : homeDirOrOptions?.instanceId?.trim() || crypto.randomUUID();
  const clientHeader = clientHost === 'codex' ? 'codex-mcp' : 'antigravity-mcp';

  const readDiscovery = async (): Promise<{ info: DaemonInfo; baseUrl: string }> => {
    const infoPath = getDaemonInfoPath(homeDir);
    let info: DaemonInfo;
    try {
      const raw = await fs.readFile(infoPath, 'utf8');
      info = sanitizePublicDaemonInfo(JSON.parse(raw) as DaemonInfo & { controlToken?: unknown });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new DaemonUnavailableError(
          `Local Daemon is not running (${infoPath} not found). Open the vibit desktop app to start it.`,
        );
      }
      throw new DaemonUnavailableError(
        `Failed to read ${infoPath}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    return {
      info,
      baseUrl: `http://${info.host}:${info.port}`,
    };
  };

  const requestJson = async <T>(
    pathName: string,
    init?: RequestInit,
    timeoutMs = 3000,
    retryOnReconnect = true,
  ): Promise<{ info: DaemonInfo; data: T }> => {
    const retryDelays = retryOnReconnect ? [180, 380] : [];
    const readOnly = isReadOnlyMethod(init?.method);
    let lastError: unknown;

    for (let attempt = 0; attempt <= retryDelays.length; attempt += 1) {
      if (attempt > 0) {
        await new Promise((resolve) => setTimeout(resolve, retryDelays[attempt - 1]!));
      }

      let discovery: { info: DaemonInfo; baseUrl: string };
      try {
        discovery = await readDiscovery();
      } catch (err) {
        // Discovery failed before sending any HTTP request — always safe to retry.
        lastError = err;
        continue;
      }

      const { info, baseUrl } = discovery;
      let response: Response;
      try {
        response = await fetch(`${baseUrl}${pathName}`, {
          ...init,
          signal: AbortSignal.timeout(timeoutMs),
          headers: {
            'X-Antielement-Client': clientHeader,
            'X-Antielement-Host': clientHost,
            'X-Antielement-Mcp-Pid': String(process.pid),
            'X-Antielement-Mcp-Instance': clientInstanceId,
            'X-Antielement-Mcp-Version': APP_VERSION,
            ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
            ...init?.headers,
          },
        });
      } catch (error) {
        const unavailable = new DaemonUnavailableError(
          `Local Daemon at ${baseUrl} is unreachable: ${error instanceof Error ? error.message : String(error)}`,
          info,
        );
        // Only retry mutating requests when the TCP connection definitively failed before reaching
        // the Daemon (e.g. ECONNREFUSED during takeover). Never retry post-connect socket drops on writes.
        if (attempt < retryDelays.length && (readOnly || isPreConnectFailure(error))) {
          lastError = unavailable;
          continue;
        }
        throw unavailable;
      }

      // 503 is emitted by the Daemon strictly BEFORE executing handlers during graceful replacement.
      if (response.status === 503 && attempt < retryDelays.length) {
        lastError = new DaemonUnavailableError(
          `Local Daemon at ${baseUrl} is restarting for replacement.`,
          info,
        );
        continue;
      }

      if (!response.ok) {
        throw await readDaemonHttpError(response, pathName);
      }

      return { info, data: (await response.json()) as T };
    }

    throw lastError instanceof Error
      ? lastError
      : new DaemonUnavailableError('Local Daemon is unavailable.');
  };

  return {
    clientHost,

    async requestMotionJson<T = Record<string, unknown>>(
      pathName: string,
      init?: RequestInit,
      timeoutMs = 30000,
    ): Promise<T> {
      const { data } = await requestJson<T>(pathName, init, timeoutMs);
      return data;
    },

    async getHealth(opts?: { retryOnReconnect?: boolean }): Promise<{ info: DaemonInfo; health: DaemonHealth }> {
      const { info, data } = await requestJson<DaemonHealth>(
        '/healthz',
        undefined,
        2000,
        opts?.retryOnReconnect ?? true,
      );
      return { info, health: data };
    },

    async notifyDisconnect(): Promise<void> {
      try {
        await requestJson<{ ok: boolean }>(
          '/api/mcp/disconnect',
          {
            method: 'POST',
            body: JSON.stringify({ pid: process.pid, instanceId: clientInstanceId }),
          },
          300,
          false,
        );
      } catch {
        // Best-effort disconnect notification; ignore if Daemon already closed.
      }
    },

    async listProjects(): Promise<ProjectManifest[]> {
      const { data } = await requestJson<{ projects: ProjectManifest[] }>('/api/projects');
      return Array.isArray(data.projects) ? data.projects : [];
    },

    async listProjectsWithMatch(workspacePath?: string): Promise<{
      projects: ProjectManifest[];
      workspaceMatch: WorkspaceMatchResult | null;
    }> {
      const query = workspacePath?.trim()
        ? `?workspacePath=${encodeURIComponent(workspacePath.trim())}`
        : '';
      const { data } = await requestJson<{
        projects: ProjectManifest[];
        workspaceMatch?: WorkspaceMatchResult | null;
      }>(`/api/projects${query}`);
      return {
        projects: Array.isArray(data.projects) ? data.projects : [],
        workspaceMatch: data.workspaceMatch ?? null,
      };
    },

    async createProject(input: CreateProjectInput): Promise<ProjectManifest> {
      const { data } = await requestJson<{ project: ProjectManifest }>('/api/projects', {
        method: 'POST',
        body: JSON.stringify(input),
      });
      return data.project;
    },

    async updateProject(projectId: string, input: UpdateProjectInput): Promise<ProjectManifest> {
      const { data } = await requestJson<{ project: ProjectManifest }>(
        `/api/projects/${encodeURIComponent(projectId)}`,
        {
          method: 'PATCH',
          body: JSON.stringify(input),
        },
      );
      return data.project;
    },

    async getProjectSnapshot(projectId: string): Promise<ProjectSnapshot> {
      const { data } = await requestJson<ProjectSnapshot>(
        `/api/projects/${encodeURIComponent(projectId)}`,
      );
      return data;
    },

    async getDesignSystem(projectId: string): Promise<{ content: string; locked: boolean }> {
      const { data } = await requestJson<{ content: string; locked?: boolean }>(
        `/api/projects/${encodeURIComponent(projectId)}/design-system`,
      );
      return { content: data.content, locked: Boolean(data.locked) };
    },

    async upsertDesignSystem(
      projectId: string,
      content: string,
    ): Promise<{ content: string; updatedAt: string }> {
      const { data } = await requestJson<{ content: string; updatedAt: string }>(
        `/api/projects/${encodeURIComponent(projectId)}/design-system`,
        {
          method: 'PUT',
          body: JSON.stringify({ content }),
        },
      );
      return data;
    },

    async getDesignSystemPackage(
      projectId: string,
      artifactId?: string,
    ): Promise<ArtifactDesignSystemResponse> {
      const url = artifactId
        ? `/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/design-system`
        : `/api/projects/${encodeURIComponent(projectId)}/design-system/package`;
      const { data } = await requestJson<ArtifactDesignSystemResponse>(url);
      return data;
    },

    async upsertDesignSystemPackage(
      projectId: string,
      input: UpsertDesignSystemPackageInput,
    ): Promise<UpsertDesignSystemPackageResult> {
      const { data } = await requestJson<UpsertDesignSystemPackageResult>(
        `/api/projects/${encodeURIComponent(projectId)}/design-system/package`,
        {
          method: 'PUT',
          body: JSON.stringify(input),
        },
        15000,
      );
      return data;
    },

    async getDesignSystemFile(
      projectId: string,
      relPath: string,
      artifactId?: string,
    ): Promise<DesignSystemFilePayload> {
      const params = new URLSearchParams({ path: relPath });
      if (artifactId) {
        params.set('artifactId', artifactId);
      }
      const { data } = await requestJson<DesignSystemFilePayload>(
        `/api/projects/${encodeURIComponent(projectId)}/design-system/file?${params.toString()}`,
      );
      return data;
    },

    async getArtifact(projectId: string, artifactId: string): Promise<ArtifactDetail> {
      const { data } = await requestJson<ArtifactDetail>(
        `/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}`,
      );
      return sanitizeArtifactDetailForMcp(data);
    },

    async upsertArtifact(
      projectId: string,
      artifactId: string,
      input: UpsertArtifactInput,
    ): Promise<{
      meta: ArtifactMeta;
      editModeDefaults: Record<string, unknown> | null;
      tweakState?: ArtifactTweakState | null;
      vendorLibs?: VendorLibStatus[];
      preservedStyleOverridesCount?: number;
    }> {
      const { data } = await requestJson<{
        meta: ArtifactMeta;
        editModeDefaults: Record<string, unknown> | null;
        tweakState?: ArtifactTweakState | null;
        vendorLibs?: VendorLibStatus[];
        preservedStyleOverridesCount?: number;
      }>(
        `/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}`,
        {
          method: 'PUT',
          body: JSON.stringify(input),
        },
      );
      const sanitizedTweakState = sanitizeTweakState(data.tweakState);
      const sanitizedVendorLibs = sanitizeVendorLibStatusList(data.vendorLibs);
      return {
        meta: data.meta,
        editModeDefaults: data.editModeDefaults ?? null,
        ...(sanitizedTweakState !== undefined ? { tweakState: sanitizedTweakState } : {}),
        ...(sanitizedVendorLibs !== undefined ? { vendorLibs: sanitizedVendorLibs } : {}),
        ...(data.preservedStyleOverridesCount !== undefined
          ? { preservedStyleOverridesCount: data.preservedStyleOverridesCount }
          : {}),
      };
    },

    async updateArtifactMeta(
      projectId: string,
      artifactId: string,
      input: UpdateArtifactMetaInput,
    ): Promise<{ meta: ArtifactMeta }> {
      const { data } = await requestJson<{ meta: ArtifactMeta }>(
        `/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}`,
        {
          method: 'PATCH',
          body: JSON.stringify(input),
        },
      );
      return data;
    },

    async upsertArtifactPayload(
      projectId: string,
      artifactId: string,
      input: UpsertArtifactPayloadInput,
    ): Promise<{
      meta: ArtifactMeta;
      payload: Record<string, unknown>;
      manifest: ProjectManifest;
    }> {
      const { data } = await requestJson<{
        meta: ArtifactMeta;
        payload: Record<string, unknown>;
        manifest: ProjectManifest;
      }>(
        `/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/payload`,
        {
          method: 'PUT',
          body: JSON.stringify(input),
        },
      );
      return data;
    },

    async updateArtifactRefs(
      projectId: string,
      artifactId: string,
      refs: ArtifactRef[],
    ): Promise<{
      meta: ArtifactMeta;
      refs: ArtifactRef[];
      effectiveRefs?: Record<string, unknown>;
      manifest?: ProjectManifest;
    }> {
      const { data } = await requestJson<{
        meta: ArtifactMeta;
        refs: ArtifactRef[];
        effectiveRefs?: Record<string, unknown>;
        manifest?: ProjectManifest;
      }>(
        `/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/refs`,
        {
          method: 'PATCH',
          body: JSON.stringify({ refs }),
        },
      );
      return data;
    },

    async duplicateArtifact(
      projectId: string,
      artifactId: string,
      input?: DuplicateArtifactInput,
    ): Promise<{ meta: ArtifactMeta; manifest: ProjectManifest }> {
      const { data } = await requestJson<{ meta: ArtifactMeta; manifest: ProjectManifest }>(
        `/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/duplicate`,
        {
          method: 'POST',
          body: JSON.stringify(input ?? {}),
        },
      );
      return data;
    },

    async moveArtifact(
      projectId: string,
      artifactId: string,
      input: MoveArtifactInput,
    ): Promise<{
      meta: ArtifactMeta;
      sourceProjectId: string;
      targetProjectId: string;
      sourceManifest: ProjectManifest;
      targetManifest: ProjectManifest;
    }> {
      const { data } = await requestJson<{
        meta: ArtifactMeta;
        sourceProjectId: string;
        targetProjectId: string;
        sourceManifest: ProjectManifest;
        targetManifest: ProjectManifest;
      }>(
        `/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/move`,
        {
          method: 'POST',
          body: JSON.stringify(input),
        },
      );
      return data;
    },

    async invokeArtifactDomainOp(
      projectId: string,
      artifactId: string,
      domain: 'icon-ops' | 'font-ops' | 'palette-ops' | 'logo-ops',
      body: Record<string, unknown>,
    ): Promise<Record<string, unknown>> {
      const { data } = await requestJson<Record<string, unknown>>(
        `/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/${domain}`,
        {
          method: 'POST',
          body: JSON.stringify(body),
        },
        60000,
      );
      return data;
    },

    async getArtifactLinkedAssets(
      projectId: string,
      artifactId: string,
      opts?: { inlineBase64?: boolean },
    ): Promise<{
      projectId: string;
      artifactId: string;
      resolvedRefs: ArtifactRef[];
      paletteCss: string;
      paletteStyleTag: string;
      liveFontCss: string;
      liveFontStyleTag: string;
      offlineFontCss: string;
      offlineCombinedStyleHtml: string;
      fonts: Array<Record<string, unknown>>;
      outdatedRefs: Array<Record<string, unknown>>;
    }> {
      const qs = opts?.inlineBase64 === false ? '?inlineBase64=false' : '';
      const { data } = await requestJson<{
        projectId: string;
        artifactId: string;
        resolvedRefs: ArtifactRef[];
        paletteCss: string;
        paletteStyleTag: string;
        liveFontCss: string;
        liveFontStyleTag: string;
        offlineFontCss: string;
        offlineCombinedStyleHtml: string;
        fonts: Array<Record<string, unknown>>;
        outdatedRefs: Array<Record<string, unknown>>;
      }>(
        `/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/linked-assets${qs}`,
      );
      return data;
    },

    async importArtifact(
      projectId: string,
      input: ImportArtifactInput,
    ): Promise<ImportArtifactResult> {
      const { data } = await requestJson<ImportArtifactResult>(
        `/api/projects/${encodeURIComponent(projectId)}/import`,
        {
          method: 'POST',
          body: JSON.stringify(input),
        },
        15000,
      );
      return data;
    },

    async patchArtifactEditMode(
      projectId: string,
      artifactId: string,
      input: PatchEditModeProxyInput,
    ): Promise<{
      merged: EffectiveTweaks;
      tweakState?: ArtifactTweakState;
      updatedAt: string;
    }> {
      const rawOp = input.op;
      const baseFields = {
        ...(input.baseUpdatedAt !== undefined ? { baseUpdatedAt: input.baseUpdatedAt } : {}),
        ...(input.baseDesignDefaults !== undefined
          ? { baseDesignDefaults: input.baseDesignDefaults }
          : {}),
        ...(input.baseUserOverrides !== undefined
          ? { baseUserOverrides: input.baseUserOverrides }
          : {}),
      };
      let payload: Record<string, unknown>;
      if (rawOp === 'reset-all') {
        payload = { op: 'reset', ...baseFields };
      } else if (rawOp === 'reset' || rawOp === 'dismiss-incompatible') {
        payload = {
          op: rawOp,
          ...(input.keys && input.keys.length > 0 ? { keys: input.keys } : {}),
          ...baseFields,
        };
      } else {
        if (!input.edits || typeof input.edits !== 'object' || Array.isArray(input.edits)) {
          throw new Error(
            'patch_artifact_editmode requires an "edits" object when op is "set" (or pass op: "reset" / "reset-all").',
          );
        }
        payload = {
          ...(rawOp === 'set' ? { op: 'set' } : {}),
          edits: input.edits,
          ...baseFields,
        };
      }
      const { data } = await requestJson<{
        merged: EffectiveTweaks;
        tweakState?: ArtifactTweakState;
        updatedAt: string;
      }>(
        `/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/editmode`,
        {
          method: 'PATCH',
          body: JSON.stringify(payload),
        },
      );
      const sanitizedTweakState = sanitizeTweakState(data.tweakState);
      return {
        merged: data.merged,
        ...(sanitizedTweakState ? { tweakState: sanitizedTweakState } : {}),
        updatedAt: data.updatedAt,
      };
    },

    async patchArtifactFrame(
      projectId: string,
      artifactId: string,
      frameId: string,
      input: PatchArtifactFrameInput,
    ): Promise<{
      meta: ArtifactMeta;
      frameId: string;
      created: boolean;
      editModeDefaults: Record<string, unknown> | null;
      preservedStyleOverridesCount?: number;
      tailwindCompiled?: boolean;
      tailwindCssPath?: string | null;
    }> {
      const { data } = await requestJson<{
        meta: ArtifactMeta;
        frameId: string;
        created: boolean;
        editModeDefaults: Record<string, unknown> | null;
        preservedStyleOverridesCount?: number;
        tailwindCompiled?: boolean;
        tailwindCssPath?: string | null;
      }>(
        `/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/frames/${encodeURIComponent(frameId)}`,
        {
          method: 'PATCH',
          body: JSON.stringify(input),
        },
        20000,
      );
      return data;
    },

    async getArtifactOutline(
      projectId: string,
      artifactId: string,
      opts?: CanvasOutlineOptions,
    ): Promise<ArtifactOutlineResponse> {
      const params = new URLSearchParams();
      if (opts?.frameId) params.set('frameId', opts.frameId);
      if (opts?.dcId) params.set('dcId', opts.dcId);
      if (opts?.query) params.set('query', opts.query);
      if (opts?.maxDepth !== undefined) params.set('maxDepth', String(opts.maxDepth));
      if (opts?.compact) params.set('compact', '1');
      if (opts?.sourceQuery) params.set('sourceQuery', opts.sourceQuery);
      for (const field of ['sourceOffset', 'sourceLimit', 'startLine', 'endLine', 'contextLines',
        'regex', 'caseSensitive', 'maxResults', 'owner'] as const) {
        if (opts?.[field] !== undefined) params.set(field, String(opts[field]));
      }
      for (const kind of opts?.include ?? []) params.append('include', kind);
      const qs = params.toString() ? `?${params.toString()}` : '';
      const { data } = await requestJson<ArtifactOutlineResponse>(
        `/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/outline${qs}`,
      );
      return data;
    },

    async inspectCanvasView(request: CanvasViewRequest): Promise<CanvasViewResult> {
      const { data } = await requestJson<CanvasViewResult>(
        '/api/studio/canvas-view', { method: 'POST', body: JSON.stringify(request) }, 10000,
      );
      return data;
    },

    async patchArtifactElements(
      projectId: string,
      artifactId: string,
      input: PatchArtifactElementsInput,
    ): Promise<PatchArtifactElementsResult> {
      const { data } = await requestJson<PatchArtifactElementsResult>(
        `/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/elements`,
        { method: 'PATCH', body: JSON.stringify(input) },
        20000,
      );
      return data;
    },

    async patchArtifactSource(
      projectId: string,
      artifactId: string,
      input: PatchArtifactSourceInput,
    ): Promise<PatchArtifactSourceResult> {
      const { data } = await requestJson<PatchArtifactSourceResult>(
        `/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/source`,
        { method: 'PATCH', body: JSON.stringify(input) },
        20000,
      );
      return data;
    },

    async patchArtifactElement(
      projectId: string,
      artifactId: string,
      frameId: string,
      dcId: string,
      input: PatchArtifactElementInput,
    ): Promise<{
      meta: ArtifactMeta;
      frameId: string;
      dcId: string;
      mode: ElementPatchMode;
      preservedStyleOverridesCount?: number;
      tailwindCompiled?: boolean;
      tailwindCssPath?: string | null;
    }> {
      const { data } = await requestJson<{
        meta: ArtifactMeta;
        frameId: string;
        dcId: string;
        mode: ElementPatchMode;
        preservedStyleOverridesCount?: number;
        tailwindCompiled?: boolean;
        tailwindCssPath?: string | null;
      }>(
        `/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/frames/${encodeURIComponent(frameId)}/elements/${encodeURIComponent(dcId)}`,
        {
          method: 'PATCH',
          body: JSON.stringify(input),
        },
        20000,
      );
      return data;
    },

    async captureLivePage(
      projectId: string,
      artifactId: string,
      input: CaptureLivePageInput,
    ): Promise<CaptureLivePageResult> {
      const { data } = await requestJson<CaptureLivePageResult>(
        `/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/capture`,
        {
          method: 'POST',
          body: JSON.stringify(input),
        },
        45000,
      );
      return data;
    },

    async deleteArtifact(projectId: string, artifactId: string): Promise<void> {
      await requestJson<{ deleted: boolean }>(
        `/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}`,
        { method: 'DELETE' },
      );
    },

    async listFonts(projectId: string, artifactId?: string): Promise<WorkspaceFontsResponse> {
      const qs = artifactId ? `?artifactId=${encodeURIComponent(artifactId)}` : '';
      const { data } = await requestJson<WorkspaceFontsResponse>(
        `/api/projects/${encodeURIComponent(projectId)}/fonts${qs}`,
      );
      return data;
    },

    async injectFonts(projectId: string, input: InjectFontsRequest): Promise<InjectFontsResult> {
      const { data } = await requestJson<InjectFontsResult>(
        `/api/projects/${encodeURIComponent(projectId)}/fonts`,
        {
          method: 'POST',
          body: JSON.stringify(input),
        },
        30000,
      );
      return data;
    },

    async removeFont(
      projectId: string,
      fontId: string,
      opts?: { scope?: 'project' | 'artifact'; artifactId?: string },
    ): Promise<{ deleted: boolean; scope: 'project' | 'artifact'; artifactId?: string; updatedAt: string }> {
      const params = new URLSearchParams();
      if (opts?.scope) params.set('scope', opts.scope);
      if (opts?.artifactId) params.set('artifactId', opts.artifactId);
      const query = params.toString();
      const suffix = query ? `?${query}` : '';
      const { data } = await requestJson<{
        deleted: boolean;
        scope: 'project' | 'artifact';
        artifactId?: string;
        updatedAt: string;
      }>(
        `/api/projects/${encodeURIComponent(projectId)}/fonts/${encodeURIComponent(fontId)}${suffix}`,
        { method: 'DELETE' },
      );
      return data;
    },

    async icons(
      projectId: string,
      operation: 'prepare' | 'compile' | 'list' | 'select' | 'apply' | 'export',
      input: Record<string, unknown>,
    ) {
      const { data } = await requestJson<Record<string, unknown>>(
        `/api/projects/${encodeURIComponent(projectId)}/icons/${operation}`,
        { method: 'POST', body: JSON.stringify(input) },
        60000,
      );
      return data;
    },

    async prepareFontGrid(
      projectId: string,
      input: PrepareFontGridRequest,
    ): Promise<PrepareFontGridResult> {
      const { data } = await requestJson<PrepareFontGridResult>(
        `/api/projects/${encodeURIComponent(projectId)}/fonts/forge/prepare`,
        {
          method: 'POST',
          body: JSON.stringify(input),
        },
        30000,
      );
      return data;
    },

    async compileFontFromGrid(
      projectId: string,
      input: CompileFontFromGridRequest,
    ): Promise<CompileFontFromGridResult> {
      const { data } = await requestJson<CompileFontFromGridResult>(
        `/api/projects/${encodeURIComponent(projectId)}/fonts/forge/compile`,
        {
          method: 'POST',
          body: JSON.stringify(input),
        },
        60000,
      );
      return data;
    },

    async openArtifact(input: OpenArtifactRequest): Promise<OpenArtifactResult> {
      const { data } = await requestJson<OpenArtifactResult>('/api/studio/open', {
        method: 'POST',
        body: JSON.stringify(input),
      });
      return data;
    },

    async setCanvasActivity(
      input: SetAgentActivityRequest,
    ): Promise<{ activity: AgentActivityState | null }> {
      const { data } = await requestJson<{ activity: AgentActivityState | null }>(
        '/api/studio/activity',
        {
          method: 'PUT',
          body: JSON.stringify(input),
        },
      );
      return data;
    },

    async listComments(
      projectId: string,
      artifactId: string,
      filter?: { frameId?: string; status?: 'open' | 'resolved' },
    ): Promise<CommentItem[]> {
      const params = new URLSearchParams();
      if (filter?.frameId) params.set('frameId', filter.frameId);
      if (filter?.status) params.set('status', filter.status);
      const query = params.toString();
      const suffix = query ? `?${query}` : '';
      const { data } = await requestJson<{ comments: CommentItem[] }>(
        `/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/comments${suffix}`,
      );
      const comments = data.comments;
      const needsMotionEnrichment = comments.some(
        (c) =>
          (c.anchor?.kind === 'motion' || Boolean(c.anchor?.motion)) &&
          !(c as CommentItem & { resolvedMotionAnchor?: ResolvedMotionCommentAnchor })
            .resolvedMotionAnchor,
      );
      if (!needsMotionEnrichment) {
        return comments;
      }
      try {
        const motionRes = await requestJson<{ resolvedComments?: ResolvedMotionCommentAnchor[] }>(
          `${getVideoMotionArtifactApiPrefix(projectId, artifactId)}?includeHtml=false`,
          undefined,
          4000,
          false,
        );
        const resolvedList = motionRes.data.resolvedComments;
        if (!Array.isArray(resolvedList) || resolvedList.length === 0) {
          return comments;
        }
        const byId = new Map(resolvedList.map((entry) => [entry.commentId, entry]));
        return comments.map((item) => {
          const match = byId.get(item.id);
          return match ? ({ ...item, resolvedMotionAnchor: match } as CommentItem) : item;
        });
      } catch {
        return comments;
      }
    },

    async updateCommentStatus(
      projectId: string,
      artifactId: string,
      commentId: string,
      status: 'open' | 'resolved',
    ): Promise<CommentItem> {
      const { data } = await requestJson<{ comment: CommentItem }>(
        `/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/comments/${encodeURIComponent(commentId)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ status }),
        },
      );
      return data.comment;
    },

    async getStudioContext(): Promise<ActiveStudioContext | null> {
      try {
        const { data } = await requestJson<{ context: ActiveStudioContext | null }>(
          '/api/studio/context',
        );
        return data.context ?? null;
      } catch (error) {
        if (error instanceof DaemonHttpError && error.statusCode === 404) {
          return null;
        }
        throw error;
      }
    },

    async getActiveArtifact(): Promise<ActiveArtifactResolution> {
      const [activeContext, projects] = await Promise.all([
        this.getStudioContext(),
        this.listProjects(),
      ]);

      if (activeContext?.projectId && activeContext?.artifactId) {
        const matchedProject = projects.find((p) => p.id === activeContext.projectId);
        const matchedArtifact = matchedProject?.artifacts.find(
          (a) => a.id === activeContext.artifactId && !a.archived,
        );
        if (matchedProject && matchedArtifact) {
          const [openComments, detail] = await Promise.all([
            this.listComments(matchedProject.id, matchedArtifact.id, { status: 'open' }),
            this.getArtifact(matchedProject.id, matchedArtifact.id).catch(() => null),
          ]);
          return {
            source: 'electron-active',
            activeContext,
            projectId: matchedProject.id,
            projectName: matchedProject.name,
            artifact: matchedArtifact,
            openComments,
            ...(detail?.styleOverrides && detail.styleOverrides.length > 0
              ? { styleOverrides: detail.styleOverrides }
              : {}),
            ...(detail?.tweakState && Object.keys(detail.tweakState.userOverrides).length > 0
              ? { tweakState: detail.tweakState }
              : {}),
            otherArtifactsWithOpenComments: [],
          };
        }
      }

      const candidates: Array<{
        project: ProjectManifest;
        artifact: ArtifactMeta;
        openComments: CommentItem[];
        latestUpdatedAt: string;
      }> = [];

      for (const project of projects) {
        for (const artifact of project.artifacts) {
          if (artifact.archived) {
            continue;
          }
          const openComments = await this.listComments(project.id, artifact.id, { status: 'open' });
          if (openComments.length === 0) {
            continue;
          }
          const latestUpdatedAt = openComments.reduce(
            (latest, item) => (item.updatedAt > latest ? item.updatedAt : latest),
            openComments[0]!.updatedAt,
          );
          candidates.push({ project, artifact, openComments, latestUpdatedAt });
        }
      }

      if (candidates.length === 0) {
        return {
          source: 'none',
          activeContext,
          openComments: [],
          otherArtifactsWithOpenComments: [],
        };
      }

      candidates.sort((a, b) => b.latestUpdatedAt.localeCompare(a.latestUpdatedAt));
      const [top, ...rest] = candidates;
      return {
        source: 'latest-open-comments',
        activeContext,
        projectId: top!.project.id,
        projectName: top!.project.name,
        artifact: top!.artifact,
        openComments: top!.openComments,
        otherArtifactsWithOpenComments: rest.map((entry) => ({
          projectId: entry.project.id,
          projectName: entry.project.name,
          artifactId: entry.artifact.id,
          artifactTitle: entry.artifact.title,
          openCount: entry.openComments.length,
          latestUpdatedAt: entry.latestUpdatedAt,
        })),
      };
    },

    async getStudioState(
      preferredProjectId?: string,
      preferredArtifactId?: string,
    ): Promise<StudioStatePayload> {
      const persistedLocale = await readPersistedLocale(homeDir);
      try {
        const [{ info }, activeContext, projects] = await Promise.all([
          this.getHealth(),
          this.getStudioContext(),
          this.listProjects(),
        ]);
        const appLocale = activeContext?.locale ?? persistedLocale;
        const targetProjectId = preferredProjectId ?? activeContext?.projectId ?? undefined;
        const activeProjectId =
          targetProjectId && projects.some((p) => p.id === targetProjectId)
            ? targetProjectId
            : projects[0]?.id;

        if (!activeProjectId) {
          return {
            daemonOnline: true,
            daemonInfo: info,
            clientHost,
            ...(appLocale ? { appLocale } : {}),
            projects,
          };
        }

        const snapshot = await this.getProjectSnapshot(activeProjectId);
        const contextArtifactId =
          activeContext?.projectId === activeProjectId
            ? activeContext.artifactId ?? undefined
            : undefined;
        const activeArtifacts = snapshot.project.artifacts.filter((a) => !a.archived);
        const targetArtifactId = preferredArtifactId ?? contextArtifactId;
        const activeArtifactId =
          targetArtifactId && activeArtifacts.some((a) => a.id === targetArtifactId)
            ? targetArtifactId
            : activeArtifacts[0]?.id;

        const comments = activeArtifactId
          ? await this.listComments(activeProjectId, activeArtifactId)
          : [];

        return {
          daemonOnline: true,
          daemonInfo: info,
          clientHost,
          ...(appLocale ? { appLocale } : {}),
          projects,
          activeProjectId,
          activeArtifactId,
          snapshot,
          comments,
        };
      } catch (error) {
        return {
          daemonOnline: false,
          daemonInfo: error instanceof DaemonUnavailableError ? error.daemonInfo : undefined,
          clientHost,
          ...(persistedLocale ? { appLocale: persistedLocale } : {}),
          projects: [],
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
  };
}

export interface DaemonPresenceOptions {
  homeDir?: string;
  clientHost?: AiHostId;
  instanceId?: string;
  /** Interval between pings while waiting for the Local Daemon to come online. Defaults to 3000ms. */
  disconnectedIntervalMs?: number;
  /** Interval between keep-alive pings while connected to the Local Daemon. Defaults to 10000ms. */
  connectedIntervalMs?: number;
}

export interface DaemonPresenceHandle {
  pingNow: () => Promise<boolean>;
  stop: () => Promise<void>;
}

/**
 * Maintains lightweight, non-blocking presence heartbeats from the MCP server
 * (Antigravity or Codex) to the Local Daemon, watching `daemon.json` for immediate reconnection
 * whenever the desktop app starts or changes ports. All timers and watchers are unref'd so stdio shutdown stays clean.
 */
export function startDaemonPresenceHeartbeat(
  options: DaemonPresenceOptions = {},
): DaemonPresenceHandle {
  const proxy = createDaemonProxy({
    homeDir: options.homeDir,
    clientHost: options.clientHost,
    instanceId: options.instanceId,
  });
  const watchDir = getGlobalHomeDir(options.homeDir);
  const disconnectedIntervalMs = Math.max(200, options.disconnectedIntervalMs ?? 3000);
  const connectedIntervalMs = Math.max(500, options.connectedIntervalMs ?? 10000);

  let stopped = false;
  let connected = false;
  let inFlight: Promise<boolean> | null = null;
  let pollTimer: NodeJS.Timeout | null = null;
  let debounceTimer: NodeJS.Timeout | null = null;
  let watcher: FSWatcher | null = null;

  const ensureWatcher = () => {
    if (stopped || watcher) {
      return;
    }
    try {
      const nextWatcher = fsWatch(watchDir, { persistent: false }, (_eventType, filename) => {
        if (stopped) {
          return;
        }
        const name = typeof filename === 'string' ? filename : '';
        if (name && name !== 'daemon.json' && !name.startsWith('daemon.json')) {
          return;
        }
        if (debounceTimer) {
          clearTimeout(debounceTimer);
        }
        debounceTimer = setTimeout(() => {
          debounceTimer = null;
          void pingNow();
        }, 120);
        debounceTimer.unref?.();
      });
      nextWatcher.on('error', () => {
        try {
          nextWatcher.close();
        } catch {
          // Ignore close errors.
        }
        if (watcher === nextWatcher) {
          watcher = null;
        }
      });
      nextWatcher.unref?.();
      watcher = nextWatcher;
    } catch {
      // Directory may not exist yet; we will retry attaching on the next poll tick.
    }
  };

  const scheduleNext = () => {
    if (stopped) {
      return;
    }
    if (pollTimer) {
      clearTimeout(pollTimer);
    }
    const delay = connected ? connectedIntervalMs : disconnectedIntervalMs;
    pollTimer = setTimeout(() => {
      pollTimer = null;
      void pingNow();
    }, delay);
    pollTimer.unref?.();
  };

  const pingNow = async (): Promise<boolean> => {
    if (stopped) {
      return false;
    }
    if (inFlight) {
      return inFlight;
    }
    ensureWatcher();
    inFlight = (async () => {
      try {
        await proxy.getHealth({ retryOnReconnect: false });
        connected = true;
        return true;
      } catch {
        connected = false;
        return false;
      } finally {
        inFlight = null;
        scheduleNext();
      }
    })();
    return inFlight;
  };

  ensureWatcher();
  void pingNow();

  return {
    pingNow,
    async stop(): Promise<void> {
      if (stopped) {
        return;
      }
      stopped = true;
      if (pollTimer) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      if (watcher) {
        try {
          watcher.close();
        } catch {
          // Ignore close errors.
        }
        watcher = null;
      }
      if (connected) {
        connected = false;
        await proxy.notifyDisconnect();
      }
    },
  };
}
