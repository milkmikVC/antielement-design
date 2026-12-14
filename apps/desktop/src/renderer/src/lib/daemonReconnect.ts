import type { ArtifactDetail, ArtifactMeta, UpsertArtifactInput } from '@antielement/shared';
import { DaemonHttpError } from '../api/daemonClient.js';
import { upsertStyleOverrideInArtifactHtml } from './styleOverrides.js';

export interface ArtifactReconnectDecisionInput {
  hasClient: boolean;
  selectedProjectId: string | null;
  selectedArtifactId: string | null;
  loadedArtifactKey: string | null;
  hasUnsavedEdits: boolean;
  hasPendingStyleOps: boolean;
  hasPendingSaveTimer: boolean;
}

export type ArtifactReconnectAction =
  | 'clear'
  | 'wait'
  | 'load'
  | 'flush-pending'
  | 'noop';

export interface PendingStyleOp {
  projectId: string;
  artifactId: string;
  frameId: string;
  selector: string;
  patch: Record<string, string | null>;
  reset: boolean;
}

export function makeArtifactKey(
  projectId: string | null,
  artifactId: string | null,
): string | null {
  if (!projectId || !artifactId) {
    return null;
  }
  return `${projectId}/${artifactId}`;
}

/**
 * Decides how the canvas editor should react when the selected artifact or the
 * active DaemonClient changes (for example during a background Daemon takeover
 * or failover).
 *
 * When the user stays on the same loaded artifact across a Daemon reconnect,
 * we NEVER trigger a destructive reload that would wipe debounced style edits
 * or the undo/redo stack; instead we rebase & flush pending edits to the new
 * Daemon or keep the canvas untouched.
 */
export function decideArtifactActionOnClientOrSelectionChange(
  input: ArtifactReconnectDecisionInput,
): ArtifactReconnectAction {
  const targetKey = makeArtifactKey(input.selectedProjectId, input.selectedArtifactId);
  if (!targetKey) {
    return 'clear';
  }
  if (!input.hasClient) {
    return 'wait';
  }
  if (input.loadedArtifactKey !== targetKey) {
    return 'load';
  }
  if (input.hasUnsavedEdits || input.hasPendingStyleOps || input.hasPendingSaveTimer) {
    return 'flush-pending';
  }
  return 'noop';
}

export function mergePendingStyleOps(
  base: Iterable<PendingStyleOp>,
  incoming: Iterable<PendingStyleOp>,
  target?: { projectId: string; artifactId: string },
): PendingStyleOp[] {
  const merged = new Map<string, PendingStyleOp>();
  const add = (op: PendingStyleOp) => {
    if (target && (op.projectId !== target.projectId || op.artifactId !== target.artifactId)) {
      return;
    }
    const key = `${op.frameId}::${op.selector}`;
    const prev = merged.get(key);
    if (!prev) {
      merged.set(key, {
        ...op,
        patch: { ...op.patch },
      });
      return;
    }
    if (op.reset) {
      merged.set(key, {
        ...op,
        patch: { ...op.patch },
        reset: true,
      });
      return;
    }
    merged.set(key, {
      ...prev,
      patch: { ...prev.patch, ...op.patch },
    });
  };
  for (const op of base) add(op);
  for (const op of incoming) add(op);
  return [...merged.values()];
}

export function applyStyleOpsToArtifactHtml(
  baseHtml: string,
  ops: Iterable<PendingStyleOp>,
  target?: { projectId: string; artifactId: string },
): string {
  let nextHtml = baseHtml;
  for (const op of ops) {
    if (target && (op.projectId !== target.projectId || op.artifactId !== target.artifactId)) {
      continue;
    }
    if (op.reset) {
      nextHtml = upsertStyleOverrideInArtifactHtml(
        nextHtml,
        op.frameId,
        op.selector,
        {},
        { reset: true },
      );
    }
    if (Object.keys(op.patch).length > 0) {
      nextHtml = upsertStyleOverrideInArtifactHtml(
        nextHtml,
        op.frameId,
        op.selector,
        op.patch,
      );
    }
  }
  return nextHtml;
}

export interface RebaseStyleEditsInput {
  projectId: string;
  artifactId: string;
  localBaseUpdatedAt: string | null;
  localBaseHtml: string;
  remoteUpdatedAt: string;
  remoteHtml: string;
  remoteLocked?: boolean;
  styleOps: PendingStyleOp[];
}

export interface RebaseStyleEditsResult {
  remoteChanged: boolean;
  blockedByLock: boolean;
  mergedHtml: string;
  expectedUpdatedAt: string;
}

