import { describe, expect, it } from 'vitest';
import {
  decideArtifactActionOnClientOrSelectionChange,
  makeArtifactKey,
} from './daemonReconnect.js';

describe('decideArtifactActionOnClientOrSelectionChange', () => {
  it('clears state when no project or artifact is selected', () => {
    expect(
      decideArtifactActionOnClientOrSelectionChange({
        hasClient: true,
        selectedProjectId: null,
        selectedArtifactId: 'a1',
        loadedArtifactKey: 'p1/a1',
        hasUnsavedEdits: false,
        hasPendingStyleOps: false,
        hasPendingSaveTimer: false,
      }),
    ).toBe('clear');

    expect(
      decideArtifactActionOnClientOrSelectionChange({
        hasClient: true,
        selectedProjectId: 'p1',
        selectedArtifactId: null,
        loadedArtifactKey: 'p1/a1',
        hasUnsavedEdits: true,
        hasPendingStyleOps: true,
        hasPendingSaveTimer: true,
      }),
    ).toBe('clear');
  });

  it('waits without clearing canvas when client is temporarily unavailable during reconnect', () => {
    expect(
      decideArtifactActionOnClientOrSelectionChange({
        hasClient: false,
        selectedProjectId: 'p1',
        selectedArtifactId: 'a1',
        loadedArtifactKey: 'p1/a1',
        hasUnsavedEdits: true,
        hasPendingStyleOps: true,
        hasPendingSaveTimer: true,
      }),
    ).toBe('wait');
  });

  it('loads when opening the first artifact or switching to a different artifact', () => {
    expect(
      decideArtifactActionOnClientOrSelectionChange({
        hasClient: true,
        selectedProjectId: 'p1',
        selectedArtifactId: 'a1',
        loadedArtifactKey: null,
        hasUnsavedEdits: false,
        hasPendingStyleOps: false,
        hasPendingSaveTimer: false,
      }),
    ).toBe('load');

    expect(
      decideArtifactActionOnClientOrSelectionChange({
        hasClient: true,
        selectedProjectId: 'p1',
        selectedArtifactId: 'a2',
        loadedArtifactKey: makeArtifactKey('p1', 'a1'),
        hasUnsavedEdits: false,
        hasPendingStyleOps: false,
        hasPendingSaveTimer: false,
      }),
    ).toBe('load');
  });

  it('flushes pending debounced or failed style edits instead of reloading on same-artifact Daemon reconnect', () => {
    // Active 420ms debounce timer when Daemon switches
    expect(
      decideArtifactActionOnClientOrSelectionChange({
        hasClient: true,
        selectedProjectId: 'p1',
        selectedArtifactId: 'a1',
        loadedArtifactKey: 'p1/a1',
        hasUnsavedEdits: true,
        hasPendingStyleOps: true,
        hasPendingSaveTimer: true,
      }),
    ).toBe('flush-pending');

    // Previous save attempt failed while old Daemon was shutting down
    expect(
      decideArtifactActionOnClientOrSelectionChange({
        hasClient: true,
        selectedProjectId: 'p1',
        selectedArtifactId: 'a1',
        loadedArtifactKey: 'p1/a1',
        hasUnsavedEdits: true,
        hasPendingStyleOps: false,
        hasPendingSaveTimer: false,
      }),
    ).toBe('flush-pending');
  });

  it('preserves canvas and undo history (noop) on clean same-artifact Daemon reconnect', () => {
    expect(
      decideArtifactActionOnClientOrSelectionChange({
        hasClient: true,
        selectedProjectId: 'p1',
        selectedArtifactId: 'a1',
        loadedArtifactKey: 'p1/a1',
        hasUnsavedEdits: false,
        hasPendingStyleOps: false,
        hasPendingSaveTimer: false,
      }),
    ).toBe('noop');
  });
});
