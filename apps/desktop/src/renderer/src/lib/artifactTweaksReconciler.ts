import type {
  ArtifactTweakState,
  PatchEditModeInput,
  PatchEditModeResult,
  TweakConflictItem,
  TweakLayerState,
  TweakSchemaMap,
} from '@antielement/shared';
import {
  applyUserTweakDismissIncompatible,
  applyUserTweakReset,
  applyUserTweakSet,
  areTweakValuesEqual,
  createTweakLayerState,
  toArtifactTweakState,
} from '@antielement/shared';
import type { DaemonClient, DaemonTweakConflictError } from '../api/daemonClient';
import type { TweakConflictChoice, TweakSaveState } from '../components/TweaksPanel';
import { isHtmlCanvasKind, type PolymorphicArtifactDetail } from '../workbenches/types';

export interface ServerTweakBaseSnapshot {
  artifactKey: string;
  updatedAt: string;
  tweakUpdatedAt: string;
  designDefaults: Record<string, unknown>;
  userOverrides: Record<string, unknown>;
}

export interface PendingEditsBucket {
  projectId: string;
  artifactId: string;
  edits: Record<string, unknown>;
  seqByKey: Record<string, number>;
  baseDesignDefaults: Record<string, unknown>;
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
  dismissIncompatibleOverride: (key: string) => void;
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

export function hasOwnDefinedKey(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined;
}

export function areTweakStatesEquivalent(
  a: ArtifactTweakState | null,
  b: ArtifactTweakState | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.updatedAt === b.updatedAt &&
    areTweakValuesEqual(a.designDefaults, b.designDefaults) &&
    areTweakValuesEqual(a.userOverrides, b.userOverrides) &&
    areTweakValuesEqual(a.incompatibleOverrides ?? {}, b.incompatibleOverrides ?? {})
  );
}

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

export function toLayerState(state: ArtifactTweakState | null): TweakLayerState {
  return createTweakLayerState(
    { ...(state?.designDefaults ?? {}) },
    { ...(state?.userOverrides ?? {}) },
    state?.updatedAt,
    state?.incompatibleOverrides ? { ...state.incompatibleOverrides } : undefined,
  );
}

export function toServerBaseSnapshot(
  artifactKey: string,
  updatedAt: string,
  tweakState: ArtifactTweakState,
): ServerTweakBaseSnapshot {
  return {
    artifactKey,
    updatedAt,
    tweakUpdatedAt: tweakState.updatedAt || updatedAt,
    designDefaults: { ...tweakState.designDefaults },
    userOverrides: { ...tweakState.userOverrides },
  };
}

export function mergePendingEditsBucket(params: {
  existing: PendingEditsBucket | null;
  projectId: string;
  artifactId: string;
  edits: Record<string, unknown>;
  seqMap: Record<string, number>;
  base?: ServerTweakBaseSnapshot;
}): PendingEditsBucket {
  const { existing, projectId, artifactId, edits, seqMap, base } = params;
  const sameTarget =
    existing && existing.projectId === projectId && existing.artifactId === artifactId
      ? existing
      : null;
  const baseDesignDefaults = sameTarget ? { ...sameTarget.baseDesignDefaults } : {};
  if (base) {
    for (const key of Object.keys(edits)) {
      if (
        edits[key] !== undefined &&
        !Object.prototype.hasOwnProperty.call(baseDesignDefaults, key) &&
        hasOwnDefinedKey(base.designDefaults, key)
      ) {
        baseDesignDefaults[key] = base.designDefaults[key];
      }
    }
  }
  return {
    projectId,
    artifactId,
    edits: sameTarget ? { ...sameTarget.edits, ...edits } : { ...edits },
    seqByKey: sameTarget ? { ...sameTarget.seqByKey, ...seqMap } : { ...seqMap },
    baseDesignDefaults,
  };
}

