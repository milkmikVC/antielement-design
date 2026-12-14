export const MAX_HISTORY_DEPTH = 50;

export interface ArtifactHistoryState {
  past: string[];
  future: string[];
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
    return { past: [remoteHtml], future: [] };
  }
  return createEmptyHistory();
}

export function pushHistory(
  state: ArtifactHistoryState,
  beforeHtml: string,
): ArtifactHistoryState {
  if (state.past.length > 0 && state.past[state.past.length - 1] === beforeHtml) {
    return state;
  }
  const nextPast =
    state.past.length >= MAX_HISTORY_DEPTH
      ? [...state.past.slice(state.past.length - MAX_HISTORY_DEPTH + 1), beforeHtml]
      : [...state.past, beforeHtml];
  return {
    past: nextPast,
    future: [],
  };
}

export function popUndo(
  state: ArtifactHistoryState,
  currentHtml: string,
): { targetHtml: string; nextState: ArtifactHistoryState } | null {
  if (state.past.length === 0) {
    return null;
  }
  const targetHtml = state.past[state.past.length - 1]!;
  const nextPast = state.past.slice(0, -1);
  const nextFuture =
    state.future.length >= MAX_HISTORY_DEPTH
      ? [...state.future.slice(state.future.length - MAX_HISTORY_DEPTH + 1), currentHtml]
      : [...state.future, currentHtml];
  return {
    targetHtml,
    nextState: {
      past: nextPast,
      future: nextFuture,
    },
  };
}

export function popRedo(
  state: ArtifactHistoryState,
  currentHtml: string,
): { targetHtml: string; nextState: ArtifactHistoryState } | null {
  if (state.future.length === 0) {
    return null;
  }
  const targetHtml = state.future[state.future.length - 1]!;
  const nextFuture = state.future.slice(0, -1);
  const nextPast =
    state.past.length >= MAX_HISTORY_DEPTH
      ? [...state.past.slice(state.past.length - MAX_HISTORY_DEPTH + 1), currentHtml]
      : [...state.past, currentHtml];
  return {
    targetHtml,
    nextState: {
      past: nextPast,
      future: nextFuture,
    },
  };
}
