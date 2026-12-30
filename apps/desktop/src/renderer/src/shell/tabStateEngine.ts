import type { CanvasViewportSnapshot } from '../lib/singleCanvasRuntime';
import type { ProjectManifest, SetStudioContextInput, SupportedLocale } from '@antielement/shared';
import type {
  CanvasFrameInfo,
  CanvasViewMode,
  SingleFitMode,
} from '../components/ArtifactViewport';
import {
  createEmptyHistory,
  historyAfterCanvasUpdate,
  rebaseHistoryAfterExternalUpdate,
  type ArtifactHistoryState,
  type ArtifactUpdate,
} from '../lib/artifactHistory';
import {
  mergePendingStyleOps,
  rebaseStyleEditsOntoRemote,
  type PendingStyleOp,
} from '../lib/daemonReconnect';
import {
  isHtmlCanvasKind,
  normalizeArtifactKind,
  type ExtendedArtifactKind,
  type PolymorphicArtifactDetail,
  type PolymorphicArtifactMeta,
} from '../workbenches/types';

export const MAX_OPEN_TABS = 8;
export const HOME_TAB_KEY = 'home' as const;
export const TABS_STORAGE_KEY = 'ae.studio.tabs.v1';

export type TabKey = `${string}/${string}`;
export type ActiveTabSelection = typeof HOME_TAB_KEY | TabKey;

export interface StudioTabDescriptor {
  key: TabKey;
  projectId: string;
  artifactId: string;
  title: string;
  kind: ExtendedArtifactKind;
  openedAt: number;
  lastFocusedAt: number;
}

export interface TabSessionState {
  key: TabKey;
  projectId: string;
  artifactId: string;
  detail: PolymorphicArtifactDetail | null;
  workingHtml: string | null;
  lastSyncedUpdatedAt: string | null;
  lastSyncedHtml: string | null;
  incrementalUpdatedAt?: string;
  history: ArtifactHistoryState;
  pendingStyleOps: PendingStyleOp[];
  unpersistedStyleOps: PendingStyleOp[];
  hasUnsavedEdits: boolean;
  viewport?: CanvasViewportSnapshot;
  zoom: number;
  focusedFrameId: string | null;
  canvasViewMode: CanvasViewMode;
  singleFitMode: SingleFitMode;
  frames: CanvasFrameInfo[];
}

export interface TabManagerState {
  tabs: StudioTabDescriptor[];
  activeTab: ActiveTabSelection;
  sessions: Record<string, TabSessionState>;
}

export function makeTabKey(projectId: string, artifactId: string): TabKey {
  return `${projectId}/${artifactId}`;
}

export function parseTabKey(
  key: ActiveTabSelection,
): { projectId: string; artifactId: string } | null {
  if (key === HOME_TAB_KEY) {
    return null;
  }
  const slashIdx = key.indexOf('/');
  if (slashIdx <= 0 || slashIdx >= key.length - 1) {
    return null;
  }
  return {
    projectId: key.slice(0, slashIdx),
    artifactId: key.slice(slashIdx + 1),
  };
}

export function createDefaultTabSession(
  projectId: string,
  artifactId: string,
  detail: PolymorphicArtifactDetail | null = null,
): TabSessionState {
  return {
    key: makeTabKey(projectId, artifactId),
    projectId,
    artifactId,
    detail,
    workingHtml: detail ? detail.html : null,
    lastSyncedUpdatedAt: detail ? detail.meta.updatedAt : null,
    lastSyncedHtml: detail ? detail.html : null,
    history: createEmptyHistory(),
    pendingStyleOps: [],
    unpersistedStyleOps: [],
    hasUnsavedEdits: false,
    zoom: 1,
    focusedFrameId: null,
    canvasViewMode: 'overview',
    singleFitMode: 'fill',
    frames: [],
  };
}

export function isTabSessionDirty(session?: TabSessionState | null): boolean {
  if (!session) {
    return false;
  }
  return (
    session.hasUnsavedEdits ||
    session.pendingStyleOps.length > 0 ||
    session.unpersistedStyleOps.length > 0
  );
}