export function omitKeysFromPendingEditsBucket(
  bucket: PendingEditsBucket,
  keys: readonly string[],
): PendingEditsBucket | null {
  const remaining = { ...bucket.edits };
  const remainingSeq = { ...bucket.seqByKey };
  const remainingBase = { ...bucket.baseDesignDefaults };
  for (const k of keys) {
    delete remaining[k];
    delete remainingSeq[k];
    delete remainingBase[k];
  }
  if (Object.keys(remaining).length === 0) return null;
  return {
    projectId: bucket.projectId,
    artifactId: bucket.artifactId,
    edits: remaining,
    seqByKey: remainingSeq,
    baseDesignDefaults: remainingBase,
  };
}

export function composePatchEditModeInput(
  input: PatchEditModeInput,
  base: ServerTweakBaseSnapshot | null,
  capturedBaseDefaults?: Record<string, unknown>,
): PatchEditModeInput {
  if (!base) return { ...input };
  return {
    ...input,
    baseUpdatedAt: input.baseUpdatedAt ?? base.updatedAt,
    baseDesignDefaults:
      input.baseDesignDefaults ??
      (capturedBaseDefaults
        ? { ...base.designDefaults, ...capturedBaseDefaults }
        : base.designDefaults),
    baseUserOverrides: input.baseUserOverrides ?? base.userOverrides,
  };
}

