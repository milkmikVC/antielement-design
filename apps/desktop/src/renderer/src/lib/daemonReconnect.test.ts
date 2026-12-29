import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startDaemon, type DaemonInstance } from '@antielement/daemon';
import { createDaemonClient } from '../api/daemonClient.js';
import {
  popRedo,
  popUndo,
  pushHistory,
  createEmptyHistory,
  rebaseHistoryAfterExternalUpdate,
} from './artifactHistory.js';
import {
  decideArtifactActionOnClientOrSelectionChange,
  makeArtifactKey,
  persistStyleEditsSafely,
  type PendingStyleOp,
} from './daemonReconnect.js';

const tempDirs: string[] = [];
const daemons: DaemonInstance[] = [];

afterEach(async () => {
  while (daemons.length > 0) {
    const d = daemons.pop();
    if (d) {
      await d.close().catch(() => {});
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }
});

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

describe('persistStyleEditsSafely', () => {
  it('rebases pending style overrides onto newer AI content after Daemon switch without losing Codex edits', async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'antielement-rebase-test-'));
    tempDirs.push(homeDir);

    const daemonA = await startDaemon({ port: 0, homeDir });
    daemons.push(daemonA);
    const clientA = createDaemonClient(daemonA.info);

    await clientA.createProject({ id: 'p1', name: 'Rebase Project' });
    const originalHtml =
      '<!doctype html><html><head></head><body><section data-ae-frame="hero"><h1 data-dc-id="title">Original</h1></section></body></html>';
    const initial = await clientA.upsertArtifact('p1', 'landing', {
      title: 'Landing',
      html: originalHtml,
    });

    // User queues a color tweak locally while still on Daemon A (before 420ms debounce fires).
    const styleOps: PendingStyleOp[] = [
      {
        projectId: 'p1',
        artifactId: 'landing',
        frameId: 'hero',
        selector: '[data-dc-id="title"]',
        patch: { color: '#ff0000' },
        reset: false,
      },
    ];

    // Daemon switches from A to B, and Codex updates the artifact body on Daemon B!
    await daemonA.close();
    const daemonB = await startDaemon({ port: 0, homeDir });
    daemons.push(daemonB);
    const clientB = createDaemonClient(daemonB.info);

    await new Promise((r) => setTimeout(r, 15));
    const codexHtml =
      '<!doctype html><html><head></head><body><section data-ae-frame="hero"><h1 data-dc-id="title">New from Codex</h1></section></body></html>';
    await clientB.upsertArtifact('p1', 'landing', { html: codexHtml });

    // Desktop reconnects to Daemon B and flushes pending style edits with rebaseFromServer=true.
    const res = await persistStyleEditsSafely({
      client: clientB,
      projectId: 'p1',
      artifactId: 'landing',
      localHtml: originalHtml,
      localBaseUpdatedAt: initial.meta.updatedAt,
      localBaseHtml: originalHtml,
      styleOps,
      rebaseFromServer: true,
      beginSelfMutation: () => 'mut-reconnect-1',
    });

    expect(res.rebased).toBe(true);
    expect(res.remoteDetail).toBeDefined();
    const saved = await clientB.getArtifact('p1', 'landing');
    expect(saved.html).toContain('New from Codex');
    expect(saved.html).not.toContain('Original');
    expect(saved.html).toContain('color: #ff0000 !important;');

    // P1 (Round 3): Reconciling undo history after rebase ensures pressing Undo reverts ONLY the
    // local color edit while preserving Codex's new copy ("New from Codex"), never restoring "Original".
    const staleHistory = pushHistory(createEmptyHistory(), originalHtml);
    expect(staleHistory.past).toEqual([{ html: originalHtml }]);
    const rebasedHistory = rebaseHistoryAfterExternalUpdate(
      res.remoteDetail!.html,
      res.finalHtml,
    );
    const undoStep = popUndo(rebasedHistory, res.finalHtml);
    expect(undoStep).not.toBeNull();
    expect(undoStep!.targetHtml).toContain('New from Codex');
    expect(undoStep!.targetHtml).not.toContain('Original');
    expect(undoStep!.targetHtml).not.toContain('color: #ff0000');

    // A second Undo cannot reach stale pre-Codex snapshots.
    expect(popUndo(undoStep!.nextState, undoStep!.targetHtml)).toBeNull();

    // Redo re-applies the local style edit on top of Codex's copy.
    const redoStep = popRedo(undoStep!.nextState, undoStep!.targetHtml);
    expect(redoStep).not.toBeNull();
    expect(redoStep!.targetHtml).toContain('New from Codex');
    expect(redoStep!.targetHtml).toContain('color: #ff0000 !important;');

    // Also verify normal (non-reconnect) save hitting 409 VERSION_CONFLICT auto-rebases and merges!
    await new Promise((r) => setTimeout(r, 15));
    const codexV3Html =
      '<!doctype html><html><head></head><body><section data-ae-frame="hero"><h1 data-dc-id="title">Third from Codex</h1></section></body></html>';
    await clientB.upsertArtifact('p1', 'landing', {
      html: codexV3Html,
      preserveStyleOverrides: true,
    });

    const normalRes = await persistStyleEditsSafely({
      client: clientB,
      projectId: 'p1',
      artifactId: 'landing',
      localHtml: saved.html,
      localBaseUpdatedAt: saved.meta.updatedAt, // stale compared to codexV3Html!
      localBaseHtml: saved.html,
      styleOps: [
        {
          projectId: 'p1',
          artifactId: 'landing',
          frameId: 'hero',
          selector: '[data-dc-id="title"]',
          patch: { 'font-size': '48px' },
          reset: false,
        },
      ],
      rebaseFromServer: false,
      beginSelfMutation: () => 'mut-conflict-retry-1',
    });

    expect(normalRes.rebased).toBe(true);
    const afterConflict = await clientB.getArtifact('p1', 'landing');
    expect(afterConflict.html).toContain('Third from Codex');
    expect(afterConflict.html).toContain('font-size: 48px !important;');
  });
});