export function createInitialTabManagerState(): TabManagerState {
  return {
    tabs: [],
    activeTab: HOME_TAB_KEY,
    sessions: {},
  };
}

function snapshotOutgoingActiveSession(
  state: TabManagerState,
  outgoingSnapshot?: Partial<TabSessionState>,
): Record<string, TabSessionState> {
  if (state.activeTab === HOME_TAB_KEY || !outgoingSnapshot) {
    return state.sessions;
  }
  const parsed = parseTabKey(state.activeTab);
  if (!parsed) {
    return state.sessions;
  }
  const existing =
    state.sessions[state.activeTab] ??
    createDefaultTabSession(parsed.projectId, parsed.artifactId);
  return {
    ...state.sessions,
    [state.activeTab]: {
      ...existing,
      ...outgoingSnapshot,
      key: state.activeTab,
      projectId: parsed.projectId,
      artifactId: parsed.artifactId,
    },
  };
}

export interface OpenOrFocusTabInput {
  projectId: string;
  artifactId: string;
  title?: string;
  kind?: string | null;
  outgoingSnapshot?: Partial<TabSessionState>;
  now?: number;
}

export interface OpenOrFocusTabResult {
  state: TabManagerState;
  evictedTabKey: TabKey | null;
  blockedByDirtyLimit: boolean;
}

export function openOrFocusArtifactTab(
  state: TabManagerState,
  input: OpenOrFocusTabInput,
): OpenOrFocusTabResult {
  const now = input.now ?? Date.now();
  const key = makeTabKey(input.projectId, input.artifactId);
  const sessionsWithOutgoing =
    state.activeTab !== key
      ? snapshotOutgoingActiveSession(state, input.outgoingSnapshot)
      : state.sessions;

  const existingIdx = state.tabs.findIndex((tab) => tab.key === key);
  if (existingIdx >= 0) {
    const nextTabs = state.tabs.map((tab, idx) =>
      idx === existingIdx
        ? {
            ...tab,
            ...(input.title ? { title: input.title } : {}),
            ...(input.kind ? { kind: normalizeArtifactKind(input.kind) } : {}),
            lastFocusedAt: now,
          }
        : tab,
    );
    return {
      state: {
        tabs: nextTabs,
        activeTab: key,
        sessions: sessionsWithOutgoing[key]
          ? sessionsWithOutgoing
          : {
              ...sessionsWithOutgoing,
              [key]: createDefaultTabSession(input.projectId, input.artifactId),
            },
      },
      evictedTabKey: null,
      blockedByDirtyLimit: false,
    };
  }

  const newTab: StudioTabDescriptor = {
    key,
    projectId: input.projectId,
    artifactId: input.artifactId,
    title: input.title?.trim() || input.artifactId,
    kind: normalizeArtifactKind(input.kind),
    openedAt: now,
    lastFocusedAt: now,
  };

  if (state.tabs.length < MAX_OPEN_TABS) {
    return {
      state: {
        tabs: [...state.tabs, newTab],
        activeTab: key,
        sessions: {
          ...sessionsWithOutgoing,
          [key]:
            sessionsWithOutgoing[key] ??
            createDefaultTabSession(input.projectId, input.artifactId),
        },
      },
      evictedTabKey: null,
      blockedByDirtyLimit: false,
    };
  }

  const cleanInactive = state.tabs
    .filter(
      (tab) => tab.key !== state.activeTab && !isTabSessionDirty(sessionsWithOutgoing[tab.key]),
    )
    .sort((a, b) => a.lastFocusedAt - b.lastFocusedAt || a.openedAt - b.openedAt);

  const victim = cleanInactive[0];
  if (!victim) {
    return {
      state: { ...state, sessions: sessionsWithOutgoing },
      evictedTabKey: null,
      blockedByDirtyLimit: true,
    };
  }

  const nextSessions = { ...sessionsWithOutgoing };
  delete nextSessions[victim.key];
  nextSessions[key] = createDefaultTabSession(input.projectId, input.artifactId);

  return {
    state: {
      tabs: [...state.tabs.filter((tab) => tab.key !== victim.key), newTab],
      activeTab: key,
      sessions: nextSessions,
    },
    evictedTabKey: victim.key,
    blockedByDirtyLimit: false,
  };
}

