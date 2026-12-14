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
 * or the undo/redo stack; instead we flush pending edits to the new Daemon or
 * keep the canvas untouched.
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
