import {
  applyUserTweakDismissIncompatible,
  applyUserTweakReset,
  applyUserTweakSet,
  toArtifactTweakState,
  type ArtifactTweakState,
  type PatchEditModeInput,
  type TweakConflictItem,
  type TweakSchemaMap,
} from '@antielement/shared';
import { DaemonTweakConflictError } from '../api/daemonClient';
import type { TweakConflictChoice, TweakSaveState } from '../components/TweaksPanel';
import type { PolymorphicArtifactDetail } from '../workbenches/types';
import {
  areTweakStatesEquivalent,
  deriveInitialTweakState,
  overlayPendingEditsOnTweakState,
  reconcileConflictPatchOutcome,
  refreshConflictsAgainstRemoteState,
  toLayerState,
  type ArtifactTweaksController,
  type ArtifactTweaksSession,
  type ArtifactTweaksSessionDeps,
  type ArtifactTweaksSnapshot,
  type ServerTweakBaseSnapshot,
} from './artifactTweaksReconciler';

export type {
  ArtifactTweaksController,
  ArtifactTweaksSession,
  ArtifactTweaksSessionDeps,
  ArtifactTweaksSnapshot,
};

export const TWEAK_SAVE_DEBOUNCE_MS = 250;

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
  let editSeqCounter = 0;
  const editSeqByKey = new Map<string, number>();
  let pendingEdits: {
    projectId: string;
    artifactId: string;
    edits: Record<string, unknown>;
    seqByKey: Record<string, number>;
  } | null = null;
  let lastFailedInput: {
    projectId: string;
    artifactId: string;
    input: PatchEditModeInput;
  } | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let inFlightCount = 0;
  let inFlightChain: Promise<void> | null = null;

  let snapshot: ArtifactTweaksSnapshot = buildSnapshot();

  function buildSnapshot(): ArtifactTweaksSnapshot {
    const incompatibleCount = tweakState?.incompatibleOverrides
      ? Object.keys(tweakState.incompatibleOverrides).length
      : 0;
    const hasTweaks = Boolean(
      (tweakState &&
        (Object.keys(tweakState.designDefaults).length > 0 ||
          Object.keys(tweakState.effectiveValues).length > 0 ||
          incompatibleCount > 0)) ||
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

  function bumpEditSeqForEdits(edits: Record<string, unknown>): Record<string, number> {
    const seqOut: Record<string, number> = {};
    for (const key of Object.keys(edits)) {
      if (edits[key] === undefined) continue;
      editSeqCounter += 1;
      editSeqByKey.set(key, editSeqCounter);
      seqOut[key] = editSeqCounter;
    }
    return seqOut;
  }

  function mergeIntoPendingEdits(
    targetProjectId: string,
    targetArtifactId: string,
    edits: Record<string, unknown>,
    seqOverrides?: Record<string, number>,
  ): void {
    const seqMap = seqOverrides ?? bumpEditSeqForEdits(edits);
    if (
      pendingEdits &&
      pendingEdits.projectId === targetProjectId &&
      pendingEdits.artifactId === targetArtifactId
    ) {
      pendingEdits = {
        projectId: targetProjectId,
        artifactId: targetArtifactId,
        edits: { ...pendingEdits.edits, ...edits },
        seqByKey: { ...pendingEdits.seqByKey, ...seqMap },
      };
    } else {
      pendingEdits = {
        projectId: targetProjectId,
        artifactId: targetArtifactId,
        edits: { ...edits },
        seqByKey: { ...seqMap },
      };
    }
  }

  function runSerializedPatch(task: () => Promise<void>): Promise<void> {
    const next = inFlightChain ? inFlightChain.then(task, task) : task();
    const tracked = next.finally(() => {
      if (inFlightChain === tracked) inFlightChain = null;
    });
    inFlightChain = tracked;
    return tracked;
  }

  async function executePatchNow(
    targetProjectId: string,
    targetArtifactId: string,
    input: PatchEditModeInput,
    sentSeqByKey: Record<string, number> = {},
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

    let shouldFlushFollowupPending = false;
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
          tweakUpdatedAt: res.tweakState.updatedAt || res.updatedAt,
          designDefaults: { ...res.tweakState.designDefaults },
          userOverrides: { ...res.tweakState.userOverrides },
        };
      }
      deps.onPersistedTweakResult?.(
        { projectId: targetProjectId, artifactId: targetArtifactId },
        res,
      );
      if (activeArtifactKey === targetKey) {
        const activePending =
          pendingEdits &&
          pendingEdits.projectId === targetProjectId &&
          pendingEdits.artifactId === targetArtifactId
            ? pendingEdits.edits
            : null;
        if (!activePending && debounceTimer === null) {
          tweakState = res.tweakState;
          tweakSaveState = 'saved';
          tweakSaveError = null;
        } else {
          tweakState = overlayPendingEditsOnTweakState(res.tweakState, activePending);
          tweakSaveState = 'saving';
          tweakSaveError = null;
          if (activePending && debounceTimer === null) {
            shouldFlushFollowupPending = true;
          }
        }
        emit();
      }
    } catch (err) {
      if (err instanceof DaemonTweakConflictError) {
        lastFailedInput = null;
        serverBase = {
          artifactKey: targetKey,
          updatedAt: err.updatedAt,
          tweakUpdatedAt: err.tweakState.updatedAt || err.updatedAt,
          designDefaults: { ...err.tweakState.designDefaults },
          userOverrides: { ...err.tweakState.userOverrides },
        };

        const currentTargetPending =
          pendingEdits &&
          pendingEdits.projectId === targetProjectId &&
          pendingEdits.artifactId === targetArtifactId
            ? pendingEdits
            : null;

        const reconciled = reconcileConflictPatchOutcome({
          err,
          sentInput: fullInput,
          sentSeqByKey,
          currentPendingEdits: currentTargetPending?.edits ?? null,
          currentEditSeqByKey: editSeqByKey,
          existingConflicts: activeArtifactKey === targetKey ? tweakConflicts : [],
        });

        if (reconciled.serverPersistedPartial) {
          deps.onPersistedTweakResult?.(
            { projectId: targetProjectId, artifactId: targetArtifactId },
            {
              merged: err.tweakState.effectiveValues,
              tweakState: err.tweakState,
              updatedAt: err.updatedAt,
            },
          );
        }

        if (reconciled.survivingPendingEdits) {
          const survivingSeq: Record<string, number> = {};
          for (const key of Object.keys(reconciled.survivingPendingEdits)) {
            survivingSeq[key] =
              currentTargetPending?.seqByKey[key] ??
              sentSeqByKey[key] ??
              (editSeqByKey.get(key) || ++editSeqCounter);
          }
          pendingEdits = {
            projectId: targetProjectId,
            artifactId: targetArtifactId,
            edits: reconciled.survivingPendingEdits,
            seqByKey: survivingSeq,
          };
          shouldFlushFollowupPending = true;
        } else if (currentTargetPending) {
          pendingEdits = null;
          clearDebounceTimer();
        }

        if (activeArtifactKey === targetKey) {
          tweakState = reconciled.nextTweakState;
          tweakConflicts = reconciled.nextConflicts;
          tweakSaveState = reconciled.survivingPendingEdits ? 'saving' : 'idle';
          tweakSaveError = null;
          deps.onApplyLiveTweaks(tweakState.effectiveValues);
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
      if (shouldFlushFollowupPending) {
        void flushPendingTweaks();
      }
    }
  }

  function executePatch(
    targetProjectId: string,
    targetArtifactId: string,
    input: PatchEditModeInput,
    sentSeqByKey?: Record<string, number>,
  ): Promise<void> {
    return runSerializedPatch(() =>
      executePatchNow(targetProjectId, targetArtifactId, input, sentSeqByKey),
    );
  }

  function flushPendingTweaks(): Promise<void> {
    clearDebounceTimer();
    return runSerializedPatch(async () => {
      clearDebounceTimer();
      const pending = pendingEdits;
      if (!pending || Object.keys(pending.edits).length === 0) {
        pendingEdits = null;
        return;
      }
      pendingEdits = null;
      await executePatchNow(
        pending.projectId,
        pending.artifactId,
        { op: 'set', edits: pending.edits },
        pending.seqByKey,
      );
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
      if (pendingEdits) void flushPendingTweaks();
      else clearDebounceTimer();
      activeArtifactKey = nextKey;
      lastFailedInput = null;
      editSeqByKey.clear();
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
              tweakUpdatedAt: next.updatedAt || ctx.artifactDetail.meta.updatedAt,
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
    if (hasPendingTweakChanges()) return;

    const nextRemote = deriveInitialTweakState(ctx.artifactDetail);
    const nextTweakUpdatedAt = nextRemote?.updatedAt || ctx.artifactDetail.meta.updatedAt;
    if (
      !serverBase ||
      serverBase.artifactKey !== nextKey ||
      serverBase.tweakUpdatedAt !== nextTweakUpdatedAt ||
      !areTweakStatesEquivalent(tweakState, nextRemote)
    ) {
      tweakState = nextRemote;
      tweakConflicts = refreshConflictsAgainstRemoteState(tweakConflicts, nextRemote);
      serverBase = nextRemote
        ? {
            artifactKey: nextKey,
            updatedAt: ctx.artifactDetail.meta.updatedAt,
            tweakUpdatedAt: nextTweakUpdatedAt,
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
    if (!projectId || !artifactId || artifactLocked || Object.keys(edits).length === 0) return;
    const nextLayer = applyUserTweakSet(toLayerState(tweakState), edits);
    tweakState = toArtifactTweakState(nextLayer, tweakState?.schema);
    tweakConflicts = tweakConflicts.filter(
      (c) => c.deleted || !Object.prototype.hasOwnProperty.call(edits, c.key),
    );
    deps.onApplyLiveTweaks(tweakState.effectiveValues);

    mergeIntoPendingEdits(projectId, artifactId, edits);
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
      const remainingSeq = { ...pendingEdits.seqByKey };
      for (const k of keys) {
        delete remaining[k];
        delete remainingSeq[k];
      }
      if (Object.keys(remaining).length === 0) {
        clearDebounceTimer();
        pendingEdits = null;
      } else {
        pendingEdits = { projectId, artifactId, edits: remaining, seqByKey: remainingSeq };
      }
    }

    const nextLayer = applyUserTweakReset(toLayerState(tweakState), keys);
    tweakState = toArtifactTweakState(nextLayer, tweakState?.schema);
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
      if (
        pendingEdits &&
        pendingEdits.projectId === projectId &&
        pendingEdits.artifactId === artifactId &&
        Object.prototype.hasOwnProperty.call(pendingEdits.edits, key)
      ) {
        const remaining = { ...pendingEdits.edits };
        const remainingSeq = { ...pendingEdits.seqByKey };
        delete remaining[key];
        delete remainingSeq[key];
        pendingEdits =
          Object.keys(remaining).length > 0
            ? { projectId, artifactId, edits: remaining, seqByKey: remainingSeq }
            : null;
      }
      if (tweakState) deps.onApplyLiveTweaks(tweakState.effectiveValues);
      emit();
      if (pendingEdits) void flushPendingTweaks();
      return;
    }

    const nextLayer = applyUserTweakSet(toLayerState(tweakState), { [key]: item.localValue });
    tweakState = toArtifactTweakState(nextLayer, tweakState?.schema);
    deps.onApplyLiveTweaks(tweakState.effectiveValues);
    mergeIntoPendingEdits(projectId, artifactId, { [key]: item.localValue });
    emit();
    void flushPendingTweaks();
  }

  function dismissDeletedConflict(key: string): void {
    tweakConflicts = tweakConflicts.filter((c) => c.key !== key);
    emit();
  }

  function dismissIncompatibleOverride(key: string): void {
    if (!projectId || !artifactId || artifactLocked || !tweakState) return;
    const nextLayer = applyUserTweakDismissIncompatible(toLayerState(tweakState), [key]);
    tweakState = toArtifactTweakState(nextLayer, tweakState.schema);
    emit();
    void executePatch(projectId, artifactId, {
      op: 'dismiss-incompatible',
      keys: [key],
    });
  }

  function retrySaveTweaks(): void {
    if (pendingEdits) void flushPendingTweaks();
    else if (lastFailedInput) {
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
    dismissIncompatibleOverride,
    retrySaveTweaks,
    flushPendingTweaks,
    hasPendingTweakChanges,
    dispose: clearDebounceTimer,
  };
}
