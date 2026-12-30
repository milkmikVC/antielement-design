import { describe, expect, it } from 'vitest';
import type { ProjectManifest } from '@antielement/shared';
import { popRedo, popUndo, pushHistory } from '../lib/artifactHistory.js';
import type { PolymorphicArtifactDetail } from '../workbenches/types.js';
import { toggleArtifactReference } from './LinkedArtifactsPopover.js';
import {
  applyBackgroundHtmlSave,
  applyExternalUpdateToTabSession,
  buildStudioContextForTabState,
  closeArtifactTab,
  createDefaultTabSession,
  createInitialTabManagerState,
  deserializeTabsFromStorage,
  HOME_TAB_KEY,
  makeTabKey,
  MAX_OPEN_TABS,
  migrateMovedArtifactTab,
  openOrFocusArtifactTab,
  reconcileTabsWithProjects,
  serializeTabsForStorage,
  switchToTab,
  updateTabSession,
  updateSessionDetail,
} from './useTabManager.js';

function makeMockDetail(
  id: string,
  html: string,
  updatedAt = '2026-12-27T10:00:00.000Z',
  kind: 'design' | 'icon' = 'design',
): PolymorphicArtifactDetail {
  return {
    meta: {
      id,
      title: `Title ${id}`,
      kind,
      createdAt: '2026-12-27T09:00:00.000Z',
      updatedAt,
    },
    html,
    editModeDefaults: null,
    comments: [],
    locks: { frames: [], elements: [] },
    payload: kind === 'icon' ? { icons: {} } : null,
  };
}