export function computeTweaksSnapshot(params: {
  tweakState: ArtifactTweakState | null;
  tweakSchema: TweakSchemaMap | null;
  tweakSaveState: TweakSaveState;
  tweakSaveError: string | null;
  tweakConflicts: TweakConflictItem[];
}): ArtifactTweaksSnapshot {
  const { tweakState, tweakSchema, tweakSaveState, tweakSaveError, tweakConflicts } = params;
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

export function overlayPendingEditsOnTweakState(
  baseState: ArtifactTweakState,
  pendingEdits: Record<string, unknown> | null | undefined,
): ArtifactTweakState {
  if (!pendingEdits) {
    return baseState;
  }
  const applicable: Record<string, unknown> = {};
  let count = 0;
  for (const [key, val] of Object.entries(pendingEdits)) {
    if (val !== undefined && hasOwnDefinedKey(baseState.designDefaults, key)) {
      applicable[key] = val;
      count += 1;
    }
  }
  if (count === 0) {
    return baseState;
  }
  const nextLayer = applyUserTweakSet(toLayerState(baseState), applicable, baseState.updatedAt);
  return toArtifactTweakState(nextLayer, baseState.schema);
}

export function overlayQueuedInputsOnTweakState(
  baseState: ArtifactTweakState,
  queuedInputs: readonly PatchEditModeInput[],
  pendingEdits?: Record<string, unknown> | null,
): ArtifactTweakState {
  let next = baseState;
  for (const input of queuedInputs) {
    if (input.op === 'set' && input.edits) {
      next = overlayPendingEditsOnTweakState(next, input.edits);
    } else if (input.op === 'reset') {
      next = toArtifactTweakState(
        applyUserTweakReset(toLayerState(next), input.keys, next.updatedAt),
        next.schema,
      );
    } else if (input.op === 'dismiss-incompatible') {
      next = toArtifactTweakState(
        applyUserTweakDismissIncompatible(toLayerState(next), input.keys, next.updatedAt),
        next.schema,
      );
    }
  }
  return pendingEdits ? overlayPendingEditsOnTweakState(next, pendingEdits) : next;
}

export function refreshConflictsAgainstRemoteState(
  conflicts: TweakConflictItem[],
  nextRemote: ArtifactTweakState | null,
): TweakConflictItem[] {
  if (!nextRemote) {
    return [];
  }
  if (conflicts.length === 0) {
    return conflicts;
  }
  return conflicts.map((item) => {
    if (item.deleted) {
      return item;
    }
    if (!hasOwnDefinedKey(nextRemote.designDefaults, item.key)) {
      return {
        ...item,
        remoteEffectiveValue: undefined,
        remoteDesignDefault: undefined,
        deleted: true,
      };
    }
    return {
      ...item,
      remoteEffectiveValue: nextRemote.effectiveValues[item.key],
      remoteDesignDefault: nextRemote.designDefaults[item.key],
    };
  });
}

export interface ReconcileConflictPatchOutcomeInput {
  err: DaemonTweakConflictError;
  sentInput: PatchEditModeInput;
  sentSeqByKey: Record<string, number>;
  currentPendingEdits: Record<string, unknown> | null;
  currentEditSeqByKey: ReadonlyMap<string, number>;
  existingConflicts: TweakConflictItem[];
}

export interface ReconcileConflictPatchOutcomeResult {
  nextTweakState: ArtifactTweakState;
  nextConflicts: TweakConflictItem[];
  survivingPendingEdits: Record<string, unknown> | null;
  serverPersistedPartial: boolean;
}

export function buildSurvivingConflictSeqMap(params: {
  survivingPendingEdits: Record<string, unknown>;
  currentPendingSeqByKey?: Record<string, number>;
  sentSeqByKey: Record<string, number>;
  targetSeqMap: ReadonlyMap<string, number>;
  allocateNextSeq: () => number;
}): Record<string, number> {
  const {
    survivingPendingEdits,
    currentPendingSeqByKey,
    sentSeqByKey,
    targetSeqMap,
    allocateNextSeq,
  } = params;
  const out: Record<string, number> = {};
  for (const key of Object.keys(survivingPendingEdits)) {
    out[key] =
      currentPendingSeqByKey?.[key] ??
      sentSeqByKey[key] ??
      (targetSeqMap.get(key) || allocateNextSeq());
  }
  return out;
}

export interface QueuedPatchTask {
  id: number;
  artifactKey: string;
  input: PatchEditModeInput;
}

export interface FailedPatchRecord {
  projectId: string;
  artifactId: string;
  input: PatchEditModeInput;
}

export function createPerArtifactTweakStore() {
  const serverBaseByKey = new Map<string, ServerTweakBaseSnapshot>();
  const latestServerStateByKey = new Map<string, ArtifactTweakState>();
  const editSeqByArtifactKey = new Map<string, Map<string, number>>();
  const conflictsByKey = new Map<string, TweakConflictItem[]>();
  const lastFailedByKey = new Map<string, FailedPatchRecord>();
  const queuedTasks: QueuedPatchTask[] = [];
  let editSeqCounter = 0;
  let taskIdCounter = 0;

  function getEditSeqMap(targetKey: string): Map<string, number> {
    let map = editSeqByArtifactKey.get(targetKey);
    if (!map) {
      map = new Map<string, number>();
      editSeqByArtifactKey.set(targetKey, map);
    }
    return map;
  }

  return {
    getServerBase: (key: string) => serverBaseByKey.get(key) ?? null,
    hasServerBase: (key: string) => serverBaseByKey.has(key),
    getLatestServerState: (key: string) => latestServerStateByKey.get(key) ?? null,
    recordServerState(key: string, updatedAt: string, nextState: ArtifactTweakState | null): void {
      if (!nextState) {
        serverBaseByKey.delete(key);
        latestServerStateByKey.delete(key);
        return;
      }
      serverBaseByKey.set(key, toServerBaseSnapshot(key, updatedAt, nextState));
      latestServerStateByKey.set(key, nextState);
    },
    getEditSeqMap,
    allocateNextSeq: () => ++editSeqCounter,
    bumpEditSeqForEdits(targetKey: string, edits: Record<string, unknown>): Record<string, number> {
      const seqMap = getEditSeqMap(targetKey);
      const seqOut: Record<string, number> = {};
      for (const key of Object.keys(edits)) {
        if (edits[key] === undefined) continue;
        seqMap.set(key, ++editSeqCounter);
        seqOut[key] = editSeqCounter;
      }
      return seqOut;
    },
    getConflicts: (key: string) => conflictsByKey.get(key) ?? [],
    setConflicts(key: string, next: TweakConflictItem[]): void {
      if (next.length > 0) conflictsByKey.set(key, next);
      else conflictsByKey.delete(key);
    },
    getLastFailed: (key: string) => lastFailedByKey.get(key),
    setLastFailed: (key: string, rec: FailedPatchRecord) => lastFailedByKey.set(key, rec),
    clearLastFailed: (key: string) => lastFailedByKey.delete(key),
    pushTask(artifactKey: string, input: PatchEditModeInput): QueuedPatchTask {
      const entry: QueuedPatchTask = { id: ++taskIdCounter, artifactKey, input };
      queuedTasks.push(entry);
      return entry;
    },
    removeTask(taskId: number): void {
      const idx = queuedTasks.findIndex((t) => t.id === taskId);
      if (idx >= 0) queuedTasks.splice(idx, 1);
    },
    getQueuedInputs: (key: string) =>
      queuedTasks.filter((t) => t.artifactKey === key).map((t) => t.input),
    hasQueuedTasks: () => queuedTasks.length > 0,
    hasQueuedTasksForKey: (key: string) => queuedTasks.some((t) => t.artifactKey === key),
  };
}

export function reconcileConflictPatchOutcome(
  params: ReconcileConflictPatchOutcomeInput,
): ReconcileConflictPatchOutcomeResult {
  const {
    err,
    sentInput,
    sentSeqByKey,
    currentPendingEdits,
    currentEditSeqByKey,
    existingConflicts,
  } = params;

  const refreshedExisting = refreshConflictsAgainstRemoteState(existingConflicts, err.tweakState);
  const byKey = new Map<string, TweakConflictItem>();
  for (const item of refreshedExisting) {
    byKey.set(item.key, item);
  }

  const conflictKeySet = new Set<string>();
  const deletedKeySet = new Set<string>();

  for (const rawItem of err.conflicts) {
    conflictKeySet.add(rawItem.key);
    if (rawItem.deleted) {
      deletedKeySet.add(rawItem.key);
    }
    const currentSeq = currentEditSeqByKey.get(rawItem.key) ?? 0;
    const sentSeq = sentSeqByKey[rawItem.key] ?? 0;
    const hasNewerDrag =
      currentPendingEdits !== null &&
      hasOwnDefinedKey(currentPendingEdits, rawItem.key) &&
      currentSeq > sentSeq;

    byKey.set(
      rawItem.key,
      hasNewerDrag ? { ...rawItem, localValue: currentPendingEdits[rawItem.key] } : rawItem,
    );
  }

  const survivingEdits: Record<string, unknown> = {};

  // Defensive fallback: if server/mock rejected the whole batch without partially persisting
  // valid unconflicted keys, retain those valid keys so they immediately rebase & persist.
  if (sentInput.op === 'set' && sentInput.edits) {
    for (const [key, val] of Object.entries(sentInput.edits)) {
      if (val === undefined || conflictKeySet.has(key) || deletedKeySet.has(key)) continue;
      if (!hasOwnDefinedKey(err.tweakState.designDefaults, key)) continue;
      if (areTweakValuesEqual(err.tweakState.effectiveValues[key], val)) continue;
      survivingEdits[key] = val;
    }
  }

  // Preserve any newer continuous user edits made while the request was in flight
  // (excluding deleted keys and conflicting keys already captured in `byKey`).
  if (currentPendingEdits) {
    for (const [key, val] of Object.entries(currentPendingEdits)) {
      if (val === undefined || deletedKeySet.has(key) || conflictKeySet.has(key)) continue;
      if (!hasOwnDefinedKey(err.tweakState.designDefaults, key)) continue;
      survivingEdits[key] = val;
    }
  }

  const hasSurviving = Object.keys(survivingEdits).length > 0;
  const nextTweakState = overlayPendingEditsOnTweakState(
    err.tweakState,
    hasSurviving ? survivingEdits : null,
  );

  return {
    nextTweakState,
    nextConflicts: [...byKey.values()],
    survivingPendingEdits: hasSurviving ? survivingEdits : null,
    serverPersistedPartial: err.appliedKeys.length > 0,
  };
}
