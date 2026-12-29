import {
  VIDEO_MOTION_GLOBAL_API_PREFIX,
  getVideoMotionArtifactApiPrefix,
  type DaemonWsEvent,
  type MotionInspectResult,
  type MotionLocks,
  type MotionToolchainStatus,
} from '@antielement/shared';
import type {
  MotionArtifactStateResponse,
  MotionMediaActionInput,
  MotionMediaActionResponse,
  MotionPatchResponse,
  MotionRenderActionInput,
  MotionRenderActionResponse,
  PatchMotionCompositionInput,
  PutMotionArtifactInput,
} from './motionTypes';

export class MotionApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly toolchainStatus?: MotionToolchainStatus;
  readonly animationsLeftBehind?: string[];
  readonly currentRevision?: number;

  constructor(params: {
    status: number;
    message: string;
    code?: string;
    toolchainStatus?: MotionToolchainStatus;
    animationsLeftBehind?: string[];
    currentRevision?: number;
  }) {
    super(params.message);
    this.name = 'MotionApiError';
    this.status = params.status;
    this.code = params.code;
    this.toolchainStatus = params.toolchainStatus;
    this.animationsLeftBehind = params.animationsLeftBehind;
    this.currentRevision = params.currentRevision;
  }

  get isRuntimeNotInstalled(): boolean {
    return this.status === 428 || this.code === 'RUNTIME_NOT_INSTALLED';
  }

  get isSharedTweenSplitRequired(): boolean {
    return this.status === 409 && this.code === 'SHARED_TWEEN_SPLIT_REQUIRED';
  }

  get isVersionConflict(): boolean {
    return this.status === 409 && this.code === 'VERSION_CONFLICT';
  }

  get isLocked(): boolean {
    return this.status === 423;
  }
}

export function generateMotionMutationId(): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `mot_${Date.now().toString(36)}_${rand}`;
}

export interface MotionApiClientOptions {
  baseUrl: string;
  sessionToken?: string;
  projectId: string;
  artifactId: string;
  fetchImpl?: typeof fetch;
  onMutationId?: (mutationId: string) => void;
}

export interface MotionApiClient {
  readonly baseUrl: string;
  readonly artifactApiPrefix: string;
  getRuntimeScriptUrl(): string;
  getPreviewBaseUrl(): string;
  getPreviewAssetUrl(relPath: string): string;
  getDoctor(): Promise<MotionToolchainStatus>;
  installToolchain(): Promise<MotionToolchainStatus>;
  getMotionState(opts?: {
    compositionId?: string;
    includeHtml?: boolean;
  }): Promise<MotionArtifactStateResponse>;
  putMotionArtifact(
    input: PutMotionArtifactInput,
    mutationId?: string,
  ): Promise<MotionArtifactStateResponse>;
  patchMotionComposition(
    input: PatchMotionCompositionInput,
    mutationId?: string,
  ): Promise<MotionPatchResponse>;
  putMotionLocks(
    locks: MotionLocks,
    mutationId?: string,
  ): Promise<{ motionLocks: MotionLocks }>;
  inspectMotionArtifact(opts?: { visualSweep?: boolean }): Promise<MotionInspectResult>;
  manageMotionMedia(
    input: MotionMediaActionInput,
    mutationId?: string,
  ): Promise<MotionMediaActionResponse>;
  manageMotionRenders(
    input: MotionRenderActionInput,
    mutationId?: string,
  ): Promise<MotionRenderActionResponse>;
  fetchPreviewJson<T = unknown>(relPath: string): Promise<T | null>;
}

function normalizeToolchainResponse(raw: unknown): MotionToolchainStatus {
  if (raw && typeof raw === 'object' && 'status' in raw) {
    const inner = (raw as { status?: unknown }).status;
    if (inner && typeof inner === 'object' && 'tierAReady' in inner) {
      return inner as MotionToolchainStatus;
    }
  }
  return raw as MotionToolchainStatus;
}

