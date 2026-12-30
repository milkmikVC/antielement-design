import type { ArtifactRef, DaemonWsEvent } from '@antielement/shared';

export type ArtifactUpdate = Extract<DaemonWsEvent, { type: 'artifact.updated' }>;

export const MAX_HISTORY_DEPTH = 50;

/** Only the libraries whose inline SVG snapshots changed in this edit. */
export interface SnapshotSync {
  before: ArtifactRef[];
  after: ArtifactRef[];
}

interface HistoryEntry {
  html: string;
  sync?: SnapshotSync;
}

export interface ArtifactHistoryState {
  past: HistoryEntry[];
  future: HistoryEntry[];
  /** Closed by any local edit, undo, redo, or unversioned external change. */
  canvasGroup?: { id: string; updatedAt: string };
}

export interface HistoryStep {
  targetHtml: string;
  syncedRefs?: ArtifactRef[];
  nextState: ArtifactHistoryState;
}

export function createEmptyHistory(): ArtifactHistoryState {
  return { past: [], future: [] };
}

/**
 * Reconciles the local undo/redo stack after an external host (e.g. Codex or Antigravity)
 * updates the artifact on disk.
 *
 * Pre-update snapshots contain stale pre-AI HTML and would revert external AI edits if popped.
 * When local style edits were rebased onto `remoteHtml` (producing a different `mergedHtml`),
 * keep a single undo entry pointing to `remoteHtml` so pressing Undo reverts ONLY the local
 * style change while preserving the AI's update.
 */
export function rebaseHistoryAfterExternalUpdate(
  remoteHtml: string,
  mergedHtml: string = remoteHtml,
): ArtifactHistoryState {
  if (mergedHtml !== remoteHtml) {
    return { past: [{ html: remoteHtml }], future: [] };
  }
  return createEmptyHistory();
}

function append(entries: HistoryEntry[], entry: HistoryEntry): HistoryEntry[] {
  return [...entries.slice(1 - MAX_HISTORY_DEPTH), entry];
}

export function pushHistory(
  state: ArtifactHistoryState,
  beforeHtml: string,
  sync?: SnapshotSync,
): ArtifactHistoryState {
  const last = state.past.at(-1);
  if (!sync && !last?.sync && last?.html === beforeHtml) return state;
  return { past: append(state.past, { html: beforeHtml, sync }), future: [] };
}

// A subsequent save can arrive while the first snapshot is still in flight.
// Only join a continuous sequence of saves authored in the same editing task.
export function joinCanvasUpdates(previous: ArtifactUpdate | undefined, next: ArtifactUpdate): ArtifactUpdate {
  const edit = next.canvasEdit;
  if (!previous?.canvasEdit || !edit?.editGroupId ||
      edit.editGroupId !== previous.canvasEdit.editGroupId ||
      edit.baseUpdatedAt !== previous.updatedAt) return next;
  return { ...next, canvasEdit: previous.canvasEdit };
}

export function historyAfterCanvasUpdate(
  history: ArtifactHistoryState,
  before: { html: string; updatedAt: string } | null,
  after: { html: string; meta: { updatedAt: string } },
  update?: ArtifactUpdate,
): { history: ArtifactHistoryState; incremental: boolean } {
  const edit = update?.canvasEdit;
  if (!before || !edit || edit.baseUpdatedAt !== before.updatedAt ||
      update.updatedAt !== after.meta.updatedAt) {
    return { history: before?.html === after.html ? history : createEmptyHistory(), incremental: false };
  }
  const continuing = history.canvasGroup && history.canvasGroup.id === edit.editGroupId &&
    history.canvasGroup.updatedAt === before.updatedAt;
  if (before.html === after.html && !continuing) return { history, incremental: true };
  return {
    history: {
      past: continuing ? history.past : append(history.past, { html: before.html }),
      future: [],
      canvasGroup: edit.editGroupId ? { id: edit.editGroupId, updatedAt: after.meta.updatedAt } : undefined,
    },
    incremental: true,
  };
}

function stepHistory(
  state: ArtifactHistoryState,
  currentHtml: string,
  undo: boolean,
): HistoryStep | null {
  const from = undo ? state.past : state.future;
  const to = undo ? state.future : state.past;
  const entry = from.at(-1);
  if (!entry) return null;
  const remaining = from.slice(0, -1);
  const reverse = append(to, { html: currentHtml, sync: entry.sync });
  return {
    targetHtml: entry.html,
    syncedRefs: undo ? entry.sync?.before : entry.sync?.after,
    nextState: undo
      ? { past: remaining, future: reverse }
      : { past: reverse, future: remaining },
  };
}

export function popUndo(state: ArtifactHistoryState, currentHtml: string): HistoryStep | null {
  return stepHistory(state, currentHtml, true);
}

export function popRedo(state: ArtifactHistoryState, currentHtml: string): HistoryStep | null {
  return stepHistory(state, currentHtml, false);
}
