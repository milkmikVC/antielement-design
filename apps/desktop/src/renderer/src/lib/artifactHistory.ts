import type { ArtifactRef } from '@antielement/shared';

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