export function switchToTab(
  state: TabManagerState,
  target: ActiveTabSelection,
  outgoingSnapshot?: Partial<TabSessionState>,
  now: number = Date.now(),
): TabManagerState {
  if (state.activeTab === target && !outgoingSnapshot) {
    return state;
  }
  const nextSessions = snapshotOutgoingActiveSession(state, outgoingSnapshot);
  if (target === HOME_TAB_KEY) {
    return { ...state, activeTab: HOME_TAB_KEY, sessions: nextSessions };
  }
  if (!state.tabs.some((tab) => tab.key === target)) {
    return { ...state, sessions: nextSessions };
  }
  return {
    tabs: state.tabs.map((tab) =>
      tab.key === target ? { ...tab, lastFocusedAt: now } : tab,
    ),
    activeTab: target,
    sessions: nextSessions,
  };
}

export function closeArtifactTab(state: TabManagerState, keyToClose: TabKey): TabManagerState {
  const idx = state.tabs.findIndex((tab) => tab.key === keyToClose);
  if (idx < 0) return state;
  const nextTabs = state.tabs.filter((tab) => tab.key !== keyToClose);
  const nextSessions = { ...state.sessions };
  delete nextSessions[keyToClose];

  let nextActive: ActiveTabSelection = state.activeTab;
  if (state.activeTab === keyToClose) {
    const neighbor = nextTabs[idx] ?? nextTabs[idx - 1];
    nextActive = neighbor ? neighbor.key : HOME_TAB_KEY;
  }
  return { tabs: nextTabs, activeTab: nextActive, sessions: nextSessions };
}

export function updateTabSession(
  state: TabManagerState,
  key: TabKey,
  updater: (prev: TabSessionState) => TabSessionState,
): TabManagerState {
  const parsed = parseTabKey(key);
  // An async result from a closed tab must not recreate the discarded session.
  if (!parsed || !state.tabs.some(tab => tab.key === key)) return state;
  const base = state.sessions[key] ?? createDefaultTabSession(parsed.projectId, parsed.artifactId);
  return {
    ...state,
    sessions: { ...state.sessions, [key]: updater(base) },
  };
}

export function updateSessionDetail(
  session: TabSessionState,
  update: TabSessionState['detail'] | ((previous: TabSessionState['detail']) => TabSessionState['detail']),
): TabSessionState {
  const detail = typeof update === 'function' ? update(session.detail) : update;
  if (detail && detail.meta.id !== session.artifactId) return session;
  return { ...session, detail };
}

export function applyBackgroundHtmlSave(
  session: TabSessionState,
  meta: PolymorphicArtifactMeta,
  html: string,
  history = session.history,
): TabSessionState {
  return {
    ...session,
    detail: session.detail ? { ...session.detail, html, meta } : null,
    workingHtml: html,
    lastSyncedHtml: html,
    lastSyncedUpdatedAt: meta.updatedAt,
    history,
  };
}

