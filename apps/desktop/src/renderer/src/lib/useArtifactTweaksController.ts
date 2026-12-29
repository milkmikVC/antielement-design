import { useCallback, useEffect, useRef, useState } from 'react';
import {
  applyUserTweakReset,
  applyUserTweakSet,
  createTweakLayerState,
  toArtifactTweakState,
  type ArtifactTweakState,
  type PatchEditModeInput,
  type PatchEditModeResult,
  type TweakConflictItem,
  type TweakLayerState,
  type TweakSchemaMap,
} from '@antielement/shared';
import { DaemonTweakConflictError, type DaemonClient } from '../api/daemonClient';
import type { TweakConflictChoice, TweakSaveState } from '../components/TweaksPanel';
import { isHtmlCanvasKind, type PolymorphicArtifactDetail } from '../workbenches/types';

export {
  extractAllMotionLibsFromHtml,
  useResolvedVendorScripts,
  type UseResolvedVendorScriptsOptions,
} from './useResolvedVendorScripts';

export const TWEAK_SAVE_DEBOUNCE_MS = 250;

export function deriveInitialTweakState(
  detail: PolymorphicArtifactDetail | null | undefined,
): ArtifactTweakState | null {
  if (!detail || !isHtmlCanvasKind(detail.meta.kind)) {
    return null;
  }
  if (detail.tweakState) {
    return detail.tweakState;
  }
  if (detail.editModeDefaults && Object.keys(detail.editModeDefaults).length > 0) {
    return toArtifactTweakState(
      createTweakLayerState({ ...detail.editModeDefaults }, {}, detail.meta.updatedAt),
    );
  }
  return null;
}

function toLayerState(state: ArtifactTweakState | null): TweakLayerState {
  return createTweakLayerState(
    { ...(state?.designDefaults ?? {}) },
    { ...(state?.userOverrides ?? {}) },
    state?.updatedAt,
  );
}

interface ServerTweakBaseSnapshot {
  artifactKey: string;
  updatedAt: string;
  designDefaults: Record<string, unknown>;
  userOverrides: Record<string, unknown>;
}

export interface ArtifactTweaksSnapshot {
  tweakState: ArtifactTweakState | null;
  tweakSchema: TweakSchemaMap | null;
  hasTweaks: boolean;
  overriddenCount: number;
  tweakSaveState: TweakSaveState;
  tweakSaveError: string | null;
  tweakConflicts: TweakConflictItem[];
}

export interface ArtifactTweaksSessionDeps {
  getClient: () => DaemonClient | null;
  beginSelfMutation: () => string;
  onApplyLiveTweaks: (edits: Record<string, unknown>) => void;
  onPersistedTweakResult?: (
    target: { projectId: string; artifactId: string },
    result: PatchEditModeResult,
  ) => void;
  formatSaveError?: (err: unknown) => string;
  debounceMs?: number;
}

export interface ArtifactTweaksController extends ArtifactTweaksSnapshot {
  setTweakSchema: (schema: TweakSchemaMap | null) => void;
  setTweaks: (edits: Record<string, unknown>) => void;
  resetTweaks: (keys?: string[]) => void;
  resolveConflict: (key: string, choice: TweakConflictChoice) => void;
  dismissDeletedConflict: (key: string) => void;
  retrySaveTweaks: () => void;
  flushPendingTweaks: () => Promise<void>;
  hasPendingTweakChanges: () => boolean;
}

export interface ArtifactTweaksSession extends ArtifactTweaksController {
  getSnapshot: () => ArtifactTweaksSnapshot;
  subscribe: (listener: () => void) => () => void;
  syncContext: (ctx: {
    projectId: string | null;
    artifactId: string | null;
    artifactDetail: PolymorphicArtifactDetail | null;
    artifactLocked: boolean;
  }) => void;
  dispose: () => void;
}

