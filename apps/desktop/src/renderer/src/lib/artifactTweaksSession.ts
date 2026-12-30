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
  buildSurvivingConflictSeqMap,
  composePatchEditModeInput,
  computeTweaksSnapshot,
  createPerArtifactTweakStore,
  deriveInitialTweakState,
  mergePendingEditsBucket,
  omitKeysFromPendingEditsBucket,
  overlayQueuedInputsOnTweakState,
  reconcileConflictPatchOutcome,
  refreshConflictsAgainstRemoteState,
  toLayerState,
  type ArtifactTweaksController,
  type ArtifactTweaksSession,
  type ArtifactTweaksSessionDeps,
  type ArtifactTweaksSnapshot,
  type PendingEditsBucket,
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
  const store = createPerArtifactTweakStore();

  let projectId: string | null = null;
  let artifactId: string | null = null;
  let activeArtifactKey: string | null = null;
  let artifactLocked = false;

  let tweakState: ArtifactTweakState | null = null;
  let tweakSchema: TweakSchemaMap | null = null;
  let tweakSaveState: TweakSaveState = 'idle';
  let tweakSaveError: string | null = null;
  let tweakConflicts: TweakConflictItem[] = [];

  let pendingEdits: PendingEditsBucket | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let inFlightChain: Promise<void> | null = null;

  const buildSnapshot = (): ArtifactTweaksSnapshot =>
    computeTweaksSnapshot({
      tweakState,
      tweakSchema,
      tweakSaveState,
      tweakSaveError,
      tweakConflicts,
    });
  let snapshot: ArtifactTweaksSnapshot = buildSnapshot();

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

  function setConflictsForKey(targetKey: string, next: TweakConflictItem[]): void {
    store.setConflicts(targetKey, next);
    if (activeArtifactKey === targetKey) tweakConflicts = next;
  }

  function getPendingEditsForKey(targetKey: string): PendingEditsBucket | null {
    return pendingEdits && `${pendingEdits.projectId}/${pendingEdits.artifactId}` === targetKey
      ? pendingEdits
      : null;
  }

  function hasPendingTweakChanges(): boolean {
    return pendingEdits !== null || debounceTimer !== null || store.hasQueuedTasks();
  }

  function hasPendingChangesForKey(targetKey: string): boolean {
    return (
      getPendingEditsForKey(targetKey) !== null ||
      (debounceTimer !== null && activeArtifactKey === targetKey) ||
      store.hasQueuedTasksForKey(targetKey)
    );
  }

  function mergeIntoPendingEdits(
    targetProjectId: string,
    targetArtifactId: string,
    edits: Record<string, unknown>,
    seqOverrides?: Record<string, number>,
  ): void {
    const targetKey = `${targetProjectId}/${targetArtifactId}`;
    pendingEdits = mergePendingEditsBucket({
      existing: pendingEdits,
      projectId: targetProjectId,
      artifactId: targetArtifactId,
      edits,
      seqMap: seqOverrides ?? store.bumpEditSeqForEdits(targetKey, edits),
      base: store.getServerBase(targetKey) ?? undefined,
    });
  }

  function runSerializedPatch(task: () => Promise<void>): Promise<void> {
    const next = inFlightChain ? inFlightChain.then(task, task) : task();
    const tracked: Promise<void> = next.finally(() => {
      if (inFlightChain === tracked) inFlightChain = null;
    });
    inFlightChain = tracked;
    return tracked;
  }

  async function waitForInFlightChain(): Promise<void> {
    while (inFlightChain) {
      const current = inFlightChain;
      await current;
      if (inFlightChain === current) break;
    }
  }

  async function executePatchNow(
    targetProjectId: string,
    targetArtifactId: string,
    input: PatchEditModeInput,
    sentSeqByKey: Record<string, number>,
    capturedBaseDefaults: Record<string, unknown> | undefined,
    taskId: number,
  ): Promise<void> {
    const client = deps.getClient();
    if (!client) return;
    const targetKey = `${targetProjectId}/${targetArtifactId}`;
    const fullInput = composePatchEditModeInput(
      input,
      store.getServerBase(targetKey),
      capturedBaseDefaults,
    );

    if (activeArtifactKey === targetKey) {
      tweakSaveState = 'saving';
      tweakSaveError = null;
      emit();
    }

    let shouldFlushActivePending = false;
    try {
      const mutationId = deps.beginSelfMutation();
      const res = await client.patchArtifactEditMode(
        targetProjectId,
        targetArtifactId,
        fullInput,
        { mutationId },
      );
      store.removeTask(taskId);
      store.clearLastFailed(targetKey);
      store.recordServerState(targetKey, res.updatedAt, res.tweakState);
      const existingConflicts = store.getConflicts(targetKey);
      if (existingConflicts.length > 0) {
        setConflictsForKey(
          targetKey,
          refreshConflictsAgainstRemoteState(existingConflicts, res.tweakState),
        );
      }
      deps.onPersistedTweakResult?.(
        { projectId: targetProjectId, artifactId: targetArtifactId },
        res,
      );
      if (activeArtifactKey === targetKey) {
        const activePending = getPendingEditsForKey(targetKey)?.edits ?? null;
        const remainingQueued = store.getQueuedInputs(targetKey);
        if (remainingQueued.length === 0 && !activePending && debounceTimer === null) {
          tweakState = res.tweakState;
          tweakSaveState = 'saved';
          tweakSaveError = null;
        } else {
          tweakState = overlayQueuedInputsOnTweakState(
            res.tweakState,
            remainingQueued,
            activePending,
          );
          tweakSaveState = 'saving';
          tweakSaveError = null;
          if (activePending && debounceTimer === null) shouldFlushActivePending = true;
        }
        emit();
      }
    } catch (err) {
      store.removeTask(taskId);
      if (err instanceof DaemonTweakConflictError) {
        store.clearLastFailed(targetKey);
        store.recordServerState(targetKey, err.updatedAt, err.tweakState);

        const currentTargetPending = getPendingEditsForKey(targetKey);
        const targetSeqMap = store.getEditSeqMap(targetKey);
        const reconciled = reconcileConflictPatchOutcome({
          err,
          sentInput: fullInput,
          sentSeqByKey,
          currentPendingEdits: currentTargetPending?.edits ?? null,
          currentEditSeqByKey: targetSeqMap,
          existingConflicts: store.getConflicts(targetKey),
        });
        setConflictsForKey(targetKey, reconciled.nextConflicts);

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
        if (currentTargetPending) {
          pendingEdits = null;
          clearDebounceTimer();
        }
        if (reconciled.survivingPendingEdits) {
          const survivingSeq = buildSurvivingConflictSeqMap({
            survivingPendingEdits: reconciled.survivingPendingEdits,
            currentPendingSeqByKey: currentTargetPending?.seqByKey,
            sentSeqByKey,
            targetSeqMap,
            allocateNextSeq: store.allocateNextSeq,
          });
          void enqueuePatchTask(
            targetProjectId,
            targetArtifactId,
            { op: 'set', edits: reconciled.survivingPendingEdits },
            survivingSeq,
          );
        }
        if (activeArtifactKey === targetKey) {
          const remainingQueued = store.getQueuedInputs(targetKey);
          tweakState = overlayQueuedInputsOnTweakState(reconciled.nextTweakState, remainingQueued);
          tweakSaveState = remainingQueued.length > 0 ? 'saving' : 'idle';
          tweakSaveError = null;
          deps.onApplyLiveTweaks(tweakState.effectiveValues);
          emit();
        }
        return;
      }

      store.setLastFailed(targetKey, {
        projectId: targetProjectId,
        artifactId: targetArtifactId,
        input: fullInput,
      });
      if (activeArtifactKey === targetKey) {
        tweakSaveState = 'error';
        tweakSaveError =
          deps.formatSaveError?.(err) ??
          (err instanceof Error ? err.message : 'Failed to save tweaks.');
        emit();
      }
    } finally {
      if (shouldFlushActivePending) void flushPendingTweaks();
    }
  }

  function enqueuePatchTask(
    targetProjectId: string,
    targetArtifactId: string,
    input: PatchEditModeInput,
    sentSeqByKey: Record<string, number> = {},
    capturedBaseDefaults?: Record<string, unknown>,
  ): Promise<void> {
    const taskEntry = store.pushTask(`${targetProjectId}/${targetArtifactId}`, input);
    return runSerializedPatch(async () => {
      try {
        await executePatchNow(
          targetProjectId,
          targetArtifactId,
          input,
          sentSeqByKey,
          capturedBaseDefaults,
          taskEntry.id,
        );
      } finally {
        store.removeTask(taskEntry.id);
      }
    });
  }

  function flushPendingTweaks(): Promise<void> {
    clearDebounceTimer();
    const pending = pendingEdits;
    pendingEdits = null;
    if (!pending || Object.keys(pending.edits).length === 0) return waitForInFlightChain();
    const baseDefaults =
      Object.keys(pending.baseDesignDefaults).length > 0
        ? { ...pending.baseDesignDefaults }
        : undefined;
    return enqueuePatchTask(
      pending.projectId,
      pending.artifactId,
      { op: 'set', edits: { ...pending.edits } },
      { ...pending.seqByKey },
      baseDefaults,
    ).then(waitForInFlightChain);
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
      tweakSchema = null;
      tweakSaveError = null;
      const next = deriveInitialTweakState(ctx.artifactDetail);
      if (nextKey && hasPendingChangesForKey(nextKey)) {
        if (!store.hasServerBase(nextKey) && ctx.artifactDetail && next) {
          store.recordServerState(nextKey, ctx.artifactDetail.meta.updatedAt, next);
        }
        const baseForUi = store.getLatestServerState(nextKey) ?? next;
        tweakState = baseForUi
          ? overlayQueuedInputsOnTweakState(
              baseForUi,
              store.getQueuedInputs(nextKey),
              getPendingEditsForKey(nextKey)?.edits ?? null,
            )
          : null;
        tweakSaveState = 'saving';
      } else {
        tweakState = next;
        tweakSaveState = 'idle';
        if (nextKey && ctx.artifactDetail) {
          store.recordServerState(nextKey, ctx.artifactDetail.meta.updatedAt, next);
        }
      }
      tweakConflicts = nextKey
        ? refreshConflictsAgainstRemoteState(store.getConflicts(nextKey), tweakState)
        : [];
      if (nextKey) setConflictsForKey(nextKey, tweakConflicts);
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
    if (hasPendingChangesForKey(nextKey)) return;

    const nextRemote = deriveInitialTweakState(ctx.artifactDetail);
    const nextTweakUpdatedAt = nextRemote?.updatedAt || ctx.artifactDetail.meta.updatedAt;
    const currentBase = store.getServerBase(nextKey);
    if (
      !currentBase ||
      currentBase.tweakUpdatedAt !== nextTweakUpdatedAt ||
      !areTweakStatesEquivalent(tweakState, nextRemote)
    ) {
      tweakState = nextRemote;
      tweakConflicts = refreshConflictsAgainstRemoteState(
        store.getConflicts(nextKey),
        nextRemote,
      );
      setConflictsForKey(nextKey, tweakConflicts);
      store.recordServerState(nextKey, ctx.artifactDetail.meta.updatedAt, nextRemote);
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
    const targetKey = `${projectId}/${artifactId}`;
    tweakState = toArtifactTweakState(
      applyUserTweakSet(toLayerState(tweakState), edits),
      tweakState?.schema,
    );
    setConflictsForKey(
      targetKey,
      tweakConflicts.filter(
        (c) => c.deleted || !Object.prototype.hasOwnProperty.call(edits, c.key),
      ),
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
    const targetKey = `${projectId}/${artifactId}`;
    const isPartial = Array.isArray(keys) && keys.length > 0;
    const activePending = getPendingEditsForKey(targetKey);
    if (activePending) {
      pendingEdits = isPartial ? omitKeysFromPendingEditsBucket(activePending, keys) : null;
      if (!pendingEdits) clearDebounceTimer();
    }

    tweakState = toArtifactTweakState(
      applyUserTweakReset(toLayerState(tweakState), keys),
      tweakState?.schema,
    );
    setConflictsForKey(
      targetKey,
      isPartial
        ? tweakConflicts.filter((c) => !keys.includes(c.key))
        : tweakConflicts.filter((c) => c.deleted),
    );
    deps.onApplyLiveTweaks(tweakState.effectiveValues);
    emit();

    void enqueuePatchTask(projectId, artifactId, { op: 'reset', ...(isPartial ? { keys } : {}) });
  }

  function resolveConflict(key: string, choice: TweakConflictChoice): void {
    if (!projectId || !artifactId || artifactLocked) return;
    const targetKey = `${projectId}/${artifactId}`;
    const item = tweakConflicts.find((c) => c.key === key && !c.deleted);
    setConflictsForKey(
      targetKey,
      tweakConflicts.filter((c) => c.key !== key),
    );
    if (!item) {
      emit();
      return;
    }
    if (choice === 'accept-remote') {
      const activePending = getPendingEditsForKey(targetKey);
      if (activePending && Object.prototype.hasOwnProperty.call(activePending.edits, key)) {
        pendingEdits = omitKeysFromPendingEditsBucket(activePending, [key]);
        if (!pendingEdits) clearDebounceTimer();
      }
      if (tweakState) deps.onApplyLiveTweaks(tweakState.effectiveValues);
      emit();
      if (pendingEdits) void flushPendingTweaks();
      return;
    }

    tweakState = toArtifactTweakState(
      applyUserTweakSet(toLayerState(tweakState), { [key]: item.localValue }),
      tweakState?.schema,
    );
    deps.onApplyLiveTweaks(tweakState.effectiveValues);
    mergeIntoPendingEdits(projectId, artifactId, { [key]: item.localValue });
    emit();
    void flushPendingTweaks();
  }

  function dismissDeletedConflict(key: string): void {
    const next = tweakConflicts.filter((c) => c.key !== key);
    tweakConflicts = next;
    if (activeArtifactKey) setConflictsForKey(activeArtifactKey, next);
    emit();
  }

  function dismissIncompatibleOverride(key: string): void {
    if (!projectId || !artifactId || artifactLocked || !tweakState) return;
    tweakState = toArtifactTweakState(
      applyUserTweakDismissIncompatible(toLayerState(tweakState), [key]),
      tweakState.schema,
    );
    emit();
    void enqueuePatchTask(projectId, artifactId, { op: 'dismiss-incompatible', keys: [key] });
  }

  function retrySaveTweaks(): void {
    if (pendingEdits) {
      void flushPendingTweaks();
      return;
    }
    const failed = activeArtifactKey ? store.getLastFailed(activeArtifactKey) : undefined;
    if (failed) void enqueuePatchTask(failed.projectId, failed.artifactId, failed.input);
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