export function applyExternalUpdateToTabSession(
  existing: TabSessionState | undefined,
  projectId: string,
  artifactId: string,
  remoteDetail: PolymorphicArtifactDetail,
  update?: ArtifactUpdate,
): TabSessionState {
  const base = existing ?? createDefaultTabSession(projectId, artifactId, remoteDetail);
  if (!isHtmlCanvasKind(remoteDetail.meta.kind)) {
    return {
      ...base,
      detail: remoteDetail,
      workingHtml: remoteDetail.html,
      lastSyncedUpdatedAt: remoteDetail.meta.updatedAt,
      lastSyncedHtml: remoteDetail.html,
    };
  }

  // A local save can finish after the WS read began but before this tab
  // moved into the background. Do not restore that stale response.
  if (base.lastSyncedUpdatedAt && base.lastSyncedUpdatedAt > remoteDetail.meta.updatedAt) return base;

  const combinedOps = mergePendingStyleOps(
    base.unpersistedStyleOps,
    base.pendingStyleOps,
    { projectId, artifactId },
  );

  if (combinedOps.length > 0 && !remoteDetail.meta.locked) {
    const plan = rebaseStyleEditsOntoRemote({
      projectId,
      artifactId,
      localBaseUpdatedAt: base.lastSyncedUpdatedAt,
      localBaseHtml: base.lastSyncedHtml ?? base.workingHtml ?? '',
      remoteUpdatedAt: remoteDetail.meta.updatedAt,
      remoteHtml: remoteDetail.html,
      remoteLocked: remoteDetail.meta.locked,
      styleOps: combinedOps,
    });
    return {
      ...base,
      detail: { ...remoteDetail, html: plan.mergedHtml },
      workingHtml: plan.mergedHtml,
      lastSyncedUpdatedAt: remoteDetail.meta.updatedAt,
      lastSyncedHtml: remoteDetail.html,
      history: rebaseHistoryAfterExternalUpdate(remoteDetail.html, plan.mergedHtml),
      pendingStyleOps: [],
      unpersistedStyleOps: combinedOps,
      hasUnsavedEdits: plan.mergedHtml !== remoteDetail.html,
    };
  }

  return {
    ...base,
    detail: remoteDetail,
    workingHtml: remoteDetail.html,
    lastSyncedUpdatedAt: remoteDetail.meta.updatedAt,
    lastSyncedHtml: remoteDetail.html,
    history: historyAfterCanvasUpdate(
      base.history,
      base.lastSyncedUpdatedAt && base.lastSyncedHtml != null
        ? { updatedAt: base.lastSyncedUpdatedAt, html: base.lastSyncedHtml }
        : null,
      remoteDetail,
      update,
    ).history,
    pendingStyleOps: [],
    unpersistedStyleOps: [],
    hasUnsavedEdits: false,
  };
}

export function reconcileTabsWithProjects(
  state: TabManagerState,
  projects: ProjectManifest[],
): TabManagerState {
  if (projects.length === 0) {
    return state.tabs.length === 0 && state.activeTab === HOME_TAB_KEY
      ? state
      : createInitialTabManagerState();
  }
  const projectMap = new Map<string, ProjectManifest>(projects.map((p) => [p.id, p]));
  const nextTabs: StudioTabDescriptor[] = [];
  const validKeys = new Set<string>();
  let changed = false;

  for (const tab of state.tabs) {
    const proj = projectMap.get(tab.projectId);
    const meta = proj?.artifacts.find((a) => a.id === tab.artifactId) as
      | PolymorphicArtifactMeta
      | undefined;
    if (!proj || !meta || meta.archived) {
      changed = true;
      continue;
    }
    const nextKind = normalizeArtifactKind(meta.kind);
    if (tab.title !== meta.title || tab.kind !== nextKind) {
      changed = true;
      nextTabs.push({ ...tab, title: meta.title, kind: nextKind });
    } else {
      nextTabs.push(tab);
    }
    validKeys.add(tab.key);
  }
  if (!changed) return state;

  const nextSessions: Record<string, TabSessionState> = {};
  for (const [k, session] of Object.entries(state.sessions)) {
    if (validKeys.has(k)) nextSessions[k] = session;
  }
  let nextActive = state.activeTab;
  if (nextActive !== HOME_TAB_KEY && !validKeys.has(nextActive)) {
    nextActive = nextTabs[nextTabs.length - 1]?.key ?? HOME_TAB_KEY;
  }
  return { tabs: nextTabs, activeTab: nextActive, sessions: nextSessions };
}