export function createArtifactTweaksSession(
  deps: ArtifactTweaksSessionDeps,
): ArtifactTweaksSession {
  const debounceMs = deps.debounceMs ?? TWEAK_SAVE_DEBOUNCE_MS;
  const listeners = new Set<() => void>();

  let projectId: string | null = null;
  let artifactId: string | null = null;
  let activeArtifactKey: string | null = null;
  let artifactLocked = false;

  let tweakState: ArtifactTweakState | null = null;
  let tweakSchema: TweakSchemaMap | null = null;
  let tweakSaveState: TweakSaveState = 'idle';
  let tweakSaveError: string | null = null;
  let tweakConflicts: TweakConflictItem[] = [];

  let serverBase: ServerTweakBaseSnapshot | null = null;
  let pendingEdits: {
    projectId: string;
    artifactId: string;
    edits: Record<string, unknown>;
  } | null = null;
  let lastFailedInput: {
    projectId: string;
    artifactId: string;
    input: PatchEditModeInput;
  } | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let inFlightCount = 0;

  let snapshot: ArtifactTweaksSnapshot = buildSnapshot();

  function buildSnapshot(): ArtifactTweaksSnapshot {
    const hasTweaks = Boolean(
      (tweakState &&
        (Object.keys(tweakState.designDefaults).length > 0 ||
          Object.keys(tweakState.effectiveValues).length > 0)) ||
        tweakConflicts.length > 0,
    );
    const overriddenCount = tweakState ? Object.keys(tweakState.userOverrides).length : 0;
    return {
      tweakState,
      tweakSchema,
      hasTweaks,
      overriddenCount,
      tweakSaveState,
      tweakSaveError,
      tweakConflicts,
    };
  }

  function emit(): void {
    snapshot = buildSnapshot();
    for (const listener of listeners) listener();
  }

  function clearDebounceTimer(): void {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  }

  function hasPendingTweakChanges(): boolean {
    return pendingEdits !== null || debounceTimer !== null || inFlightCount > 0;
  }

  async function executePatch(
    targetProjectId: string,
    targetArtifactId: string,
    input: PatchEditModeInput,
  ): Promise<void> {
    const client = deps.getClient();
    if (!client) return;
    const targetKey = `${targetProjectId}/${targetArtifactId}`;
    const base = serverBase && serverBase.artifactKey === targetKey ? serverBase : null;
    const fullInput: PatchEditModeInput = {
      ...input,
      ...(base
        ? {
            baseUpdatedAt: input.baseUpdatedAt ?? base.updatedAt,
            baseDesignDefaults: input.baseDesignDefaults ?? base.designDefaults,
            baseUserOverrides: input.baseUserOverrides ?? base.userOverrides,
          }
        : {}),
    };

    inFlightCount += 1;
    if (activeArtifactKey === targetKey) {
      tweakSaveState = 'saving';
      tweakSaveError = null;
      emit();
    }

    try {
      const mutationId = deps.beginSelfMutation();
      const res = await client.patchArtifactEditMode(
        targetProjectId,
        targetArtifactId,
        fullInput,
        { mutationId },
      );
      lastFailedInput = null;
      if (serverBase?.artifactKey === targetKey || activeArtifactKey === targetKey) {
        serverBase = {
          artifactKey: targetKey,
          updatedAt: res.updatedAt,
          designDefaults: { ...res.tweakState.designDefaults },
          userOverrides: { ...res.tweakState.userOverrides },
        };
      }
      deps.onPersistedTweakResult?.(
        { projectId: targetProjectId, artifactId: targetArtifactId },
        res,
      );
      if (activeArtifactKey === targetKey && pendingEdits === null && debounceTimer === null) {
        tweakState = res.tweakState;
        tweakSaveState = 'saved';
        tweakSaveError = null;
        emit();
      }
    } catch (err) {
      if (err instanceof DaemonTweakConflictError) {
        lastFailedInput = null;
        serverBase = {
          artifactKey: targetKey,
          updatedAt: err.updatedAt,
          designDefaults: { ...err.tweakState.designDefaults },
          userOverrides: { ...err.tweakState.userOverrides },
        };
        if (activeArtifactKey === targetKey) {
          tweakState = err.tweakState;
          const byKey = new Map<string, TweakConflictItem>();
          for (const item of tweakConflicts) byKey.set(item.key, item);
          for (const item of err.conflicts) byKey.set(item.key, item);
          tweakConflicts = [...byKey.values()];
          tweakSaveState = 'idle';
          tweakSaveError = null;
          emit();
        }
        return;
      }
      lastFailedInput = {
        projectId: targetProjectId,
        artifactId: targetArtifactId,
        input: fullInput,
      };
      if (activeArtifactKey === targetKey) {
        tweakSaveState = 'error';
        tweakSaveError =
          deps.formatSaveError?.(err) ??
          (err instanceof Error ? err.message : 'Failed to save tweaks.');
        emit();
      }
    } finally {
      inFlightCount = Math.max(0, inFlightCount - 1);
    }
  }

  async function flushPendingTweaks(): Promise<void> {
    clearDebounceTimer();
    const pending = pendingEdits;
    if (!pending || Object.keys(pending.edits).length === 0) {
      pendingEdits = null;
      return;
    }
    pendingEdits = null;
    await executePatch(pending.projectId, pending.artifactId, {
      op: 'set',
      edits: pending.edits,
    });
  }

  function syncContext(ctx: {
    projectId: string | null;
    artifactId: string | null;
    artifactDetail: PolymorphicArtifactDetail | null;
    artifactLocked: boolean;
  }): void {
    projectId = ctx.projectId;
    artifactId = ctx.artifactId;
    artifactLocked = ctx.artifactLocked;
    const nextKey = ctx.projectId && ctx.artifactId ? `${ctx.projectId}/${ctx.artifactId}` : null;

    if (activeArtifactKey !== nextKey) {
      if (pendingEdits) {
        void flushPendingTweaks();
      } else {
        clearDebounceTimer();
      }
      activeArtifactKey = nextKey;
      lastFailedInput = null;
      tweakSchema = null;
      tweakConflicts = [];
      tweakSaveState = 'idle';
      tweakSaveError = null;
      const next = deriveInitialTweakState(ctx.artifactDetail);
      tweakState = next;
      serverBase =
        nextKey && ctx.artifactDetail && next
          ? {
              artifactKey: nextKey,
              updatedAt: ctx.artifactDetail.meta.updatedAt,
              designDefaults: { ...next.designDefaults },
              userOverrides: { ...next.userOverrides },
            }
          : null;
      emit();
      return;
    }

    if (!nextKey || !ctx.artifactDetail) {
      if (!nextKey && tweakState !== null) {
        tweakState = null;
        emit();
      }
      return;
    }

    if (hasPendingTweakChanges()) {
      return;
    }

    if (
      !serverBase ||
      serverBase.artifactKey !== nextKey ||
      serverBase.updatedAt !== ctx.artifactDetail.meta.updatedAt
    ) {
      const nextRemote = deriveInitialTweakState(ctx.artifactDetail);
      tweakState = nextRemote;
      serverBase = nextRemote
        ? {
            artifactKey: nextKey,
            updatedAt: ctx.artifactDetail.meta.updatedAt,
            designDefaults: { ...nextRemote.designDefaults },
            userOverrides: { ...nextRemote.userOverrides },
          }
        : null;
      emit();
    }
  }

  function setTweakSchema(nextSchema: TweakSchemaMap | null): void {
    if (tweakSchema !== nextSchema) {
      tweakSchema = nextSchema;
      emit();
    }
  }

  function setTweaks(edits: Record<string, unknown>): void {
    if (!projectId || !artifactId || artifactLocked || Object.keys(edits).length === 0) {
      return;
    }
    const nextLayer = applyUserTweakSet(toLayerState(tweakState), edits);
    tweakState = toArtifactTweakState(nextLayer);
    deps.onApplyLiveTweaks(tweakState.effectiveValues);

    pendingEdits =
      pendingEdits && pendingEdits.projectId === projectId && pendingEdits.artifactId === artifactId
        ? { projectId, artifactId, edits: { ...pendingEdits.edits, ...edits } }
        : { projectId, artifactId, edits: { ...edits } };

    clearDebounceTimer();
    tweakSaveState = 'saving';
    tweakSaveError = null;
    emit();

    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void flushPendingTweaks();
    }, debounceMs);
  }

  function resetTweaks(keys?: string[]): void {
    if (!projectId || !artifactId || artifactLocked) return;
    const isPartial = Array.isArray(keys) && keys.length > 0;
    if (!isPartial) {
      clearDebounceTimer();
      pendingEdits = null;
    } else if (
      pendingEdits &&
      pendingEdits.projectId === projectId &&
      pendingEdits.artifactId === artifactId
    ) {
      const remaining = { ...pendingEdits.edits };
      for (const k of keys) delete remaining[k];
      if (Object.keys(remaining).length === 0) {
        clearDebounceTimer();
        pendingEdits = null;
      } else {
        pendingEdits = { projectId, artifactId, edits: remaining };
      }
    }

    const nextLayer = applyUserTweakReset(toLayerState(tweakState), keys);
    tweakState = toArtifactTweakState(nextLayer);
    tweakConflicts = isPartial
      ? tweakConflicts.filter((c) => !keys.includes(c.key))
      : tweakConflicts.filter((c) => c.deleted);
    deps.onApplyLiveTweaks(tweakState.effectiveValues);
    emit();

    void executePatch(projectId, artifactId, {
      op: 'reset',
      ...(isPartial ? { keys } : {}),
    });
  }

  function resolveConflict(key: string, choice: TweakConflictChoice): void {
    if (!projectId || !artifactId || artifactLocked) return;
    const item = tweakConflicts.find((c) => c.key === key && !c.deleted);
    tweakConflicts = tweakConflicts.filter((c) => c.key !== key);
    if (!item) {
      emit();
      return;
    }
    if (choice === 'accept-remote') {
      if (tweakState) deps.onApplyLiveTweaks(tweakState.effectiveValues);
      emit();
      return;
    }
    const nextLayer = applyUserTweakSet(toLayerState(tweakState), { [key]: item.localValue });
    tweakState = toArtifactTweakState(nextLayer);
    deps.onApplyLiveTweaks(tweakState.effectiveValues);
    emit();
    void executePatch(projectId, artifactId, {
      op: 'set',
      edits: { [key]: item.localValue },
    });
  }

  function dismissDeletedConflict(key: string): void {
    tweakConflicts = tweakConflicts.filter((c) => c.key !== key);
    emit();
  }

  function retrySaveTweaks(): void {
    if (pendingEdits) {
      void flushPendingTweaks();
    } else if (lastFailedInput) {
      void executePatch(lastFailedInput.projectId, lastFailedInput.artifactId, lastFailedInput.input);
    }
  }

  return {
    get tweakState() { return snapshot.tweakState; },
    get tweakSchema() { return snapshot.tweakSchema; },
    get hasTweaks() { return snapshot.hasTweaks; },
    get overriddenCount() { return snapshot.overriddenCount; },
    get tweakSaveState() { return snapshot.tweakSaveState; },
    get tweakSaveError() { return snapshot.tweakSaveError; },
    get tweakConflicts() { return snapshot.tweakConflicts; },
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    syncContext,
    setTweakSchema,
    setTweaks,
    resetTweaks,
    resolveConflict,
    dismissDeletedConflict,
    retrySaveTweaks,
    flushPendingTweaks,
    hasPendingTweakChanges,
    dispose: clearDebounceTimer,
  };
}