describe('useTabManager state engine & 3 Core Tab Guarantees', () => {
  it('Guarantee #1: preserves per-tab detail, Undo/Redo history, zoom, and frame selection across tab switches & Home switches', () => {
    let state = createInitialTabManagerState();

    // Open Tab A and populate history + viewport state
    state = openOrFocusArtifactTab(state, {
      projectId: 'proj-1',
      artifactId: 'art-a',
      title: 'Checkout',
      kind: 'design',
      now: 100,
    }).state;

    const detailA = makeMockDetail('art-a', '<main data-ae-frame="hero">v2</main>');
    let historyA = createDefaultTabSession('proj-1', 'art-a', detailA).history;
    historyA = pushHistory(historyA, '<main data-ae-frame="hero">v0</main>');
    historyA = pushHistory(historyA, '<main data-ae-frame="hero">v1</main>');

    // Switch to Home (⌘⇧H) while snapshotting Tab A's session
    state = switchToTab(state, HOME_TAB_KEY, {
      detail: detailA,
      workingHtml: detailA.html,
      history: historyA,
      zoom: 1.35,
      viewport: { x: 205, y: -14, zoom: 1.35, viewMode: 'single', singleFitMode: 'fit', focusedFrameId: 'hero' },
      focusedFrameId: 'hero',
      canvasViewMode: 'single',
    });

    expect(state.activeTab).toBe(HOME_TAB_KEY);
    expect(state.tabs).toHaveLength(1);

    // Open Tab B (an icon workbench) and switch to it
    state = openOrFocusArtifactTab(state, {
      projectId: 'proj-1',
      artifactId: 'brand-icons',
      title: 'Brand Icons',
      kind: 'icon',
      now: 200,
    }).state;
    expect(state.activeTab).toBe('proj-1/brand-icons');
    expect(state.tabs).toHaveLength(2);

    // Switch back to Tab A: Undo/Redo stack, zoom, focusedFrameId, and viewMode are 100% intact
    state = switchToTab(state, 'proj-1/art-a', {
      detail: makeMockDetail('brand-icons', '', '2026-12-27T10:05:00.000Z', 'icon'),
    });

    const restoredA = state.sessions['proj-1/art-a']!;
    expect(state.activeTab).toBe('proj-1/art-a');
    expect(restoredA.history.past.map(entry => entry.html)).toEqual([
      '<main data-ae-frame="hero">v0</main>',
      '<main data-ae-frame="hero">v1</main>',
    ]);
    expect(restoredA.zoom).toBe(1.35);
    expect(restoredA.viewport).toMatchObject({ x: 205, y: -14, zoom: 1.35, singleFitMode: 'fit' });
    expect(restoredA.focusedFrameId).toBe('hero');
    expect(restoredA.canvasViewMode).toBe('single');
  });

  it('keeps a delayed undo and its redo on the originating canvas after a tab switch', () => {
    let state = createInitialTabManagerState();
    for (const id of ['b', 'a']) {
      state = openOrFocusArtifactTab(state, {
        projectId: 'project', artifactId: id, title: id, kind: 'design',
      }).state;
      state = updateTabSession(state, makeTabKey('project', id), () =>
        createDefaultTabSession('project', id, makeMockDetail(id, id)));
    }
    const key = makeTabKey('project', 'a');
    const history = pushHistory(state.sessions[key]!.history, 'before a');
    const undo = popUndo(history, 'a')!;
    state = switchToTab(state, 'project/b', { history });
    const other = state.sessions['project/b']!;
    const saved = makeMockDetail('a', undo.targetHtml);
    state = updateTabSession(state, key, session =>
      applyBackgroundHtmlSave(session, saved.meta, saved.html, undo.nextState));
    expect(state.activeTab).toBe('project/b');
    expect(state.sessions['project/b']).toBe(other);
    expect(popRedo(other.history, 'b')).toBeNull();
    const original = state.sessions[key]!;
    expect(original.workingHtml).toBe('before a');
    expect(popRedo(original.history, original.workingHtml!)?.targetHtml).toBe('a');
  });

  it('routes late writes by project and artifact, including matching IDs and a closed tab', () => {
    let state = createInitialTabManagerState();
    for (const projectId of ['one', 'two']) {
      state = openOrFocusArtifactTab(state, { projectId, artifactId: 'same', title: 'same', kind: 'icon' }).state;
      state = updateTabSession(state, makeTabKey(projectId, 'same'), s =>
        updateSessionDetail(s, makeMockDetail('same', '', undefined, 'icon')));
    }
    const save = () => updateTabSession(state, 'one/same', s => updateSessionDetail(s,
      prev => prev && { ...prev, payload: { revision: 4 } }));
    state = save();
    expect(state.activeTab).toBe('two/same');
    expect(state.sessions['two/same']?.detail?.payload).toEqual({ icons: {} });
    expect(state.sessions['one/same']?.detail?.payload).toEqual({ revision: 4 });
    state = closeArtifactTab(state, 'one/same');
    expect(save()).toBe(state);
  });

  it('keeps a background tab’s grouped edits local to its history', () => {
    let tab = createDefaultTabSession('p', 'other', makeMockDetail('other', 'base', '0'));
    for (let i = 1; i <= 3; i++) {
      tab = applyExternalUpdateToTabSession(tab, 'p', 'other',
        makeMockDetail('other', 'changed ' + i, String(i)),
        { type: 'artifact.updated', projectId: 'p', artifactId: 'other', updatedAt: String(i),
          canvasEdit: { editGroupId: 'compose', baseUpdatedAt: String(i - 1) } });
    }
    expect(tab.workingHtml).toBe('changed 3');
    expect(tab.history.past.map(s => s.html)).toEqual(['base']);
    const undo = popUndo(tab.history, tab.workingHtml!)!;
    expect(popRedo(undo.nextState, undo.targetHtml)?.targetHtml).toBe('changed 3');
    const manual = applyBackgroundHtmlSave(tab, makeMockDetail('other', 'manual', '4').meta, 'manual');
    expect(applyExternalUpdateToTabSession(manual, 'p', 'other', makeMockDetail('other', 'changed 3', '3')))
      .toBe(manual);
  });

  it('Guarantee #2: rebases a background non-active tab session safely on WS artifact.updated while preserving pending style ops', () => {
    const baseHtml =
      '<!doctype html><html><head></head><body><section data-ae-frame="home"><h1 class="hero">Old AI Copy</h1></section></body></html>';
    const remoteUpdatedHtml =
      '<!doctype html><html><head></head><body><section data-ae-frame="home"><h1 class="hero">New AI Copy</h1></section></body></html>';

    const existing = createDefaultTabSession(
      'proj-1',
      'art-bg',
      makeMockDetail('art-bg', baseHtml, '2026-12-27T10:00:00.000Z'),
    );
    existing.zoom = 0.85;
    existing.focusedFrameId = 'home';
    existing.history = pushHistory(existing.history, '<html>stale-pre-ai</html>');
    existing.pendingStyleOps = [
      {
        projectId: 'proj-1',
        artifactId: 'art-bg',
        frameId: 'home',
        selector: '.hero',
        patch: { color: '#c86446' },
        reset: false,
      },
    ];
    existing.hasUnsavedEdits = true;

    const remoteDetail = makeMockDetail(
      'art-bg',
      remoteUpdatedHtml,
      '2026-12-27T10:10:00.000Z',
    );

    const rebased = applyExternalUpdateToTabSession(
      existing,
      'proj-1',
      'art-bg',
      remoteDetail,
    );

    // Preserves AI's new copy AND replays local pending style override onto it
    expect(rebased.workingHtml).toContain('New AI Copy');
    expect(rebased.workingHtml).toContain('color: #c86446 !important;');
    // Stale pre-AI history is replaced with a single undo step back to remoteUpdatedHtml
    expect(rebased.history.past).toEqual([{ html: remoteUpdatedHtml }]);
    expect(rebased.history.future).toEqual([]);
    expect(rebased.hasUnsavedEdits).toBe(true);
    expect(rebased.zoom).toBe(0.85);
    expect(rebased.focusedFrameId).toBe('home');
  });

  it('Guarantee #3: builds immediate studio context payloads for Home and open tabs & focuses existing tabs on openArtifact', () => {
    let state = createInitialTabManagerState();
    state = openOrFocusArtifactTab(state, {
      projectId: 'proj-1',
      artifactId: 'art-1',
      title: 'Dashboard',
      now: 100,
    }).state;
    state = updateTabSession(state, 'proj-1/art-1', (s) => ({
      ...s,
      focusedFrameId: 'metrics',
    }));

    expect(
      buildStudioContextForTabState({
        activeTab: state.activeTab,
        sessions: state.sessions,
        locale: 'en',
      }),
    ).toEqual({
      view: 'canvas',
      projectId: 'proj-1',
      artifactId: 'art-1',
      frameId: 'metrics',
      locale: 'en',
    });

    // Switching to Home tab immediately yields home context without closing tabs
    state = switchToTab(state, HOME_TAB_KEY);
    expect(state.tabs).toHaveLength(1);
    expect(
      buildStudioContextForTabState({
        activeTab: state.activeTab,
        sessions: state.sessions,
        locale: 'zh-CN',
      }),
    ).toEqual({
      view: 'home',
      projectId: null,
      artifactId: null,
      frameId: null,
      locale: 'zh-CN',
    });

    // WS studio.openArtifact targeting an already-open tab focuses existing tab instead of duplicating
    const reopened = openOrFocusArtifactTab(state, {
      projectId: 'proj-1',
      artifactId: 'art-1',
      title: 'Dashboard v2',
      now: 250,
    });
    expect(reopened.state.tabs).toHaveLength(1);
    expect(reopened.state.activeTab).toBe('proj-1/art-1');
    expect(reopened.state.tabs[0]?.title).toBe('Dashboard v2');
  });

  it('enforces max 8 tabs by evicting the oldest clean inactive tab and blocks eviction when all inactive tabs are dirty', () => {
    let state = createInitialTabManagerState();
    for (let i = 1; i <= MAX_OPEN_TABS; i += 1) {
      state = openOrFocusArtifactTab(state, {
        projectId: 'p',
        artifactId: `a-${i}`,
        title: `Art ${i}`,
        now: i * 100,
      }).state;
    }
    expect(state.tabs).toHaveLength(8);

    // Mark a-1 as dirty so a-2 becomes the oldest clean inactive tab
    state = updateTabSession(state, 'p/a-1', (s) => ({ ...s, hasUnsavedEdits: true }));

    const res9 = openOrFocusArtifactTab(state, {
      projectId: 'p',
      artifactId: 'a-9',
      title: 'Art 9',
      now: 900,
    });
    expect(res9.blockedByDirtyLimit).toBe(false);
    expect(res9.evictedTabKey).toBe('p/a-2');
    expect(res9.state.tabs).toHaveLength(8);
    expect(res9.state.tabs.some((t) => t.key === 'p/a-1')).toBe(true);
    expect(res9.state.tabs.some((t) => t.key === 'p/a-9')).toBe(true);

    // Now mark every open tab dirty and attempt to open a-10
    let allDirty = res9.state;
    for (const tab of allDirty.tabs) {
      allDirty = updateTabSession(allDirty, tab.key, (s) => ({
        ...s,
        hasUnsavedEdits: true,
      }));
    }
    const blocked = openOrFocusArtifactTab(allDirty, {
      projectId: 'p',
      artifactId: 'a-10',
      title: 'Art 10',
      now: 1000,
    });
    expect(blocked.blockedByDirtyLimit).toBe(true);
    expect(blocked.evictedTabKey).toBeNull();
    expect(blocked.state.tabs.some((t) => t.key === 'p/a-10')).toBe(false);
  });

  it('persists to storage, reconciles archived/deleted tabs, closes active tabs cleanly, and migrates moved tabs', () => {
    let state = createInitialTabManagerState();
    state = openOrFocusArtifactTab(state, {
      projectId: 'p1',
      artifactId: 'x',
      title: 'X',
      kind: 'palette',
      now: 10,
    }).state;
    state = openOrFocusArtifactTab(state, {
      projectId: 'p1',
      artifactId: 'y',
      title: 'Y',
      kind: 'logo',
      now: 20,
    }).state;

    const roundTripped = deserializeTabsFromStorage(serializeTabsForStorage(state));
    expect(roundTripped.tabs.map((t) => t.key)).toEqual(['p1/x', 'p1/y']);
    expect(roundTripped.activeTab).toBe('p1/y');

    // Archive x -> reconcile removes p1/x
    const projects: ProjectManifest[] = [
      {
        id: 'p1',
        name: 'Proj 1',
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
        artifacts: [
          { id: 'x', title: 'X', archived: true, createdAt: '2026-01-01', updatedAt: '2026-01-01' },
          { id: 'y', title: 'Y Renamed', createdAt: '2026-01-01', updatedAt: '2026-01-01' },
        ],
      },
    ];
    const reconciled = reconcileTabsWithProjects(roundTripped, projects);
    expect(reconciled.tabs).toHaveLength(1);
    expect(reconciled.tabs[0]?.title).toBe('Y Renamed');

    // Migrate moved tab p1/y -> p2/y-moved
    const migrated = migrateMovedArtifactTab(reconciled, makeTabKey('p1', 'y'), 'p2', {
      id: 'y-moved',
      title: 'Y Moved',
      kind: 'logo',
      createdAt: '2026-01-01',
      updatedAt: '2026-01-02',
    });
    expect(migrated.activeTab).toBe('p2/y-moved');
    expect(migrated.tabs[0]?.projectId).toBe('p2');

    // Close last active tab -> returns to Home tab
    const closed = closeArtifactTab(migrated, 'p2/y-moved');
    expect(closed.tabs).toHaveLength(0);
    expect(closed.activeTab).toBe(HOME_TAB_KEY);
  });

  it('enforces single-slot vs multi-slot tier binding rules in toggleArtifactReference', () => {
    const dsA = { id: 'ds-a', title: 'DS A', kind: 'design-system' as const, createdAt: '', updatedAt: '' };
    const dsB = { id: 'ds-b', title: 'DS B', kind: 'design-system' as const, createdAt: '', updatedAt: '' };
    const icon1 = { id: 'icons', title: 'Icons 1', kind: 'icon' as const, createdAt: '', updatedAt: '' };
    const icon2 = { id: 'icons-extra', title: 'Icons 2', kind: 'icon' as const, createdAt: '', updatedAt: '' };

    // design allows max 1 design-system (replaces ds-a with ds-b) + N icons
    let refs = toggleArtifactReference([], 'design', dsA);
    refs = toggleArtifactReference(refs, 'design', icon1);
    refs = toggleArtifactReference(refs, 'design', icon2);
    refs = toggleArtifactReference(refs, 'design', dsB);

    expect(refs.filter((r) => r.kind === 'design-system').map((r) => r.artifactId)).toEqual(['ds-b']);
    expect(refs.filter((r) => r.kind === 'icon').map((r) => r.artifactId)).toEqual([
      'icons',
      'icons-extra',
    ]);

    // palette is Tier 0 leaf and rejects outbound references
    expect(toggleArtifactReference([], 'palette', icon1)).toEqual([]);
  });
});