export function rebaseStyleEditsOntoRemote(
  input: RebaseStyleEditsInput,
): RebaseStyleEditsResult {
  const remoteChanged =
    (input.localBaseUpdatedAt !== null && input.remoteUpdatedAt !== input.localBaseUpdatedAt) ||
    input.remoteHtml !== input.localBaseHtml;
  if (input.remoteLocked) {
    return {
      remoteChanged,
      blockedByLock: true,
      mergedHtml: input.remoteHtml,
      expectedUpdatedAt: input.remoteUpdatedAt,
    };
  }
  const baseHtml = remoteChanged ? input.remoteHtml : input.localBaseHtml;
  const mergedHtml = applyStyleOpsToArtifactHtml(baseHtml, input.styleOps, {
    projectId: input.projectId,
    artifactId: input.artifactId,
  });
  return {
    remoteChanged,
    blockedByLock: false,
    mergedHtml,
    expectedUpdatedAt: input.remoteUpdatedAt,
  };
}

export function isVersionConflictError(err: unknown): boolean {
  if (err instanceof DaemonHttpError) {
    return err.status === 409 && (err.code === 'VERSION_CONFLICT' || /version conflict/i.test(err.message));
  }
  if (err instanceof Error) {
    return /version conflict/i.test(err.message);
  }
  return false;
}

export interface PersistStyleEditsClient {
  getArtifact: (projectId: string, artifactId: string) => Promise<ArtifactDetail>;
  upsertArtifact: (
    projectId: string,
    artifactId: string,
    input: UpsertArtifactInput,
    options?: { mutationId?: string },
  ) => Promise<{ meta: ArtifactMeta }>;
}

export interface PersistStyleEditsSafelyOptions {
  client: PersistStyleEditsClient;
  projectId: string;
  artifactId: string;
  localHtml: string;
  localBaseUpdatedAt: string | null;
  localBaseHtml: string;
  styleOps: PendingStyleOp[];
  rebaseFromServer: boolean;
  beginSelfMutation: () => string;
  maxConflictRetries?: number;
}

export interface PersistStyleEditsSafelyResult {
  meta: ArtifactMeta;
  finalHtml: string;
  rebased: boolean;
  remoteDetail?: ArtifactDetail;
}

/**
 * Persists pending local style edits with optimistic concurrency (`expectedUpdatedAt`).
 *
 * - When `rebaseFromServer` is true (e.g., after a Daemon switch/reconnect or concurrent external
 *   `artifact.updated` event) OR when the Daemon rejects a save with `409 VERSION_CONFLICT`,
 *   fetches the latest artifact from disk and replays only the unpersisted style operations onto
 *   the newest HTML so AI/external edits are NEVER overwritten.
 */
export async function persistStyleEditsSafely(
  options: PersistStyleEditsSafelyOptions,
): Promise<PersistStyleEditsSafelyResult> {
  const maxRetries = Math.max(1, options.maxConflictRetries ?? 2);
  let needRebase = options.rebaseFromServer;
  let candidateHtml = options.localHtml;
  let expectedUpdatedAt = options.localBaseUpdatedAt ?? undefined;
  let rebased = false;
  let latestRemote: ArtifactDetail | undefined;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (needRebase) {
      const remote = await options.client.getArtifact(options.projectId, options.artifactId);
      latestRemote = remote;
      const plan = rebaseStyleEditsOntoRemote({
        projectId: options.projectId,
        artifactId: options.artifactId,
        localBaseUpdatedAt: options.localBaseUpdatedAt,
        localBaseHtml: options.localBaseHtml,
        remoteUpdatedAt: remote.meta.updatedAt,
        remoteHtml: remote.html,
        remoteLocked: remote.meta.locked,
        styleOps: options.styleOps,
      });
      if (plan.blockedByLock) {
        throw new DaemonHttpError(
          423,
          `Artifact "${options.artifactId}" is locked.`,
        );
      }
      candidateHtml = plan.mergedHtml;
      expectedUpdatedAt = plan.expectedUpdatedAt;
      if (plan.remoteChanged) {
        rebased = true;
      }
    }

    try {
      const mutationId = options.beginSelfMutation();
      const saved = await options.client.upsertArtifact(
        options.projectId,
        options.artifactId,
        {
          html: candidateHtml,
          ...(expectedUpdatedAt ? { expectedUpdatedAt } : {}),
        },
        { mutationId },
      );
      return {
        meta: saved.meta,
        finalHtml: candidateHtml,
        rebased,
        ...(rebased && latestRemote ? { remoteDetail: latestRemote } : {}),
      };
    } catch (err) {
      if (isVersionConflictError(err) && options.styleOps.length > 0 && attempt < maxRetries) {
        needRebase = true;
        continue;
      }
      throw err;
    }
  }

  throw new DaemonHttpError(409, 'Artifact version conflict persisted across retries.', 'VERSION_CONFLICT');
}
