import type {
  ArtifactTweakState,
  PatchEditModeInput,
  PatchEditModeResult,
  TweakConflictItem,
  TweakLayerState,
  TweakSchemaMap,
} from '@antielement/shared';
import {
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
