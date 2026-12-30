import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ProjectManifest } from '@antielement/shared';
import type { ArtifactUpdate } from '../lib/artifactHistory';
import {
  normalizeArtifactKind,
  type PolymorphicArtifactDetail,
  type PolymorphicArtifactMeta,
} from '../workbenches/types';
import {
  applyExternalUpdateToTabSession,
  closeArtifactTab,
  createInitialTabManagerState,
  deserializeTabsFromStorage,
  isTabSessionDirty,
  makeTabKey,
  migrateMovedArtifactTab,
  openOrFocusArtifactTab,
  reconcileTabsWithProjects,
  serializeTabsForStorage,
  switchToTab,
  TABS_STORAGE_KEY,
  updateTabSession,
  updateSessionDetail,
  HOME_TAB_KEY,
  type ActiveTabSelection,
  type OpenOrFocusTabInput,
  type OpenOrFocusTabResult,
  type TabKey,
  type TabManagerState,
  type TabSessionState,
} from './tabStateEngine';

export * from './tabStateEngine';

export function useTabManager() {
  const [tabState, setTabState] = useState<TabManagerState>(() => {
    try {
      return deserializeTabsFromStorage(window.localStorage.getItem(TABS_STORAGE_KEY));
    } catch {
      return createInitialTabManagerState();
    }
  });

  const tabStateRef = useRef(tabState);
  tabStateRef.current = tabState;

  useEffect(() => {
    try {
      window.localStorage.setItem(TABS_STORAGE_KEY, serializeTabsForStorage(tabState));
    } catch {
      // Ignore storage quota errors in restricted environments.
    }
  }, [tabState.activeTab, tabState.tabs]);

  const dirtyTabKeys = useMemo(() => {
    const out = new Set<TabKey>();
    for (const tab of tabState.tabs) {
      if (isTabSessionDirty(tabState.sessions[tab.key])) {
        out.add(tab.key);
      }
    }
    return out;
  }, [tabState.tabs, tabState.sessions]);

  const openOrFocus = useCallback((input: OpenOrFocusTabInput): OpenOrFocusTabResult => {
    const res = openOrFocusArtifactTab(tabStateRef.current, input);
    if (!res.blockedByDirtyLimit) {
      tabStateRef.current = res.state;
      setTabState(res.state);
    }
    return res;
  }, []);

  const activateTab = useCallback(
    (target: ActiveTabSelection, outgoingSnapshot?: Partial<TabSessionState>) => {
      setTabState((prev) => {
        const next = switchToTab(prev, target, outgoingSnapshot);
        tabStateRef.current = next;
        return next;
      });
    },
    [],
  );

  const closeTab = useCallback((key: TabKey) => {
    setTabState((prev) => {
      const next = closeArtifactTab(prev, key);
      tabStateRef.current = next;
      return next;
    });
  }, []);

  const patchSession = useCallback(
    (key: TabKey, updater: (prev: TabSessionState) => TabSessionState) => {
      setTabState((prev) => {
        const next = updateTabSession(prev, key, updater);
        tabStateRef.current = next;
        return next;
      });
    },
    [],
  );

  // Capture the originating tab at render time. A late save always writes back
  // to that session, even if the user is now looking at another project.
  const activeKey = tabState.activeTab;
  const setArtifactDetail = useCallback((update: Parameters<typeof updateSessionDetail>[1]) => {
    if (activeKey !== HOME_TAB_KEY) patchSession(activeKey, s => updateSessionDetail(s, update));
  }, [activeKey, patchSession]);

  const applyBackgroundUpdate = useCallback(
    (projectId: string, artifactId: string, remoteDetail: PolymorphicArtifactDetail, update?: ArtifactUpdate) => {
      const key = makeTabKey(projectId, artifactId);
      setTabState((prev) => {
        if (!prev.tabs.some((tab) => tab.key === key)) {
          return prev;
        }
        const nextSession = applyExternalUpdateToTabSession(
          prev.sessions[key],
          projectId,
          artifactId,
          remoteDetail,
          update,
        );
        if (nextSession === prev.sessions[key]) return prev;
        const next: TabManagerState = {
          tabs: prev.tabs.map((tab) =>
            tab.key === key
              ? {
                  ...tab,
                  title: remoteDetail.meta.title,
                  kind: normalizeArtifactKind(remoteDetail.meta.kind),
                }
              : tab,
          ),
          activeTab: prev.activeTab,
          sessions: {
            ...prev.sessions,
            [key]: nextSession,
          },
        };
        tabStateRef.current = next;
        return next;
      });
    },
    [],
  );

  const syncWithProjects = useCallback((projects: ProjectManifest[]) => {
    setTabState((prev) => {
      const next = reconcileTabsWithProjects(prev, projects);
      tabStateRef.current = next;
      return next;
    });
  }, []);

  const migrateMovedTab = useCallback(
    (sourceKey: TabKey, targetProjectId: string, movedMeta: PolymorphicArtifactMeta) => {
      setTabState((prev) => {
        const next = migrateMovedArtifactTab(prev, sourceKey, targetProjectId, movedMeta);
        tabStateRef.current = next;
        return next;
      });
    },
    [],
  );

  return {
    tabState,
    artifactDetail: tabState.sessions[activeKey]?.detail ?? null,
    setArtifactDetail,
    tabStateRef,
    dirtyTabKeys,
    openOrFocus,
    activateTab,
    closeTab,
    patchSession,
    applyBackgroundUpdate,
    syncWithProjects,
    migrateMovedTab,
  };
}