function normalizeMotionStateResponse(raw: Partial<MotionArtifactStateResponse>): MotionArtifactStateResponse {
  const motionMeta = raw.motionMeta ?? {
    schemaVersion: 1,
    revision: raw.revision ?? 1,
    rootCompositionId: 'root',
    width: 1920,
    height: 1080,
    fps: 30,
    durationSec: 6,
    renders: [],
    releases: [],
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
  };
  return {
    meta: raw.meta ?? ({ id: '', title: 'Motion', createdAt: '', updatedAt: '' } as MotionArtifactStateResponse['meta']),
    motionMeta,
    revision: typeof raw.revision === 'number' ? raw.revision : motionMeta.revision,
    outline: Array.isArray(raw.outline) ? raw.outline : [],
    files: Array.isArray(raw.files) ? raw.files : [],
    ...(typeof raw.html === 'string' ? { html: raw.html } : {}),
    preparedPreviewHtml: typeof raw.preparedPreviewHtml === 'string' ? raw.preparedPreviewHtml : '',
    ...(raw.brandOutdated !== undefined ? { brandOutdated: raw.brandOutdated } : {}),
    resolvedComments: Array.isArray(raw.resolvedComments) ? raw.resolvedComments : [],
    motionLocks: raw.motionLocks ?? { compositions: [], elements: [], tracks: [] },
    activeRenderJob: raw.activeRenderJob ?? null,
    lastSucceededRender: raw.lastSucceededRender ?? null,
    releases: Array.isArray(raw.releases) ? raw.releases : motionMeta.releases ?? [],
  };
}

export function createMotionApiClient(options: MotionApiClientOptions): MotionApiClient {
  const cleanBaseUrl = options.baseUrl.replace(/\/+$/, '');
  const artifactApiPrefix = getVideoMotionArtifactApiPrefix(options.projectId, options.artifactId);
  const fetchFn = options.fetchImpl ?? fetch;

  const requestJson = async <T>(
    pathOrUrl: string,
    init?: RequestInit,
    mutationId?: string,
  ): Promise<T> => {
    const url = pathOrUrl.startsWith('http') ? pathOrUrl : `${cleanBaseUrl}${pathOrUrl}`;
    const isWrite = Boolean(init?.method && init.method !== 'GET' && init.method !== 'HEAD');
    const effectiveMutationId = isWrite ? (mutationId ?? generateMotionMutationId()) : undefined;
    if (effectiveMutationId) {
      options.onMutationId?.(effectiveMutationId);
    }

    const response = await fetchFn(url, {
      ...init,
      headers: {
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.sessionToken ? { 'X-Antielement-Token': options.sessionToken } : {}),
        ...(effectiveMutationId ? { 'X-Antielement-Mutation-Id': effectiveMutationId } : {}),
        ...init?.headers,
      },
    });

    if (!response.ok) {
      let message = `HTTP ${response.status}`;
      let code: string | undefined;
      let toolchainStatus: MotionToolchainStatus | undefined;
      let animationsLeftBehind: string[] | undefined;
      let currentRevision: number | undefined;

      try {
        const errBody = (await response.json()) as {
          error?: string;
          message?: string;
          code?: string;
          toolchainStatus?: MotionToolchainStatus;
          animationsLeftBehind?: string[];
          currentRevision?: number;
        };
        if (typeof errBody.error === 'string' && errBody.error.trim()) {
          message = errBody.error.trim();
        } else if (typeof errBody.message === 'string' && errBody.message.trim()) {
          message = errBody.message.trim();
        }
        if (typeof errBody.code === 'string' && errBody.code.trim()) {
          code = errBody.code.trim();
        }
        if (errBody.toolchainStatus && typeof errBody.toolchainStatus === 'object') {
          toolchainStatus = errBody.toolchainStatus;
        }
        if (Array.isArray(errBody.animationsLeftBehind)) {
          animationsLeftBehind = errBody.animationsLeftBehind;
        }
        if (typeof errBody.currentRevision === 'number') {
          currentRevision = errBody.currentRevision;
        }
      } catch {
        // Non-JSON error body.
      }

      throw new MotionApiError({
        status: response.status,
        message,
        code,
        toolchainStatus,
        animationsLeftBehind,
        currentRevision,
      });
    }

    return (await response.json()) as T;
  };

  return {
    baseUrl: cleanBaseUrl,
    artifactApiPrefix,

    getRuntimeScriptUrl(): string {
      return `${cleanBaseUrl}${VIDEO_MOTION_GLOBAL_API_PREFIX}/runtime/hyperframe.runtime.iife.js`;
    },

    getPreviewBaseUrl(): string {
      return `${cleanBaseUrl}${artifactApiPrefix}/preview/`;
    },

    getPreviewAssetUrl(relPath: string): string {
      const normalized = relPath
        .replace(/^\/+/, '')
        .split('/')
        .filter(Boolean)
        .map((segment) => encodeURIComponent(segment))
        .join('/');
      return `${cleanBaseUrl}${artifactApiPrefix}/preview/${normalized}`;
    },

    async getDoctor(): Promise<MotionToolchainStatus> {
      const raw = await requestJson<unknown>(`${VIDEO_MOTION_GLOBAL_API_PREFIX}/doctor`);
      return normalizeToolchainResponse(raw);
    },

    async installToolchain(): Promise<MotionToolchainStatus> {
      const raw = await requestJson<unknown>(`${VIDEO_MOTION_GLOBAL_API_PREFIX}/toolchain/install`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      return normalizeToolchainResponse(raw);
    },

    async getMotionState(opts): Promise<MotionArtifactStateResponse> {
      const params = new URLSearchParams();
      if (opts?.compositionId) {
        params.set('compositionId', opts.compositionId);
      }
      params.set('includeHtml', opts?.includeHtml === false ? 'false' : 'true');
      const raw = await requestJson<Partial<MotionArtifactStateResponse>>(
        `${artifactApiPrefix}?${params.toString()}`,
      );
      return normalizeMotionStateResponse(raw);
    },

    async putMotionArtifact(input, mutationId): Promise<MotionArtifactStateResponse> {
      const raw = await requestJson<Partial<MotionArtifactStateResponse>>(
        artifactApiPrefix,
        {
          method: 'PUT',
          body: JSON.stringify(input),
        },
        mutationId,
      );
      return normalizeMotionStateResponse(raw);
    },

    patchMotionComposition(input, mutationId): Promise<MotionPatchResponse> {
      return requestJson<MotionPatchResponse>(
        artifactApiPrefix,
        {
          method: 'PATCH',
          body: JSON.stringify({
            ...input,
            author: input.author ?? 'user',
          }),
        },
        mutationId,
      );
    },

    async putMotionLocks(locks, mutationId): Promise<{ motionLocks: MotionLocks }> {
      const res = await requestJson<{ motionLocks?: MotionLocks; locks?: MotionLocks }>(
        `${artifactApiPrefix}/locks`,
        {
          method: 'PUT',
          body: JSON.stringify(locks),
        },
        mutationId,
      );
      return {
        motionLocks: res.motionLocks ?? res.locks ?? locks,
      };
    },

    inspectMotionArtifact(opts): Promise<MotionInspectResult> {
      return requestJson<MotionInspectResult>(`${artifactApiPrefix}/inspect`, {
        method: 'POST',
        body: JSON.stringify({ visualSweep: Boolean(opts?.visualSweep) }),
      });
    },

    manageMotionMedia(input, mutationId): Promise<MotionMediaActionResponse> {
      return requestJson<MotionMediaActionResponse>(
        `${artifactApiPrefix}/media`,
        {
          method: 'POST',
          body: JSON.stringify(input),
        },
        mutationId,
      );
    },

    manageMotionRenders(input, mutationId): Promise<MotionRenderActionResponse> {
      return requestJson<MotionRenderActionResponse>(
        `${artifactApiPrefix}/renders`,
        {
          method: 'POST',
          body: JSON.stringify(input),
        },
        mutationId,
      );
    },

    async fetchPreviewJson<T = unknown>(relPath: string): Promise<T | null> {
      try {
        const res = await fetchFn(this.getPreviewAssetUrl(relPath), {
          headers: options.sessionToken ? { 'X-Antielement-Token': options.sessionToken } : {},
        });
        if (!res.ok) return null;
        return (await res.json()) as T;
      } catch {
        return null;
      }
    },
  };
}