export interface UseArtifactTweaksControllerOptions {
  client: DaemonClient | null;
  projectId: string | null;
  artifactId: string | null;
  artifactDetail: PolymorphicArtifactDetail | null;
  artifactLocked: boolean;
  beginSelfMutation: () => string;
  onApplyLiveTweaks: (edits: Record<string, unknown>) => void;
  onPersistedTweakResult?: (
    target: { projectId: string; artifactId: string },
    result: PatchEditModeResult,
  ) => void;
  formatSaveError?: (err: unknown) => string;
}

export function useArtifactTweaksController(
  opts: UseArtifactTweaksControllerOptions,
): ArtifactTweaksController {
  const optsRef = useRef(opts);
  optsRef.current = opts;

  const sessionRef = useRef<ArtifactTweaksSession | null>(null);
  if (!sessionRef.current) {
    const s = createArtifactTweaksSession({
      getClient: () => optsRef.current.client,
      beginSelfMutation: () => optsRef.current.beginSelfMutation(),
      onApplyLiveTweaks: (edits) => optsRef.current.onApplyLiveTweaks(edits),
      onPersistedTweakResult: (target, res) =>
        optsRef.current.onPersistedTweakResult?.(target, res),
      formatSaveError: (err) =>
        optsRef.current.formatSaveError
          ? optsRef.current.formatSaveError(err)
          : err instanceof Error
            ? err.message
            : 'Failed to save tweaks.',
    });
    s.syncContext({
      projectId: opts.projectId,
      artifactId: opts.artifactId,
      artifactDetail: opts.artifactDetail,
      artifactLocked: opts.artifactLocked,
    });
    sessionRef.current = s;
  }

  const session = sessionRef.current;
  const [, setTick] = useState(0);

  useEffect(() => {
    const unsub = session.subscribe(() => setTick((n) => n + 1));
    return () => {
      unsub();
      session.dispose();
    };
  }, [session]);

  useEffect(() => {
    session.syncContext({
      projectId: opts.projectId,
      artifactId: opts.artifactId,
      artifactDetail: opts.artifactDetail,
      artifactLocked: opts.artifactLocked,
    });
  }, [session, opts.projectId, opts.artifactId, opts.artifactDetail, opts.artifactLocked]);

  const snap = session.getSnapshot();
  const setTweakSchema = useCallback((s: TweakSchemaMap | null) => session.setTweakSchema(s), [session]);
  const setTweaks = useCallback((e: Record<string, unknown>) => session.setTweaks(e), [session]);
  const resetTweaks = useCallback((k?: string[]) => session.resetTweaks(k), [session]);
  const resolveConflict = useCallback(
    (k: string, c: TweakConflictChoice) => session.resolveConflict(k, c),
    [session],
  );
  const dismissDeletedConflict = useCallback(
    (k: string) => session.dismissDeletedConflict(k),
    [session],
  );
  const retrySaveTweaks = useCallback(() => session.retrySaveTweaks(), [session]);
  const flushPendingTweaks = useCallback(() => session.flushPendingTweaks(), [session]);
  const hasPendingTweakChanges = useCallback(() => session.hasPendingTweakChanges(), [session]);

  return {
    ...snap,
    setTweakSchema,
    setTweaks,
    resetTweaks,
    resolveConflict,
    dismissDeletedConflict,
    retrySaveTweaks,
    flushPendingTweaks,
    hasPendingTweakChanges,
  };
}