export function migrateMovedArtifactTab(
  state: TabManagerState,
  sourceKey: TabKey,
  targetProjectId: string,
  movedMeta: PolymorphicArtifactMeta,
): TabManagerState {
  const newKey = makeTabKey(targetProjectId, movedMeta.id);
  if (!state.tabs.some((tab) => tab.key === sourceKey)) return state;
  const nextTabs = state.tabs.map((tab) =>
    tab.key === sourceKey
      ? {
          ...tab,
          key: newKey,
          projectId: targetProjectId,
          artifactId: movedMeta.id,
          title: movedMeta.title,
          kind: normalizeArtifactKind(movedMeta.kind),
        }
      : tab,
  );
  const nextSessions = { ...state.sessions };
  const oldSession = nextSessions[sourceKey];
  delete nextSessions[sourceKey];
  if (oldSession) {
    nextSessions[newKey] = {
      ...oldSession,
      key: newKey,
      projectId: targetProjectId,
      artifactId: movedMeta.id,
      detail: oldSession.detail ? { ...oldSession.detail, meta: movedMeta } : null,
    };
  }
  return {
    tabs: nextTabs,
    activeTab: state.activeTab === sourceKey ? newKey : state.activeTab,
    sessions: nextSessions,
  };
}

export function buildStudioContextForTabState(input: {
  activeTab: ActiveTabSelection;
  sessions: Record<string, TabSessionState>;
  isFullWindow?: boolean;
  fullWindowFrameId?: string | null;
  activeFocusedFrameId?: string | null;
  locale: SupportedLocale;
}): SetStudioContextInput {
  const parsed = parseTabKey(input.activeTab);
  if (!parsed) {
    return { view: 'home', projectId: null, artifactId: null, frameId: null, locale: input.locale };
  }
  if (input.isFullWindow) {
    return {
      view: 'full-window',
      projectId: parsed.projectId,
      artifactId: parsed.artifactId,
      frameId: input.fullWindowFrameId ?? null,
      locale: input.locale,
    };
  }
  const frameId =
    input.activeFocusedFrameId !== undefined
      ? input.activeFocusedFrameId
      : (input.sessions[input.activeTab]?.focusedFrameId ?? null);
  return {
    view: 'canvas',
    projectId: parsed.projectId,
    artifactId: parsed.artifactId,
    frameId,
    locale: input.locale,
  };
}

export function serializeTabsForStorage(state: TabManagerState): string {
  return JSON.stringify({ version: 1, activeTab: state.activeTab, tabs: state.tabs });
}

export function deserializeTabsFromStorage(raw: string | null): TabManagerState {
  if (!raw) return createInitialTabManagerState();
  try {
    const parsed = JSON.parse(raw) as { activeTab?: unknown; tabs?: unknown };
    if (!Array.isArray(parsed.tabs)) return createInitialTabManagerState();
    const seen = new Set<string>();
    const tabs: StudioTabDescriptor[] = [];
    for (const item of parsed.tabs) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const projectId = typeof rec.projectId === 'string' ? rec.projectId.trim() : '';
      const artifactId = typeof rec.artifactId === 'string' ? rec.artifactId.trim() : '';
      if (!projectId || !artifactId) continue;
      const key = makeTabKey(projectId, artifactId);
      if (seen.has(key) || tabs.length >= MAX_OPEN_TABS) continue;
      seen.add(key);
      tabs.push({
        key,
        projectId,
        artifactId,
        title: typeof rec.title === 'string' && rec.title.trim() ? rec.title : artifactId,
        kind: normalizeArtifactKind(typeof rec.kind === 'string' ? rec.kind : undefined),
        openedAt: typeof rec.openedAt === 'number' ? rec.openedAt : Date.now(),
        lastFocusedAt: typeof rec.lastFocusedAt === 'number' ? rec.lastFocusedAt : Date.now(),
      });
    }
    const rawActive = typeof parsed.activeTab === 'string' ? parsed.activeTab : HOME_TAB_KEY;
    const activeTab: ActiveTabSelection =
      rawActive === HOME_TAB_KEY
        ? HOME_TAB_KEY
        : seen.has(rawActive)
          ? (rawActive as TabKey)
          : HOME_TAB_KEY;
    return { tabs, activeTab, sessions: {} };
  } catch {
    return createInitialTabManagerState();
  }
}