export function subscribeMotionDaemonWs(
  baseUrl: string,
  onEvent: (event: DaemonWsEvent) => void,
): () => void {
  if (typeof WebSocket === 'undefined' || !baseUrl) {
    return () => {};
  }
  const wsUrl = `${baseUrl.replace(/^http/i, 'ws').replace(/\/+$/, '')}/ws`;
  let ws: WebSocket | null = null;
  let disposed = false;
  let retryTimer: number | null = null;

  const connect = () => {
    if (disposed) return;
    try {
      ws = new WebSocket(wsUrl);
      ws.onmessage = (msg) => {
        try {
          const parsed = JSON.parse(String(msg.data)) as DaemonWsEvent;
          if (
            parsed.type === 'motion.updated' ||
            parsed.type === 'motion.render.updated' ||
            parsed.type === 'motion.toolchain.updated' ||
            parsed.type === 'comments.updated' ||
            parsed.type === 'locks.updated'
          ) {
            onEvent(parsed);
          }
        } catch {
          // Ignore malformed WS messages.
        }
      };
      ws.onclose = () => {
        if (!disposed && typeof window !== 'undefined') {
          retryTimer = window.setTimeout(connect, 1800);
        }
      };
      ws.onerror = () => {
        ws?.close();
      };
    } catch {
      // Ignore WS connection failures in offline/test harnesses.
    }
  };

  connect();
  return () => {
    disposed = true;
    if (retryTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(retryTimer);
    }
    ws?.close();
  };
}
