import {
  isDesignSystemArtifactLocked,
  isProjectDesignSystemLocked,
  replaceEditModeDefaults,
} from '@antielement/shared';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '@iconify/react';
import type {
  AgentActivityState,
  AiHostId,
  AiHostsIntegrationStatus,
  AppUpdateState,
  ArchiveArtifactResult,
  ArtifactDesignSystemResponse,
  ArtifactDetail,
  ArtifactLocks,
  ArtifactMeta,
  CommentAnchor,
  CommentItem,
  DaemonDiagnostics,
  DaemonInfo,
  DaemonWsEvent,
  DesignSystemDocEntry,
  DesignSystemFileEntry,
  DesignSystemTokenPatch,
  DesktopStatusSnapshot,
  DownloadableVendorLibId,
  ExportFormat,
  ExportProgressEvent,
  ImportArtifactInput,
  ProjectManifest,
  TweakSchemaMap,
  WorkspaceFontEntry,
} from '@antielement/shared';
import { connectDaemonWs, createDaemonClient, type DaemonClient } from './api/daemonClient';
import { createStarterMotionArtifact } from './api/motionBootstrap';
import {
  buildBundledBuiltinFontFaceCss,
  buildEmbeddedBuiltinFontAssetsForHtml,
  getBuiltinCdnStylesheetUrlsForSources,
  mergeStylesheetUrls,
  syncDocumentBuiltinFonts,
} from './lib/builtinFontsRuntime';
import { AiHostsSetupDialog } from './components/AiHostsSetupDialog';
import { BrowserCaptureDialog } from './components/BrowserCaptureDialog';
import {
  ArtifactViewport,
  type CanvasContextAction,
  type CanvasContextMenuState,
  type CanvasFrameInfo,
  type CanvasShortcutAction,
  type CanvasToolMode,
  type CanvasViewMode,
  type SingleFitMode,
  type StudioTheme,
} from './components/ArtifactViewport';
import { ChangelogDialog } from './components/ChangelogDialog';
import {
  DesignSystemDocViewer,
  type ActiveDesignSystemDoc,
} from './components/DesignSystemDocViewer';
import { DesignSystemSidebar } from './components/DesignSystemSidebar';
import { ErrorDialog } from './components/ErrorDialog';
import { FullWindowView, type FullWindowFitMode } from './components/FullWindowView';
import { HomeView } from './components/HomeView';
import { ImportDialog } from './components/ImportDialog';
import { NotesDrawer } from './components/NotesDrawer';
import {
  PropertiesDrawer,
  type PropertiesDrawerTab,
  type SaveState,
} from './components/PropertiesDrawer';
import { Button } from './components/ui/button';
import { HomeSkeleton } from './components/ui/skeleton';
import { TooltipProvider } from './components/ui/tooltip';
import { clearHomeThumbnailMemoryCaches } from './home/HtmlCanvasThumbnail';
import { getDefaultStarterTitle } from './home/homeGrouping';
import { useI18n } from './i18n';
import { StudioTabBar } from './shell/StudioTabBar';
import { WorkbenchHeader } from './shell/WorkbenchHeader';
import {
  applyBackgroundHtmlSave,
  buildStudioContextForTabState,
  HOME_TAB_KEY,
  makeTabKey,
  parseTabKey,
  useTabManager,
  type TabKey,
  type TabSessionState,
} from './shell/useTabManager';
import { useWorkbenchController, type HtmlMutationOptions } from './shell/useWorkbenchController';
import { getWorkbenchComponent } from './workbenches/registry';
import {
  createStarterTypedPayload,
  isCustomWorkbenchKind,
  isHtmlCanvasKind,
  isMotionArtifactKind,
  isTypedArtifactKind,
  normalizeArtifactKind,
  type ExtendedArtifactKind,
  type LinkedAssetsBundle,
  type PolymorphicArtifactDetail,
  type PolymorphicArtifactLocks,
  type PolymorphicArtifactMeta,
} from './workbenches/types';
import {
  createEmptyHistory,
  historyAfterCanvasUpdate,
  joinCanvasUpdates,
  type ArtifactUpdate,
  popRedo,
  popUndo,
  pushHistory,
  rebaseHistoryAfterExternalUpdate,
  type ArtifactHistoryState,
} from './lib/artifactHistory';
import {
  deleteElementInHtml,
  deleteFrameInHtml,
  duplicateElementInHtml,
  duplicateFrameInHtml,
  extractElementOuterHtml,
  extractFrameBlock,
  moveElementInHtml,
  moveFrameInHtml,
  pasteElementInHtml,
  pasteFrameBlockInHtml,
  wrapElementInHtml,
  wrapFrameContentsInHtml,
  type CopiedFramePayload,
} from './lib/artifactDomOps';
import {
  decideArtifactActionOnClientOrSelectionChange,
  makeArtifactKey,
  mergePendingStyleOps,
  persistStyleEditsSafely,
  type PendingStyleOp,
} from './lib/daemonReconnect';
import { sanitizeErrorForUser, type UserFacingError } from './lib/errorSanitizer';
import { buildArtifactExportPayload } from './lib/artifactExportBuilder';
import { buildFullWindowHtml } from './lib/singleCanvasRuntime';
import {
  useArtifactTweaksController,
  useResolvedVendorScripts,
} from './lib/useArtifactTweaksController';
import {
  inlineVendorScriptsForStandaloneHtml,
  invalidateVendorScriptCache,
  resolveVendorScriptsForHtml,
} from './lib/vendorScriptCache';
import {
  STARTER_ARTIFACT_HTML,
  STARTER_DESIGN_MD,
  STARTER_DESIGN_SYSTEM_HTML,
} from './lib/starterTemplate';
import {
  computeSwapFillAndStrokePatch,
  computeToggleFlipPatch,
  extractCopyableStyleProperties,
  upsertStyleOverrideInArtifactHtml,
  type ComputedElementStyles,
  type SelectedElementInfo,
} from './lib/styleOverrides';
import {
  buildEmbeddedWorkspaceFontAssets,
  buildWorkspaceFontAssets,
  syncDocumentWorkspaceFonts,
} from './lib/workspaceFonts';

function safeReplaceHtmlEditMode(
  html: string,
  values: Record<string, unknown>,
): string {
  try {
    return replaceEditModeDefaults(html, values).html;
  } catch {
    return html;
  }
}

type CopiedCanvasItem =
  | { kind: 'frame'; payload: CopiedFramePayload }
  | { kind: 'element'; html: string };

interface SelectedFrameContainerState {
  frameId: string;
  frameTitle: string;
  isLocked: boolean;
  styles?: ComputedElementStyles;
}

type StudioViewMode = 'home' | 'canvas' | 'full-window';
type DialogErrorState = UserFacingError & {
  onRetry?: () => void;
  retryLabel?: string;
};

function slugifyId(input: string): string {
  return (
    input
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '') || `item-${Date.now()}`
  );
}

export const App: React.FC = () => {
  const studioTheme: StudioTheme = 'light';
  const { locale, t } = useI18n();
  const localeRef = useRef(locale);
  localeRef.current = locale;

  const [isFullWindow, setIsFullWindow] = useState(false);
  const {
    tabState,
    artifactDetail,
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
  } = useTabManager();

  const activeParsedTab = useMemo(
    () => parseTabKey(tabState.activeTab),
    [tabState.activeTab],
  );
  const selectedProjectId = activeParsedTab?.projectId ?? null;
  const selectedArtifactId = activeParsedTab?.artifactId ?? null;
  const viewMode: StudioViewMode =
    tabState.activeTab === HOME_TAB_KEY
      ? 'home'
      : isFullWindow
        ? 'full-window'
        : 'canvas';

  const [statusLoading, setStatusLoading] = useState(true);
  const [statusError, setStatusError] = useState<UserFacingError | null>(null);
  const [daemonInfo, setDaemonInfo] = useState<DaemonInfo | null>(null);
  const [wsConnected, setWsConnected] = useState(false);

  const [projects, setProjects] = useState<ProjectManifest[]>([]);
  const [artifactLoading, setArtifactLoading] = useState(false);
  const [bundle, setLinkedAssets] = useState<LinkedAssetsBundle | null>(null);
  const linkedAssets = bundle?.projectId === selectedProjectId && bundle?.artifactId === selectedArtifactId
    ? bundle : null;

  const [toolMode, setToolMode] = useState<CanvasToolMode>('interact');
  const [zoom, setZoom] = useState(1);
  const [focusedFrameId, setFocusedFrameId] = useState<string | null>(null);
  const [canvasViewMode, setCanvasViewMode] = useState<CanvasViewMode>('overview');
  const [singleFitMode, setSingleFitMode] = useState<SingleFitMode>('fill');
  const [playingFrameId, setPlayingFrameId] = useState<string | null>(null);
  const [frames, setFrames] = useState<CanvasFrameInfo[]>([]);
  const [notesOpen, setNotesOpen] = useState(false);
  const [showOpenComments, setShowOpenComments] = useState(true);
  const [showResolvedComments, setShowResolvedComments] = useState(false);
  const [propertiesOpen, setPropertiesOpen] = useState(false);
  const [selectedElement, setSelectedElement] = useState<SelectedElementInfo | null>(null);
  const [selectedFrameContainer, setSelectedFrameContainer] =
    useState<SelectedFrameContainerState | null>(null);
  const [copiedCanvasItem, setCopiedCanvasItem] = useState<CopiedCanvasItem | null>(null);
  const [copiedProperties, setCopiedProperties] = useState<Record<string, string> | null>(null);
  const [copyingPng, setCopyingPng] = useState(false);
  const copyingPngRef = useRef(false);
  const handleCanvasShortcutRef = useRef<(action: CanvasShortcutAction) => void>(() => {});
  const historyRef = useRef<ArtifactHistoryState>(createEmptyHistory());
  const [historyCounts, setHistoryCounts] = useState<{ undo: number; redo: number }>({
    undo: 0,
    redo: 0,
  });
  const styleUndoBaselineRef = useRef<string | null>(null);
  const historyBusyRef = useRef(false);
  const lastHistoryTriggerRef = useRef(0);
  const handleHistoryActionRef = useRef<(action: 'undo' | 'redo') => void>(() => {});
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [highlightedCommentId, setHighlightedCommentId] = useState<string | null>(null);

  const [workspaceFonts, setWorkspaceFonts] = useState<WorkspaceFontEntry[]>([]);
  const [systemFonts, setSystemFonts] = useState<string[]>([]);
  const [pageFonts, setPageFonts] = useState<string[]>([]);
  const [fontsLoading, setFontsLoading] = useState(false);

  const [dsSidebarOpen, setDsSidebarOpen] = useState(true);
  const [dsState, setDsState] = useState<ArtifactDesignSystemResponse | null>(null);
  const [dsLoading, setDsLoading] = useState(false);
  const [activeDsDoc, setActiveDsDoc] = useState<ActiveDesignSystemDoc | null>(null);

  const [fullWindowFrame, setFullWindowFrame] = useState<{
    frameId: string | null;
    title: string;
    width: number;
    height: number;
  }>({ frameId: null, title: '', width: 1440, height: 900 });
  const [fullWindowFit, setFullWindowFit] = useState<FullWindowFitMode>('fit');

  const [importOpen, setImportOpen] = useState(false);
  const [droppedImportFile, setDroppedImportFile] = useState<File | null>(null);
  const [captureOpen, setCaptureOpen] = useState(false);

  const [hostsStatus, setHostsStatus] = useState<AiHostsIntegrationStatus | null>(null);
  const [daemonDiagnostics, setDaemonDiagnostics] = useState<DaemonDiagnostics | null>(null);
  const [agentActivity, setAgentActivity] = useState<AgentActivityState | null>(null);
  const [dismissedActivityKey, setDismissedActivityKey] = useState<string | null>(null);
  const [setupOpen, setSetupOpen] = useState(false);
  const [changelogOpen, setChangelogOpen] = useState(false);
  const [updateState, setUpdateState] = useState<AppUpdateState | null>(null);
  const [setupChecking, setSetupChecking] = useState(false);
  const [setupCheckError, setSetupCheckError] = useState<string | null>(null);
  const [installingHost, setInstallingHost] = useState<AiHostId | null>(null);
  const [uninstallingHost, setUninstallingHost] = useState<AiHostId | null>(null);
  const [restartingDaemon, setRestartingDaemon] = useState(false);
  const [installNotice, setInstallNotice] = useState<string | null>(null);
  const autoOpenedSetupRef = useRef(false);
  const failoverInFlightRef = useRef(false);

  const [busyAction, setBusyAction] = useState(false);
  const [trustedWorkspaces, setTrustedWorkspaces] = useState<string[]>([]);
  const [deniedWorkspaces, setDeniedWorkspaces] = useState<string[]>([]);
  const [dialogError, setDialogError] = useState<DialogErrorState | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState<ExportProgressEvent | null>(null);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [canvasNotice, setCanvasNotice] = useState<string | null>(null);
  const canvasNoticeTimerRef = useRef<number | null>(null);

  const showCanvasNotice = useCallback((message: string) => {
    setCanvasNotice(message);
    if (canvasNoticeTimerRef.current !== null) {
      window.clearTimeout(canvasNoticeTimerRef.current);
    }
    canvasNoticeTimerRef.current = window.setTimeout(() => {
      canvasNoticeTimerRef.current = null;
      setCanvasNotice((prev) => (prev === message ? null : prev));
    }, 2600);
  }, []);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const fullWindowIframeRef = useRef<HTMLIFrameElement | null>(null);
  const [vendorRefreshNonce, setVendorRefreshNonce] = useState(0);
  const [preferredDrawerTab, setPreferredDrawerTab] = useState<{
    tab: PropertiesDrawerTab;
    seq: number;
  }>({ tab: 'element', seq: 0 });
  const flushPendingTweaksRef = useRef<(() => Promise<void>) | null>(null);
  const hasPendingTweaksRef = useRef<() => boolean>(() => false);
  const latestHtmlRef = useRef<{ projectId: string; artifactId: string; html: string } | null>(null);
  const viewModeRef = useRef<StudioViewMode>(viewMode);
  const selectedProjectIdRef = useRef<string | null>(selectedProjectId);
  const selectedArtifactIdRef = useRef<string | null>(selectedArtifactId);
  const pendingOpenFrameRef = useRef<{
    projectId: string;
    artifactId: string;
    frameId: string;
  } | null>(null);
  const pendingStyleOpsRef = useRef<Map<string, PendingStyleOp>>(new Map());
  const unpersistedStyleOpsRef = useRef<Map<string, PendingStyleOp>>(new Map());
  const styleEditSeqRef = useRef(0);
  const saveTimerRef = useRef<number | null>(null);
  const loadedArtifactKeyRef = useRef<string | null>(null);
  const hasUnsavedStyleEditsRef = useRef(false);
  const persistSeqRef = useRef(0);
  const lastSyncedDiskRef = useRef<{
    projectId: string;
    artifactId: string;
    updatedAt: string;
    html: string;
  } | null>(null);
  const persistLatestHtmlRef = useRef<
    ((opts?: { rebaseFromServer?: boolean }) => Promise<void>) | null
  >(null);
  const lastSelfSavedRef = useRef<{
    projectId: string;
    artifactId: string;
    updatedAt: string;
  } | null>(null);
  const selfMutationIdsRef = useRef<Set<string>>(new Set());

  const registerSelfMutation = useCallback((id: string) => {
    selfMutationIdsRef.current.add(id);
    window.setTimeout(() => {
      selfMutationIdsRef.current.delete(id);
    }, 30_000);
  }, []);

  const beginSelfMutation = useCallback((): string => {
    const id =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `mut-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    registerSelfMutation(id);
    return id;
  }, [registerSelfMutation]);

  const client: DaemonClient | null = useMemo(
    () => (daemonInfo ? createDaemonClient(daemonInfo) : null),
    [daemonInfo],
  );
  const clientRef = useRef<DaemonClient | null>(client);
  clientRef.current = client;

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', 'light');
  }, []);

  useEffect(() => {
    let mounted = true;
    const applyWindowState = (state?: {
      isFullScreen?: boolean;
      cornerStyle?: 'macos-tahoe' | 'macos-legacy' | 'default';
    }) => {
      if (state?.cornerStyle) {
        document.documentElement.setAttribute('data-corner-style', state.cornerStyle);
      }
      if (state?.isFullScreen) {
        document.documentElement.setAttribute('data-fullscreen', 'true');
      } else {
        document.documentElement.removeAttribute('data-fullscreen');
      }
    };
    void window.antielement
      ?.getWindowState?.()
      .then((state) => {
        if (mounted) applyWindowState(state);
      })
      .catch(() => {});
    const unsub = window.antielement?.onWindowState?.((state) => {
      if (mounted) applyWindowState(state);
    });
    return () => {
      mounted = false;
      unsub?.();
    };
  }, []);

  useEffect(() => {
    viewModeRef.current = viewMode;
  }, [viewMode]);

  useEffect(() => {
    selectedProjectIdRef.current = selectedProjectId;
  }, [selectedProjectId]);

  useEffect(() => {
    selectedArtifactIdRef.current = selectedArtifactId;
  }, [selectedArtifactId]);

  const sendCanvasCommand = useCallback((cmd: Record<string, unknown>) => {
    iframeRef.current?.contentWindow?.postMessage({ type: '__studio_canvas_cmd', ...cmd }, '*');
  }, []);

  const applyLiveTweaksToFrames = useCallback((edits: Record<string, unknown>) => {
    iframeRef.current?.contentWindow?.postMessage({ type: '__studio_apply_tweaks', edits }, '*');
    fullWindowIframeRef.current?.contentWindow?.postMessage(
      { type: '__studio_apply_tweaks', edits },
      '*',
    );
  }, []);

  const { vendorScripts: activeVendorScripts, vendorScriptsReady } = useResolvedVendorScripts({
    daemonBaseUrl: client?.baseUrl,
    daemonSessionToken: client?.sessionToken,
    html: artifactDetail?.html ?? '',
    enabled: Boolean(artifactDetail && isHtmlCanvasKind(artifactDetail.meta.kind)),
    refreshNonce: vendorRefreshNonce,
  });

  const tweaksController = useArtifactTweaksController({
    client,
    projectId: selectedProjectId,
    artifactId: selectedArtifactId,
    artifactDetail,
    artifactLocked: Boolean(artifactDetail?.meta.locked),
    beginSelfMutation,
    onApplyLiveTweaks: applyLiveTweaksToFrames,
    formatSaveError: (err) => sanitizeErrorForUser(err, 'save', localeRef.current).message,
    onPersistedTweakResult: ({ projectId, artifactId }, res) => {
      lastSelfSavedRef.current = { projectId, artifactId, updatedAt: res.updatedAt };
      if (
        latestHtmlRef.current?.projectId === projectId &&
        latestHtmlRef.current?.artifactId === artifactId
      ) {
        latestHtmlRef.current = {
          projectId,
          artifactId,
          html: safeReplaceHtmlEditMode(latestHtmlRef.current.html, res.merged),
        };
      }
      if (
        lastSyncedDiskRef.current?.projectId === projectId &&
        lastSyncedDiskRef.current?.artifactId === artifactId
      ) {
        lastSyncedDiskRef.current = {
          projectId,
          artifactId,
          updatedAt: res.updatedAt,
          html: safeReplaceHtmlEditMode(lastSyncedDiskRef.current.html, res.merged),
        };
      }
      const key = makeTabKey(projectId, artifactId);
      patchSession(key, (s) => {
        if (!s.detail) return s;
        const nextWorking = safeReplaceHtmlEditMode(
          s.workingHtml ?? s.detail.html,
          res.merged,
        );
        const isCurrentlyActive = tabStateRef.current.activeTab === key;
        return {
          ...s,
          workingHtml: nextWorking,
          lastSyncedHtml: nextWorking,
          lastSyncedUpdatedAt: res.updatedAt,
          detail: {
            ...s.detail,
            meta: { ...s.detail.meta, updatedAt: res.updatedAt },
            editModeDefaults: res.merged,
            tweakState: res.tweakState,
            ...(isCurrentlyActive ? {} : { html: nextWorking }),
          },
        };
      });
    },
  });
  flushPendingTweaksRef.current = tweaksController.flushPendingTweaks;
  hasPendingTweaksRef.current = tweaksController.hasPendingTweakChanges;

  const handleInstallVendorLib = useCallback(
    async (libId: DownloadableVendorLibId) => {
      if (!client || !selectedProjectId || !artifactDetail) return;
      const { lib } = await client.installVendorLib(libId, {
        projectId: selectedProjectId,
        artifactId: artifactDetail.meta.id,
      });
      invalidateVendorScriptCache(libId);
      clearHomeThumbnailMemoryCaches();
      const key = makeTabKey(selectedProjectId, artifactDetail.meta.id);
      patchSession(key, (s) =>
        s.detail?.vendorLibs
          ? {
              ...s,
              detail: {
                ...s.detail,
                vendorLibs: s.detail.vendorLibs.map((v) => (v.id === lib.id ? lib : v)),
              },
            }
          : s,
      );
      setVendorRefreshNonce((n) => n + 1);
    },
    [client, selectedProjectId, artifactDetail, patchSession],
  );

  const refreshProjects = useCallback(
    async (c: DaemonClient) => {
      const list = await c.listProjects();
      setProjects(list);
      syncWithProjects(list);
    },
    [syncWithProjects],
  );

  const bootstrapConnection = useCallback(async () => {
    setStatusLoading(true);
    setStatusError(null);
    setDialogError(null);
    try {
      if (!window.antielement) {
        throw new Error('Electron preload bridge unavailable.');
      }
      const snap: DesktopStatusSnapshot = await window.antielement.ensureDaemon();
      if (snap.state !== 'connected' || !snap.daemonInfo) {
        throw new Error(snap.error || 'Local daemon did not become ready.');
      }
      setDaemonInfo(snap.daemonInfo);
      if (snap.diagnostics) {
        setDaemonDiagnostics(snap.diagnostics);
      }
      if (snap.hosts) {
        setHostsStatus(snap.hosts);
        const neitherHostInstalled =
          !snap.hosts.antigravity.pluginInstalled && !snap.hosts.codex.pluginInstalled;
        if (!autoOpenedSetupRef.current && neitherHostInstalled) {
          autoOpenedSetupRef.current = true;
          setSetupOpen(true);
        }
      }
      if (Array.isArray(snap.projects)) {
        setProjects(snap.projects);
        syncWithProjects(snap.projects);
      } else {
        const daemonClient = createDaemonClient(snap.daemonInfo);
        await refreshProjects(daemonClient);
      }
    } catch (err) {
      console.error('Studio startup connection error:', err);
      setDaemonInfo(null);
      setStatusError(sanitizeErrorForUser(err, 'startup', localeRef.current));
    } finally {
      setStatusLoading(false);
    }
  }, [refreshProjects]);

  const hostsRefreshInFlightRef = useRef(false);
  const lastHostsRefreshAtRef = useRef(0);

  const refreshHostsStatusSilent = useCallback(async (opts?: { force?: boolean }) => {
    if (!window.antielement?.getStatus || hostsRefreshInFlightRef.current) {
      return;
    }
    const now = Date.now();
    if (!opts?.force && now - lastHostsRefreshAtRef.current < 3000) {
      return;
    }
    hostsRefreshInFlightRef.current = true;
    lastHostsRefreshAtRef.current = now;
    try {
      const snap = await window.antielement.getStatus();
      if (snap.daemonInfo) {
        const nextInfo = snap.daemonInfo;
        setDaemonInfo((prev) =>
          prev &&
          prev.host === nextInfo.host &&
          prev.port === nextInfo.port &&
          prev.pid === nextInfo.pid &&
          prev.sessionToken === nextInfo.sessionToken &&
          (prev.instanceId ?? '') === (nextInfo.instanceId ?? '')
            ? prev
            : nextInfo,
        );
      }
      if (snap.diagnostics) {
        setDaemonDiagnostics(snap.diagnostics);
      }
      if (snap.hosts) {
        setHostsStatus(snap.hosts);
      }
    } catch {
      // Silent background verification — keep current UI state on transient failures.
    } finally {
      hostsRefreshInFlightRef.current = false;
    }
  }, []);

  const handleDaemonFailover = useCallback(async () => {
    if (!window.antielement?.ensureDaemon || failoverInFlightRef.current) {
      return;
    }
    failoverInFlightRef.current = true;
    try {
      const snap = await window.antielement.ensureDaemon();
      if (snap.state === 'connected' && snap.daemonInfo) {
        const nextInfo = snap.daemonInfo;
        setDaemonInfo((prev) =>
          prev &&
          prev.host === nextInfo.host &&
          prev.port === nextInfo.port &&
          prev.pid === nextInfo.pid &&
          (prev.instanceId ?? '') === (nextInfo.instanceId ?? '')
            ? prev
            : nextInfo,
        );
        if (snap.diagnostics) {
          setDaemonDiagnostics(snap.diagnostics);
        }
        if (snap.hosts) {
          setHostsStatus(snap.hosts);
        }
        if (Array.isArray(snap.projects)) {
          setProjects(snap.projects);
        }
      }
    } catch {
      // Failover retries again on subsequent WS close events.
    } finally {
      window.setTimeout(() => {
        failoverInFlightRef.current = false;
      }, 1200);
    }
  }, []);

  const handleRestartDaemon = useCallback(async () => {
    if (!window.antielement?.restartDaemon || restartingDaemon) {
      return;
    }
    setRestartingDaemon(true);
    setSetupCheckError(null);
    setInstallNotice(null);
    try {
      const snap = await window.antielement.restartDaemon();
      if (snap.diagnostics) {
        setDaemonDiagnostics(snap.diagnostics);
      }
      if (snap.hosts) {
        setHostsStatus(snap.hosts);
      }
      if (snap.daemonInfo) {
        const nextInfo = snap.daemonInfo;
        setDaemonInfo((prev) =>
          prev &&
          prev.host === nextInfo.host &&
          prev.port === nextInfo.port &&
          prev.pid === nextInfo.pid &&
          (prev.instanceId ?? '') === (nextInfo.instanceId ?? '')
            ? prev
            : nextInfo,
        );
      }
      if (Array.isArray(snap.projects)) {
        setProjects(snap.projects);
      }
      const sameInstanceAfterRestart =
        Boolean(daemonInfo) &&
        Boolean(snap.daemonInfo) &&
        daemonInfo!.pid === snap.daemonInfo!.pid &&
        (daemonInfo!.instanceId ?? '') === (snap.daemonInfo!.instanceId ?? '');
      if (
        snap.state !== 'connected' ||
        !snap.daemonInfo ||
        snap.restarted === false ||
        (snap.restarted !== true && sameInstanceAfterRestart)
      ) {
        setSetupCheckError(
          sanitizeErrorForUser(
            snap.error ?? 'Could not stop the existing local service to restart it.',
            'setup',
            localeRef.current,
          ).message,
        );
        return;
      }
      setInstallNotice(
        t('canvas.daemonRestartedNotice', {
          port: snap.daemonInfo.port,
          pid: snap.daemonInfo.pid,
        }),
      );
    } catch (err) {
      console.error('Daemon restart error:', err);
      setSetupCheckError(sanitizeErrorForUser(err, 'setup', localeRef.current).message);
    } finally {
      setRestartingDaemon(false);
    }
  }, [restartingDaemon, daemonInfo, t]);

  const handleRecheckHosts = useCallback(async () => {
    if (!window.antielement || setupChecking) {
      return;
    }
    setSetupChecking(true);
    setSetupCheckError(null);
    try {
      const snap = await window.antielement.getStatus();
      if (snap.daemonInfo) {
        const nextInfo = snap.daemonInfo;
        setDaemonInfo((prev) =>
          prev &&
          prev.host === nextInfo.host &&
          prev.port === nextInfo.port &&
          prev.pid === nextInfo.pid &&
          prev.sessionToken === nextInfo.sessionToken &&
          (prev.instanceId ?? '') === (nextInfo.instanceId ?? '')
            ? prev
            : nextInfo,
        );
      }
      if (snap.diagnostics) {
        setDaemonDiagnostics(snap.diagnostics);
      }
      if (snap.hosts) {
        setHostsStatus(snap.hosts);
      }
      if (snap.error && snap.state !== 'connected') {
        console.error('AI host status check error:', snap.error);
        setSetupCheckError(sanitizeErrorForUser(snap.error, 'setup', localeRef.current).message);
      }
    } catch (err) {
      console.error('AI host status inspect error:', err);
      setSetupCheckError(sanitizeErrorForUser(err, 'setup', localeRef.current).message);
    } finally {
      setSetupChecking(false);
    }
  }, [setupChecking]);

  const handleInstallPlugin = useCallback(
    async (host: AiHostId) => {
      if (!window.antielement?.installPlugin || installingHost !== null || uninstallingHost !== null) {
        return;
      }
      setInstallingHost(host);
      setSetupCheckError(null);
      setInstallNotice(null);
      try {
        const res = await window.antielement.installPlugin(host);
        if (res.hosts) {
          setHostsStatus(res.hosts);
        }
        if (!res.ok) {
          console.error(`Plugin install error (${host}):`, res.error);
          setSetupCheckError(
            sanitizeErrorForUser(res.error ?? 'Install failed', 'setup', localeRef.current).message,
          );
          return;
        }
        if (host === 'codex') {
          setInstallNotice(t('canvas.installNoticeCodexInstalled'));
        } else {
          setInstallNotice(
            res.mode === 'symlink-preserved'
              ? t('canvas.installNoticeSymlink')
              : t('canvas.installNoticeCopied'),
          );
        }
      } catch (err) {
        console.error(`Plugin install exception (${host}):`, err);
        setSetupCheckError(sanitizeErrorForUser(err, 'setup', localeRef.current).message);
      } finally {
        setInstallingHost(null);
      }
    },
    [installingHost, uninstallingHost, t],
  );

  const handleUninstallPlugin = useCallback(
    async (host: AiHostId) => {
      if (
        !window.antielement?.uninstallPlugin ||
        installingHost !== null ||
        uninstallingHost !== null
      ) {
        return;
      }
      setUninstallingHost(host);
      setSetupCheckError(null);
      setInstallNotice(null);
      try {
        const res = await window.antielement.uninstallPlugin(host);
        if (res.hosts) {
          setHostsStatus(res.hosts);
        }
        if (!res.ok) {
          console.error(`Plugin uninstall error (${host}):`, res.error);
          setSetupCheckError(
            sanitizeErrorForUser(res.error ?? 'Uninstall failed', 'setup', localeRef.current)
              .message,
          );
          return;
        }
        if (host === 'codex') {
          setInstallNotice(t('canvas.installNoticeCodexUninstalled'));
        }
      } catch (err) {
        console.error(`Plugin uninstall exception (${host}):`, err);
        setSetupCheckError(sanitizeErrorForUser(err, 'setup', localeRef.current).message);
      } finally {
        setUninstallingHost(null);
      }
    },
    [installingHost, uninstallingHost, t],
  );

  useEffect(() => {
    void bootstrapConnection();
  }, [bootstrapConnection]);

  useEffect(() => {
    const unsub = window.antielement?.onDaemonChanged?.((nextInfo) => {
      if (!nextInfo) {
        void handleDaemonFailover();
        return;
      }
      setDaemonInfo((prev) =>
        prev &&
        prev.host === nextInfo.host &&
        prev.port === nextInfo.port &&
        prev.pid === nextInfo.pid &&
        (prev.instanceId ?? '') === (nextInfo.instanceId ?? '')
          ? prev
          : nextInfo,
      );
      void refreshHostsStatusSilent({ force: true });
    });
    return () => {
      unsub?.();
    };
  }, [handleDaemonFailover, refreshHostsStatusSilent]);

  useEffect(() => {
    const onFocus = () => {
      void refreshHostsStatusSilent();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void refreshHostsStatusSilent();
      }
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [refreshHostsStatusSilent]);

  useEffect(() => {
    const allConnected =
      hostsStatus?.antigravity.state === 'connected' && hostsStatus?.codex.state === 'connected';
    if (!setupOpen || allConnected) {
      return;
    }
    void refreshHostsStatusSilent({ force: true });
    const interval = window.setInterval(() => {
      void refreshHostsStatusSilent({ force: true });
    }, 4000);
    return () => window.clearInterval(interval);
  }, [setupOpen, hostsStatus?.antigravity.state, hostsStatus?.codex.state, refreshHostsStatusSilent]);

  useEffect(() => {
    if (wsConnected) {
      void refreshHostsStatusSilent();
    }
  }, [wsConnected, refreshHostsStatusSilent]);

  useEffect(() => {
    const api = window.antielement;
    if (!api) {
      return;
    }

    let mounted = true;
    void api.getUpdateState?.().then((initial) => {
      if (mounted && initial) {
        setUpdateState(initial);
      }
    });

    const unsubState = api.onUpdateState?.((next) => {
      if (mounted) {
        setUpdateState(next);
      }
    });

    const unsubOpen = api.onOpenUpdatesDialog?.(() => {
      if (!mounted) {
        return;
      }
      setChangelogOpen(true);
      setUpdateState((current) => {
        if (!current || current.status === 'idle' || current.status === 'up-to-date' || current.status === 'error') {
          void api.checkForUpdates?.({ silent: false }).then((res) => {
            if (mounted && res?.state) {
              setUpdateState(res.state);
            }
          });
        }
        return current;
      });
    });

    const timer = window.setTimeout(() => {
      void api.checkForUpdates?.({ silent: true }).then((res) => {
        if (mounted && res?.state) {
          setUpdateState(res.state);
        }
      });
    }, 4000);

    return () => {
      mounted = false;
      window.clearTimeout(timer);
      unsubState?.();
      unsubOpen?.();
    };
  }, []);

  const handleCheckUpdates = useCallback(async () => {
    const res = await window.antielement?.checkForUpdates?.({ silent: false });
    if (res?.state) {
      setUpdateState(res.state);
    }
  }, []);

  const handleDownloadUpdate = useCallback(async () => {
    const res = await window.antielement?.downloadUpdate?.();
    if (res?.state) {
      setUpdateState(res.state);
    }
  }, []);

  const handleCancelUpdateDownload = useCallback(async () => {
    const res = await window.antielement?.cancelUpdateDownload?.();
    if (res?.state) {
      setUpdateState(res.state);
    }
  }, []);

  const handleInstallUpdate = useCallback(async () => {
    const res = await window.antielement?.installUpdate?.();
    if (res?.state) {
      setUpdateState(res.state);
    }
  }, []);

  const handleOpenReleasePage = useCallback(async () => {
    await window.antielement?.openReleasePage?.();
  }, []);

  const currentProject = useMemo(
    () => projects.find((p) => p.id === selectedProjectId) ?? null,
    [projects, selectedProjectId],
  );

  const loadArtifactDesignSystem = useCallback(async (projectId: string, artifactId: string) => {
    const activeClient = clientRef.current;
    if (!activeClient) return;
    setDsLoading(true);
    try {
      const res = await activeClient.getArtifactDesignSystem(projectId, artifactId);
      setDsState(res);
    } catch {
      setDsState(null);
    } finally {
      setDsLoading(false);
    }
  }, []);

  const refreshLinkedAssets = useCallback(async (projectId: string, artifactId: string) => {
    const activeClient = clientRef.current;
    if (!activeClient) {
      setLinkedAssets(null);
      return;
    }
    try {
      const bundle = await activeClient.getLinkedAssets(projectId, artifactId);
      if (
        selectedProjectIdRef.current === projectId &&
        selectedArtifactIdRef.current === artifactId
      ) {
        setLinkedAssets(bundle);
      }
    } catch {
      if (
        selectedProjectIdRef.current === projectId &&
        selectedArtifactIdRef.current === artifactId
      ) {
        setLinkedAssets(null);
      }
    }
  }, []);

  const updateReads = useRef(new Map<string, ArtifactUpdate>());
  const loadArtifact = useCallback(
    async (event?: ArtifactUpdate) => {
      const preserveState = Boolean(event);
      const projectId = event?.projectId ?? selectedProjectId;
      const artifactId = event?.artifactId ?? selectedArtifactId;
      if (!projectId || !artifactId) {
        loadedArtifactKeyRef.current = null;
        hasUnsavedStyleEditsRef.current = false;
        unpersistedStyleOpsRef.current.clear();
        lastSyncedDiskRef.current = null;
        setArtifactDetail(null);
        setDsState(null);
        setActiveDsDoc(null);
        setLinkedAssets(null);
        return;
      }
      const activeClient = clientRef.current;
      if (!activeClient) {
        return;
      }
      if (!preserveState) {
        setArtifactLoading(true);
        setActiveDsDoc(null);
      }
      const tabKey = makeTabKey(projectId, artifactId);
      const update = event && joinCanvasUpdates(updateReads.current.get(tabKey), event);
      if (update) updateReads.current.set(tabKey, update);
      const syncedBeforeRead = lastSyncedDiskRef.current;
      if (tabStateRef.current.activeTab === tabKey) setDialogError(null);
      try {
        const detail = await activeClient.getArtifact(projectId, artifactId);
        if (update && updateReads.current.get(tabKey) !== update) return;
        if (tabStateRef.current.activeTab !== tabKey) {
          if (update) applyBackgroundUpdate(projectId, artifactId, detail as PolymorphicArtifactDetail, update);
          return;
        }
        // Edits may have started after the WS event, while GET was in flight.
        if (update && hasPendingTweaksRef.current()) {
          void flushPendingTweaksRef.current?.();
          return;
        }
        if (update && (hasUnsavedStyleEditsRef.current || pendingStyleOpsRef.current.size ||
                       unpersistedStyleOpsRef.current.size)) {
          void persistLatestHtmlRef.current?.({ rebaseFromServer: true });
          return;
        }
        const disk = lastSyncedDiskRef.current;
        const current = disk?.projectId === projectId && disk.artifactId === artifactId ? disk : null;
        if (current && current !== syncedBeforeRead && current.updatedAt >= detail.meta.updatedAt) return;
        if (saveTimerRef.current !== null) {
          window.clearTimeout(saveTimerRef.current);
          saveTimerRef.current = null;
        }
        pendingStyleOpsRef.current.clear();
        unpersistedStyleOpsRef.current.clear();
        styleUndoBaselineRef.current = null;
        hasUnsavedStyleEditsRef.current = false;
        persistSeqRef.current += 1;
        loadedArtifactKeyRef.current = tabKey;
        const next = historyAfterCanvasUpdate(historyRef.current, preserveState ? current : null, detail, update);
        historyRef.current = next.history;
        setHistoryCounts({ undo: next.history.past.length, redo: next.history.future.length });
        lastSyncedDiskRef.current = {
          projectId,
          artifactId,
          updatedAt: detail.meta.updatedAt,
          html: detail.html,
        };
        latestHtmlRef.current = {
          projectId,
          artifactId,
          html: detail.html,
        };
        patchSession(tabKey, (prev) => ({
          ...prev,
          detail: detail as PolymorphicArtifactDetail,
          workingHtml: detail.html,
          lastSyncedUpdatedAt: detail.meta.updatedAt,
          lastSyncedHtml: detail.html,
          history: next.history,
          incrementalUpdatedAt: next.incremental ? detail.meta.updatedAt : undefined,
          pendingStyleOps: [],
          unpersistedStyleOps: [],
          hasUnsavedEdits: false,
        }));
        if (!next.incremental) {
          setSelectedElement(null);
          setSelectedFrameContainer(null);
        }
        setSaveState('idle');
        setSaveError(null);
        if (!preserveState) {
          setFrames([]);
          setFocusedFrameId(null);
          setCanvasViewMode('overview');
          setPlayingFrameId(null);
          setPageFonts([]);
        }
        if (detail.meta.kind === 'design-system') {
          void loadArtifactDesignSystem(projectId, artifactId);
        } else {
          setDsState(null);
        }
        void refreshLinkedAssets(projectId, artifactId);
      } catch (err) {
        if (tabStateRef.current.activeTab !== tabKey || (update && updateReads.current.get(tabKey) !== update)) return;
        console.error('Failed to load artifact:', err);
        setDialogError({
          ...sanitizeErrorForUser(err, 'load-artifact', localeRef.current),
          onRetry: () => {
            void loadArtifact();
          },
        });
        if (!preserveState) {
          loadedArtifactKeyRef.current = null;
          setArtifactDetail(null);
          setDsState(null);
        }
      } finally {
        if (update && updateReads.current.get(tabKey) === update) updateReads.current.delete(tabKey);
        if (!preserveState) {
          setArtifactLoading(false);
        }
      }
    },
    [
      selectedProjectId,
      selectedArtifactId,
      loadArtifactDesignSystem,
      tabStateRef,
      applyBackgroundUpdate,
      patchSession,
      refreshLinkedAssets,
    ],
  );

  const loadWorkspaceFonts = useCallback(
    async (projectId: string | null, artifactId: string | null) => {
      if (!client || !projectId) {
        setWorkspaceFonts([]);
        return;
      }
      setFontsLoading(true);
      try {
        const res = await client.listFonts(projectId, artifactId ?? undefined);
        if (selectedProjectIdRef.current === projectId) {
          setWorkspaceFonts(Array.isArray(res.fonts) ? res.fonts : []);
        }
      } catch {
        // Ignore transient font-listing failures during daemon reconnect.
      } finally {
        setFontsLoading(false);
      }
    },
    [client],
  );

  useEffect(() => {
    void loadWorkspaceFonts(selectedProjectId, selectedArtifactId);
  }, [loadWorkspaceFonts, selectedProjectId, selectedArtifactId]);

  useEffect(() => {
    let cancelled = false;
    if (!window.antielement?.listSystemFonts) {
      return;
    }
    void window.antielement
      .listSystemFonts()
      .then((list) => {
        if (!cancelled && Array.isArray(list)) {
          setSystemFonts(list);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const workspaceFontAssets = useMemo(
    () => buildWorkspaceFontAssets(workspaceFonts),
    [workspaceFonts],
  );

  const combinedCanvasFontCss = useMemo(
    () =>
      [
        workspaceFontAssets.fontFaceCss,
        linkedAssets?.paletteCss,
        linkedAssets?.liveFontCss,
      ]
        .filter(Boolean)
        .join('\n'),
    [
      workspaceFontAssets.fontFaceCss,
      linkedAssets?.paletteCss,
      linkedAssets?.liveFontCss,
    ],
  );

  useEffect(() => {
    syncDocumentWorkspaceFonts(document, workspaceFontAssets);
  }, [workspaceFontAssets]);

  useEffect(() => {
    if (!client) {
      return;
    }
    const ctx = buildStudioContextForTabState({
      activeTab: tabState.activeTab,
      sessions: tabStateRef.current.sessions,
      isFullWindow,
      fullWindowFrameId: fullWindowFrame.frameId,
      activeFocusedFrameId: focusedFrameId,
      locale,
    });
    void client.setStudioContext(ctx).catch(() => {
      // Ignore transient context sync errors while daemon reconnects.
    });
  }, [
    client,
    wsConnected,
    tabState.activeTab,
    isFullWindow,
    focusedFrameId,
    fullWindowFrame.frameId,
    locale,
    tabStateRef,
  ]);

  useEffect(() => {
    if (!agentActivity) {
      return;
    }
    const remainingMs = Date.parse(agentActivity.expiresAt) - Date.now();
    if (Number.isNaN(remainingMs) || remainingMs <= 0) {
      setAgentActivity(null);
      setDismissedActivityKey(null);
      return;
    }
    const timer = window.setTimeout(() => {
      setAgentActivity((prev) => (prev?.id === agentActivity.id && prev.updatedAt === agentActivity.updatedAt ? null : prev));
    }, remainingMs + 100);
    return () => window.clearTimeout(timer);
  }, [agentActivity]);

  useEffect(() => {
    if (!daemonInfo || !client) {
      setWsConnected(false);
      return;
    }
    const dispose = connectDaemonWs(
      daemonInfo,
      (event: DaemonWsEvent) => {
        if (event.type === 'projects.updated') {
          setProjects(event.projects);
          syncWithProjects(event.projects);
        } else if (event.type === 'project.updated') {
          setProjects((prev) => {
            const next = prev.some((p) => p.id === event.projectId)
              ? prev.map((p) => (p.id === event.projectId ? event.manifest : p))
              : [event.manifest, ...prev];
            syncWithProjects(next);
            return next;
          });
          for (const tab of tabStateRef.current.tabs) {
            if (tab.projectId === event.projectId) {
              const updatedMeta = event.manifest.artifacts.find(
                (a) => a.id === tab.artifactId,
              ) as PolymorphicArtifactMeta | undefined;
              if (updatedMeta && !updatedMeta.archived) {
                patchSession(tab.key, (s) =>
                  s.detail ? { ...s, detail: { ...s.detail, meta: updatedMeta } } : s,
                );
              }
            }
          }
          if (event.projectId === selectedProjectId && selectedArtifactId) {
            const nextMeta = event.manifest.artifacts.find((a) => a.id === selectedArtifactId);
            if (nextMeta && !nextMeta.archived) {
              if (nextMeta.kind === 'design-system') {
                const isPrimaryOrLegacyDs =
                  !event.manifest.primaryDesignSystemId ||
                  event.manifest.primaryDesignSystemId === nextMeta.id ||
                  Boolean(nextMeta.primaryDesignSystem);
                setDsState((prev) =>
                  prev
                    ? {
                        ...prev,
                        locked: Boolean(
                          nextMeta.locked ||
                            (event.manifest.designSystemLocked && isPrimaryOrLegacyDs),
                        ),
                      }
                    : prev,
                );
              }
            }
          }
        } else if (event.type === 'locks.updated') {
          const targetKey = makeTabKey(event.projectId, event.artifactId);
          if (tabStateRef.current.tabs.some((tab) => tab.key === targetKey)) {
            patchSession(targetKey, (s) =>
              s.detail
                ? { ...s, detail: { ...s.detail, locks: event.locks as PolymorphicArtifactLocks } }
                : s,
            );
          }
        } else if (event.type === 'artifact.updated') {
          const selfSaved = lastSelfSavedRef.current;
          const isSelfMutation = Boolean(
            event.mutationId && selfMutationIdsRef.current.has(event.mutationId),
          );
          if (
            isSelfMutation ||
            (selfSaved &&
              selfSaved.projectId === event.projectId &&
              selfSaved.artifactId === event.artifactId &&
              selfSaved.updatedAt === event.updatedAt)
          ) {
            setProjects((prev) =>
              prev.map((p) =>
                p.id === event.projectId
                  ? {
                      ...p,
                      updatedAt: event.updatedAt,
                      artifacts: p.artifacts.map((a) =>
                        a.id === event.artifactId ? { ...a, updatedAt: event.updatedAt } : a,
                      ),
                    }
                  : p,
              ),
            );
            return;
          }

          if (
            event.projectId === selectedProjectId &&
            event.artifactId === selectedArtifactId
          ) {
            if (hasPendingTweaksRef.current()) {
              void flushPendingTweaksRef.current?.();
              return;
            }
            if (
              hasUnsavedStyleEditsRef.current ||
              pendingStyleOpsRef.current.size > 0 ||
              unpersistedStyleOpsRef.current.size > 0
            ) {
              void persistLatestHtmlRef.current?.({ rebaseFromServer: true });
              return;
            }
            void loadArtifact(event);
            return;
          }

          // Background open tab session update/rebase (Core Guarantee #2)
          const bgKey = makeTabKey(event.projectId, event.artifactId);
          if (tabStateRef.current.tabs.some((tab) => tab.key === bgKey)) {
            void loadArtifact(event);
          }

          // Refresh linked assets on the active canvas if an upstream asset in the same project updated
          if (selectedProjectId && selectedArtifactId && event.projectId === selectedProjectId) {
            void refreshLinkedAssets(selectedProjectId, selectedArtifactId);
          }
        } else if (
          event.type === 'fonts.updated' &&
          event.projectId === selectedProjectId
        ) {
          void loadWorkspaceFonts(selectedProjectId, selectedArtifactId);
        } else if (
          event.type === 'designSystem.updated' &&
          event.projectId === selectedProjectId &&
          selectedArtifactId &&
          artifactDetail?.meta.kind === 'design-system'
        ) {
          if (event.mutationId && selfMutationIdsRef.current.has(event.mutationId)) {
            return;
          }
          void loadArtifactDesignSystem(selectedProjectId, selectedArtifactId);
        } else if (event.type === 'artifact.deleted') {
          closeTab(makeTabKey(event.projectId, event.artifactId));
          void refreshProjects(client);
        } else if (event.type === 'vendorLibs.updated') {
          invalidateVendorScriptCache(event.libId);
          clearHomeThumbnailMemoryCaches();
          for (const tab of tabStateRef.current.tabs) {
            patchSession(tab.key, (s) =>
              s.detail?.vendorLibs
                ? {
                    ...s,
                    detail: {
                      ...s.detail,
                      vendorLibs: s.detail.vendorLibs.map((v) =>
                        v.id === event.libId ? { ...v, installed: event.installed } : v,
                      ),
                    },
                  }
                : s,
            );
          }
          setVendorRefreshNonce((n) => n + 1);
        } else if (
          event.type === 'motion.render.updated' &&
          event.job.status === 'completed'
        ) {
          void refreshProjects(client);
        } else if (event.type === 'comments.updated') {
          const targetKey = makeTabKey(event.projectId, event.artifactId);
          if (tabStateRef.current.tabs.some((tab) => tab.key === targetKey)) {
            patchSession(targetKey, (s) =>
              s.detail ? { ...s, detail: { ...s.detail, comments: event.comments } } : s,
            );
          }
        } else if (event.type === 'mcp.connected') {
          const connectedHost: AiHostId = event.host ?? 'antigravity';
          setHostsStatus((prev) => {
            if (!prev) {
              return prev;
            }
            const cur = prev[connectedHost];
            return {
              ...prev,
              [connectedHost]: {
                ...cur,
                mcpConnected: true,
                mcpLastSeenAt: event.lastSeenAt,
                mcpVerificationSource: 'heartbeat',
                state: cur.pluginInstalled && !cur.pluginDisabled ? 'connected' : cur.state,
              },
            };
          });
        } else if (event.type === 'mcp.disconnected') {
          void refreshHostsStatusSilent({ force: true });
        } else if (event.type === 'daemon.replacing') {
          window.setTimeout(() => {
            void handleDaemonFailover();
          }, 300);
        } else if (event.type === 'agent.activity') {
          setAgentActivity(event.activity);
          if (!event.activity) {
            setDismissedActivityKey(null);
          }
        } else if (event.type === 'studio.openArtifact') {
          setProjects((prev) =>
            prev.some((p) => p.id === event.projectId)
              ? prev.map((p) => (p.id === event.projectId ? event.manifest : p))
              : [event.manifest, ...prev],
          );
          const alreadyViewing =
            (viewModeRef.current === 'canvas' || viewModeRef.current === 'full-window') &&
            selectedProjectIdRef.current === event.projectId &&
            selectedArtifactIdRef.current === event.artifactId;

          const targetMeta = event.manifest.artifacts.find(
            (a) => a.id === event.artifactId,
          ) as PolymorphicArtifactMeta | undefined;

          if (!alreadyViewing) {
            setNotesOpen(false);
            setIsFullWindow(false);
            pendingOpenFrameRef.current = event.frameId
              ? {
                  projectId: event.projectId,
                  artifactId: event.artifactId,
                  frameId: event.frameId,
                }
              : null;
            openOrFocus({
              projectId: event.projectId,
              artifactId: event.artifactId,
              title: targetMeta?.title ?? event.artifactId,
              kind: targetMeta?.kind,
            });
          } else if (event.frameId) {
            sendCanvasCommand({ cmd: 'focus-frame', frameId: event.frameId });
          }

          if (event.focusWindow) {
            void window.antielement?.revealWindow?.(true);
          } else if (!alreadyViewing) {
            void window.antielement?.revealWindow?.(false);
          }
        }
      },
      setWsConnected,
      () => {
        void handleDaemonFailover();
      },
    );
    return dispose;
  }, [
    daemonInfo,
    client,
    selectedProjectId,
    selectedArtifactId,
    loadArtifact,
    loadArtifactDesignSystem,
    loadWorkspaceFonts,
    artifactDetail?.meta.kind,
    refreshProjects,
    sendCanvasCommand,
    refreshHostsStatusSilent,
    handleDaemonFailover,
    syncWithProjects,
    tabStateRef,
    patchSession,
    applyBackgroundUpdate,
    refreshLinkedAssets,
    closeTab,
    openOrFocus,
  ]);

  const handleSwitchToHomeRef = useRef<() => void>(() => {});
  const handleCloseActiveTabRef = useRef<() => void>(() => {});

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'h') {
        e.preventDefault();
        handleSwitchToHomeRef.current();
        return;
      }
      if (
        (e.metaKey || e.ctrlKey) &&
        !e.shiftKey &&
        !e.altKey &&
        e.key.toLowerCase() === 'w' &&
        tabStateRef.current.activeTab !== HOME_TAB_KEY
      ) {
        e.preventDefault();
        handleCloseActiveTabRef.current();
        return;
      }
      if (viewMode !== 'canvas') {
        return;
      }
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || target?.isContentEditable) {
        return;
      }
      const mod = Boolean(e.metaKey || e.ctrlKey);
      const shift = Boolean(e.shiftKey);
      const alt = Boolean(e.altKey);

      if (!mod && !shift && !alt) {
        if (e.key === 'v' || e.key === 'V') {
          setToolMode('interact');
          return;
        }
        if (e.key === 'h' || e.key === 'H') {
          setToolMode('hand');
          return;
        }
        if (e.key === 'c' || e.key === 'C') {
          setToolMode('comment');
          return;
        }
        if (e.key === '0') {
          sendCanvasCommand({ cmd: 'set-view-mode', viewMode: 'overview' });
          return;
        }
        if (e.key === '1') {
          sendCanvasCommand({ cmd: 'set-view-mode', viewMode: 'single' });
          return;
        }
      }

      if (e.key === 'Escape') {
        setNotesOpen(false);
        return;
      }

      if (toolMode === 'interact' && !playingFrameId) {
        const code = e.code || '';
        let action: CanvasShortcutAction | null = null;
        if (mod && shift && !alt && code === 'KeyZ') {
          action = 'redo';
        } else if (mod && !shift && !alt && (code === 'KeyZ' || code === 'KeyY')) {
          action = code === 'KeyY' ? 'redo' : 'undo';
        } else if (selectedElement || selectedFrameContainer) {
          if (mod && alt && !shift) {
            if (code === 'KeyC') action = 'copy-properties';
            else if (code === 'KeyV') action = 'paste-properties';
          } else if (mod && shift && !alt && code === 'KeyC') {
            action = 'copy-png';
          } else if (mod && !shift && !alt) {
            if (code === 'KeyX') action = 'cut';
            else if (code === 'KeyC') action = 'copy';
            else if (code === 'KeyV') action = 'paste';
            else if (code === 'KeyD') action = 'duplicate';
            else if (code === 'KeyL') action = 'toggle-lock';
          } else if (!mod && !alt && shift) {
            if (code === 'KeyH') action = 'flip-h';
            else if (code === 'KeyV') action = 'flip-v';
            else if (code === 'KeyX') action = 'swap-fill-stroke';
            else if (code === 'KeyA') action = 'wrap-flex';
          } else if (!mod && !alt && !shift) {
            if (code === 'BracketRight' || e.key === ']') action = 'move-last';
            else if (code === 'BracketLeft' || e.key === '[') action = 'move-first';
            else if (e.key === 'Backspace' || e.key === 'Delete') action = 'delete';
          }
        }
        if (action) {
          e.preventDefault();
          handleCanvasShortcutRef.current(action);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [viewMode, toolMode, playingFrameId, selectedElement, selectedFrameContainer, sendCanvasCommand]);

  const handleOpenArtifactFromHome = useCallback(
    (projectId: string, artifactId: string) => {
      const proj = projects.find((p) => p.id === projectId);
      const art = proj?.artifacts.find((a) => a.id === artifactId) as
        | PolymorphicArtifactMeta
        | undefined;
      const activeKey = tabStateRef.current.activeTab;
      let outgoingSnapshot: Partial<TabSessionState> | undefined;
      if (
        activeKey !== HOME_TAB_KEY &&
        activeKey !== makeTabKey(projectId, artifactId) &&
        loadedArtifactKeyRef.current === activeKey
      ) {
        if (
          hasUnsavedStyleEditsRef.current ||
          saveTimerRef.current !== null ||
          pendingStyleOpsRef.current.size > 0
        ) {
          void persistLatestHtmlRef.current?.();
        }
        outgoingSnapshot = {
          workingHtml: latestHtmlRef.current?.html ?? artifactDetail?.html ?? null,
          lastSyncedUpdatedAt:
            lastSyncedDiskRef.current?.updatedAt ?? artifactDetail?.meta.updatedAt ?? null,
          lastSyncedHtml: lastSyncedDiskRef.current?.html ?? artifactDetail?.html ?? null,
          history: historyRef.current,
          pendingStyleOps: [...pendingStyleOpsRef.current.values()],
          unpersistedStyleOps: [...unpersistedStyleOpsRef.current.values()],
          hasUnsavedEdits: hasUnsavedStyleEditsRef.current,
          zoom,
          focusedFrameId,
          canvasViewMode,
          singleFitMode,
          frames,
        };
      }
      const res = openOrFocus({
        projectId,
        artifactId,
        title: art?.title ?? artifactId,
        kind: art?.kind,
        outgoingSnapshot,
      });
      if (res.blockedByDirtyLimit) {
        showCanvasNotice(t('tabs.maxTabsDirtyNotice'));
        return;
      }
      setIsFullWindow(false);
      setNotesOpen(false);
      setPropertiesOpen(false);
      setSelectedElement(null);
      setSelectedFrameContainer(null);
      setActiveDsDoc(null);
    },
    [
      projects,
      tabStateRef,
      artifactDetail,
      zoom,
      focusedFrameId,
      canvasViewMode,
      singleFitMode,
      frames,
      openOrFocus,
      showCanvasNotice,
      t,
    ],
  );

  const handleCreateProject = async (targetName: string) => {
    if (!client || busyAction) {
      return;
    }
    setBusyAction(true);
    setDialogError(null);
    try {
      const cleanName = targetName.trim() || t('home.starterProjectName');
      const existingIds = new Set(projects.map((p) => p.id));
      let projectId = slugifyId(cleanName);
      let suffix = 2;
      while (existingIds.has(projectId)) {
        projectId = `${slugifyId(cleanName)}-${suffix}`;
        suffix += 1;
      }
      await client.createProject({
        id: projectId,
        name: cleanName,
        designSystem: STARTER_DESIGN_MD,
      });
      await client.upsertArtifact(projectId, 'starter-directions', {
        title: t('home.starterArtifactTitle'),
        description: 'Responsive landing & workbench directions',
        kind: 'design',
        html: STARTER_ARTIFACT_HTML,
      });
      await refreshProjects(client);
      openOrFocus({
        projectId,
        artifactId: 'starter-directions',
        title: t('home.starterArtifactTitle'),
        kind: 'design',
      });
      setIsFullWindow(false);
    } catch (err) {
      console.error('Failed to create project:', err);
      setDialogError(sanitizeErrorForUser(err, 'create-project', locale));
    } finally {
      setBusyAction(false);
    }
  };

  useEffect(() => {
    if (!client) {
      setTrustedWorkspaces([]);
      setDeniedWorkspaces([]);
      return;
    }
    let cancelled = false;
    void client
      .getTrustedWorkspaces()
      .then((state) => {
        if (!cancelled) {
          setTrustedWorkspaces(state.trustedWorkspaces);
          setDeniedWorkspaces(state.deniedWorkspaces);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          console.error('Failed to load workspace trust state:', err);
          setDialogError(sanitizeErrorForUser(err, 'save', localeRef.current));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [client]);

  const handleUpdateProjectWorkspaces = async (
    projectId: string,
    workspacePaths: string[],
  ): Promise<boolean> => {
    if (!client) {
      return false;
    }
    try {
      await client.updateProject(projectId, { workspacePaths });
      await refreshProjects(client);
      return true;
    } catch (err) {
      console.error('Failed to update project workspaces:', err);
      setDialogError(sanitizeErrorForUser(err, 'save', locale));
      return false;
    }
  };

  const handleToggleWorkspaceTrust = async (
    workspacePath: string,
    trusted: boolean,
  ): Promise<void> => {
    if (!client) {
      return;
    }
    try {
      const nextState = await client.setWorkspaceTrust(workspacePath, trusted);
      setTrustedWorkspaces(nextState.trustedWorkspaces);
      setDeniedWorkspaces(nextState.deniedWorkspaces);
    } catch (err) {
      console.error('Failed to update workspace trust:', err);
      setDialogError(sanitizeErrorForUser(err, 'save', locale));
    }
  };

  const handleCreateStarterArtifact = async (
    projectId: string,
    kind: ExtendedArtifactKind,
    title?: string,
  ) => {
    if (!client || busyAction) {
      return;
    }
    setBusyAction(true);
    setDialogError(null);
    try {
      const cleanTitle = title?.trim() || getDefaultStarterTitle(kind, t);
      const targetProj = projects.find((p) => p.id === projectId);
      const existingIds = new Set((targetProj?.artifacts ?? []).map((a) => a.id));
      let artId = slugifyId(cleanTitle);
      let suffix = 2;
      while (existingIds.has(artId)) {
        artId = `${slugifyId(cleanTitle)}-${suffix}`;
        suffix += 1;
      }
      if (isTypedArtifactKind(kind)) {
        const starter = createStarterTypedPayload(kind, cleanTitle);
        await client.upsertArtifactPayload(projectId, artId, {
          kind,
          title: cleanTitle,
          payload: starter.payload,
          summary: starter.summary,
        });
      } else if (isMotionArtifactKind(kind)) {
        await createStarterMotionArtifact(
          client,
          projectId,
          artId,
          { title: cleanTitle },
          { mutationId: beginSelfMutation() },
        );
      } else {
        await client.upsertArtifact(projectId, artId, {
          title: cleanTitle,
          kind,
          html: kind === 'design-system' ? STARTER_DESIGN_SYSTEM_HTML : STARTER_ARTIFACT_HTML,
        });
      }
      await refreshProjects(client);
      openOrFocus({
        projectId,
        artifactId: artId,
        title: cleanTitle,
        kind,
      });
      setIsFullWindow(false);
    } catch (err) {
      console.error('Failed to create artifact:', err);
      setDialogError(sanitizeErrorForUser(err, 'create-artifact', locale));
    } finally {
      setBusyAction(false);
    }
  };

  const handleTogglePin = async (projectId: string, artifact: ArtifactMeta) => {
    if (!client) {
      return;
    }
    try {
      await client.updateArtifactMeta(projectId, artifact.id, {
        pinned: !artifact.pinned,
      });
      await refreshProjects(client);
    } catch (err) {
      console.error('Failed to update pin status:', err);
      setDialogError(sanitizeErrorForUser(err, 'save', locale));
    }
  };

  const handleToggleArtifactLock = useCallback(
    async (projectId: string, artifact: ArtifactMeta) => {
      if (!client) {
        return;
      }
      const nextLocked = !artifact.locked;
      try {
        const res = await client.updateArtifactMeta(projectId, artifact.id, {
          locked: nextLocked,
        });
        if (
          artifact.kind === 'design-system' &&
          !nextLocked &&
          currentProject?.id === projectId &&
          currentProject.designSystemLocked &&
          (!currentProject.primaryDesignSystemId ||
            currentProject.primaryDesignSystemId === artifact.id ||
            artifact.primaryDesignSystem)
        ) {
          await client.updateProject(projectId, { designSystemLocked: false }).catch(() => {});
        }
        setProjects((prev) =>
          prev.map((p) =>
            p.id === projectId
              ? {
                  ...p,
                  ...(artifact.kind === 'design-system' &&
                  !nextLocked &&
                  (!p.primaryDesignSystemId ||
                    p.primaryDesignSystemId === artifact.id ||
                    res.meta.primaryDesignSystem)
                    ? { designSystemLocked: undefined }
                    : {}),
                  artifacts: p.artifacts.map((a) => (a.id === artifact.id ? res.meta : a)),
                }
              : p,
          ),
        );
        if (selectedProjectId === projectId && selectedArtifactId === artifact.id) {
          setArtifactDetail((prev) => (prev ? { ...prev, meta: res.meta } : prev));
          if (artifact.kind === 'design-system') {
            setDsState((prev) => (prev ? { ...prev, locked: nextLocked } : prev));
          }
          if (nextLocked) {
            setSelectedElement(null);
            setSelectedFrameContainer(null);
          }
          showCanvasNotice(
            nextLocked
              ? t(
                  artifact.kind === 'design-system'
                    ? 'canvas.noticeDsLocked'
                    : 'canvas.noticeArtifactLocked',
                )
              : t(
                  artifact.kind === 'design-system'
                    ? 'canvas.noticeDsUnlocked'
                    : 'canvas.noticeArtifactUnlocked',
                ),
          );
        }
      } catch (err) {
        console.error('Failed to update lock status:', err);
        setDialogError(sanitizeErrorForUser(err, 'save', localeRef.current));
      }
    },
    [client, selectedProjectId, selectedArtifactId, showCanvasNotice, t],
  );

  const handleToggleFrameLock = useCallback(
    async (frameId: string) => {
      if (!client || !selectedProjectId || !selectedArtifactId || !artifactDetail) {
        return;
      }
      if (artifactDetail.meta.locked) {
        showCanvasNotice(t('canvas.noticeArtifactLockedUnlockFirst'));
        return;
      }
      const currentLocks: ArtifactLocks = artifactDetail.locks ?? { frames: [], elements: [] };
      const isLocked = currentLocks.frames.includes(frameId);
      const nextLocks: ArtifactLocks = {
        ...currentLocks,
        frames: isLocked
          ? currentLocks.frames.filter((id) => id !== frameId)
          : [...currentLocks.frames, frameId],
      };
      try {
        const res = await client.upsertArtifactLocks(
          selectedProjectId,
          selectedArtifactId,
          nextLocks,
        );
        setArtifactDetail((prev) => (prev ? { ...prev, locks: res.locks } : prev));
        if (!isLocked && selectedElement?.frameId === frameId) {
          setSelectedElement(null);
        }
        setSelectedFrameContainer((prev) =>
          prev && prev.frameId === frameId ? { ...prev, isLocked: !isLocked } : prev,
        );
        showCanvasNotice(
          isLocked
            ? t('canvas.noticePageUnlocked', { frameId })
            : t('canvas.noticePageLocked', { frameId }),
        );
      } catch (err) {
        console.error('Failed to update frame lock:', err);
        setDialogError(sanitizeErrorForUser(err, 'save', localeRef.current));
      }
    },
    [client, selectedProjectId, selectedArtifactId, artifactDetail, selectedElement, showCanvasNotice, t],
  );

  const handleToggleElementLock = useCallback(
    async (entry: { frameId: string; selector: string; dcId?: string; label?: string }) => {
      if (!client || !selectedProjectId || !selectedArtifactId || !artifactDetail) {
        return;
      }
      if (artifactDetail.meta.locked) {
        showCanvasNotice(t('canvas.noticeArtifactLockedUnlockFirst'));
        return;
      }
      const currentLocks: ArtifactLocks = artifactDetail.locks ?? { frames: [], elements: [] };
      const matchesEntry = (item: ArtifactLocks['elements'][number]) =>
        item.frameId === entry.frameId &&
        ((entry.dcId && item.dcId === entry.dcId) ||
          (!entry.dcId && !item.dcId && item.selector === entry.selector) ||
          item.selector === entry.selector);
      const alreadyLocked = currentLocks.elements.some(matchesEntry);
      const nextElements = alreadyLocked
        ? currentLocks.elements.filter((item) => !matchesEntry(item))
        : [
            ...currentLocks.elements,
            {
              frameId: entry.frameId,
              ...(entry.dcId ? { dcId: entry.dcId } : {}),
              selector: entry.selector,
              ...(entry.label ? { label: entry.label } : {}),
              lockedAt: new Date().toISOString(),
            },
          ];
      const nextLocks: ArtifactLocks = {
        ...currentLocks,
        elements: nextElements,
      };
      try {
        const res = await client.upsertArtifactLocks(
          selectedProjectId,
          selectedArtifactId,
          nextLocks,
        );
        setArtifactDetail((prev) => (prev ? { ...prev, locks: res.locks } : prev));
        setSelectedElement((prev) =>
          prev &&
          prev.frameId === entry.frameId &&
          ((entry.dcId && prev.dcId === entry.dcId) || prev.selector === entry.selector)
            ? { ...prev, isLocked: !alreadyLocked }
            : prev,
        );
        showCanvasNotice(
          alreadyLocked ? t('canvas.noticeElementUnlocked') : t('canvas.noticeElementLocked'),
        );
      } catch (err) {
        console.error('Failed to update element lock:', err);
        setDialogError(sanitizeErrorForUser(err, 'save', localeRef.current));
      }
    },
    [client, selectedProjectId, selectedArtifactId, artifactDetail, showCanvasNotice, t],
  );

  const handleRenameArtifact = async (
    projectId: string,
    artifact: ArtifactMeta,
    nextTitle: string,
  ) => {
    if (!client) {
      throw new Error('Daemon not connected');
    }
    const trimmed = nextTitle.trim();
    if (!trimmed) {
      return;
    }
    const res = await client.updateArtifactMeta(projectId, artifact.id, { title: trimmed });
    await refreshProjects(client);
    if (selectedProjectId === projectId && selectedArtifactId === artifact.id) {
      setArtifactDetail((prev) => (prev ? { ...prev, meta: res.meta } : prev));
    }
  };

  const handleDuplicateArtifact = async (projectId: string, artifact: ArtifactMeta) => {
    if (!client || busyAction) {
      return;
    }
    setBusyAction(true);
    setDialogError(null);
    try {
      await client.duplicateArtifact(projectId, artifact.id);
      await refreshProjects(client);
    } catch (err) {
      console.error('Failed to duplicate artifact:', err);
      setDialogError(sanitizeErrorForUser(err, 'duplicate-artifact', locale));
      throw err;
    } finally {
      setBusyAction(false);
    }
  };

  const handleMoveArtifact = async (
    sourceProjectId: string,
    artifact: ArtifactMeta,
    targetProjectId: string,
  ) => {
    if (!client || busyAction || sourceProjectId === targetProjectId) {
      return;
    }
    setBusyAction(true);
    setDialogError(null);
    try {
      const moved = await client.moveArtifact(sourceProjectId, artifact.id, {
        targetProjectId,
      });
      migrateMovedTab(
        makeTabKey(sourceProjectId, artifact.id),
        targetProjectId,
        moved.meta,
      );
      await refreshProjects(client);
    } catch (err) {
      console.error('Failed to move artifact:', err);
      setDialogError(sanitizeErrorForUser(err, 'move-artifact', locale));
      throw err;
    } finally {
      setBusyAction(false);
    }
  };

  const handleArchiveArtifact = async (
    projectId: string,
    artifact: ArtifactMeta,
  ): Promise<ArchiveArtifactResult> => {
    if (!client) {
      throw new Error('Daemon not connected');
    }
    setBusyAction(true);
    try {
      const result = await client.archiveArtifact(projectId, artifact.id);
      closeTab(makeTabKey(projectId, artifact.id));
      await refreshProjects(client);
      return result;
    } catch (err) {
      console.error('Failed to archive artifact:', err);
      setDialogError(sanitizeErrorForUser(err, 'archive-artifact', locale));
      throw err;
    } finally {
      setBusyAction(false);
    }
  };

  const handleUnarchiveArtifact = async (
    projectId: string,
    artifact: ArtifactMeta,
    options?: { openAfterRestore?: boolean; suppressErrorDialog?: boolean },
  ): Promise<void> => {
    if (!client) {
      throw new Error('Daemon not connected');
    }
    setBusyAction(true);
    try {
      await client.unarchiveArtifact(projectId, artifact.id);
      await refreshProjects(client);
      if (options?.openAfterRestore) {
        handleOpenArtifactFromHome(projectId, artifact.id);
      }
    } catch (err) {
      console.error('Failed to unarchive artifact:', err);
      if (!options?.suppressErrorDialog) {
        setDialogError(sanitizeErrorForUser(err, 'unarchive-artifact', locale));
      }
      throw err;
    } finally {
      setBusyAction(false);
    }
  };

  const handleDeleteArtifact = async (projectId: string, artifact: ArtifactMeta) => {
    if (!client) {
      throw new Error('Daemon not connected');
    }
    await client.deleteArtifact(projectId, artifact.id);
    closeTab(makeTabKey(projectId, artifact.id));
    await refreshProjects(client);
  };

  const handleImportSubmit = async (
    projectTarget: { projectId: string; createName?: string },
    input: ImportArtifactInput,
  ) => {
    if (!client) {
      throw new Error('Daemon not connected');
    }
    if (projectTarget.createName) {
      await client.createProject({
        id: projectTarget.projectId,
        name: projectTarget.createName,
      });
    }
    const result = await client.importArtifact(projectTarget.projectId, input);
    await refreshProjects(client);
    openOrFocus({
      projectId: projectTarget.projectId,
      artifactId: result.meta.id,
      title: result.meta.title,
      kind: (result.meta as PolymorphicArtifactMeta).kind,
    });
    setIsFullWindow(false);
  };

  const handleCreateComment = useCallback(
    async (anchor: CommentAnchor, body: string) => {
      if (!client || !selectedProjectId || !selectedArtifactId) {
        return;
      }
      if (artifactDetail?.meta.locked) {
        showCanvasNotice(t('canvas.noticeCommentArtifactLocked'));
        return;
      }
      const frameId = anchor.frameId?.trim();
      if (frameId && artifactDetail?.locks?.frames.includes(frameId)) {
        showCanvasNotice(t('canvas.noticeCommentPageLocked', { frameId }));
        return;
      }
      if (
        frameId &&
        artifactDetail?.locks?.elements.some(
          (le) =>
            le.frameId === frameId &&
            ((le.dcId && anchor.dcId && le.dcId === anchor.dcId) ||
              (le.selector && anchor.selector && le.selector === anchor.selector)),
        )
      ) {
        showCanvasNotice(t('canvas.noticeCommentElementLocked'));
        return;
      }
      try {
        const res = await client.createComment(selectedProjectId, selectedArtifactId, { anchor, body });
        setArtifactDetail((prev) => {
          if (!prev) {
            return prev;
          }
          const exists = prev.comments.some((c) => c.id === res.comment.id);
          return {
            ...prev,
            comments: exists
              ? prev.comments.map((c) => (c.id === res.comment.id ? res.comment : c))
              : [...prev.comments, res.comment],
          };
        });
        setShowOpenComments(true);
        setHighlightedCommentId(res.comment.id);
        setNotesOpen(true);
      } catch (err) {
        console.error('Failed to create comment:', err);
        setDialogError(sanitizeErrorForUser(err, 'comment', localeRef.current));
        throw err;
      }
    },
    [
      client,
      selectedProjectId,
      selectedArtifactId,
      artifactDetail,
      showCanvasNotice,
      beginSelfMutation,
      loadWorkspaceFonts,
    ],
  );

  const handleToggleCommentStatus = async (comment: CommentItem) => {
    if (!client || !selectedProjectId || !selectedArtifactId) {
      return;
    }
    try {
      const nextStatus = comment.status === 'resolved' ? 'open' : 'resolved';
      const res = await client.updateComment(selectedProjectId, selectedArtifactId, comment.id, {
        status: nextStatus,
      });
      setArtifactDetail((prev) =>
        prev
          ? {
              ...prev,
              comments: prev.comments.map((c) => (c.id === res.comment.id ? res.comment : c)),
            }
          : prev,
      );
      if (
        highlightedCommentId === comment.id &&
        ((nextStatus === 'resolved' && !showResolvedComments) ||
          (nextStatus === 'open' && !showOpenComments))
      ) {
        setHighlightedCommentId(null);
      }
    } catch (err) {
      console.error('Failed to update comment status:', err);
      setDialogError(sanitizeErrorForUser(err, 'comment', locale));
    }
  };

  const flushPendingStyleOpsToLatestHtml = useCallback(() => {
    const snap = latestHtmlRef.current;
    if (!snap || pendingStyleOpsRef.current.size === 0) {
      return;
    }
    const mergedUnpersisted = mergePendingStyleOps(
      unpersistedStyleOpsRef.current.values(),
      pendingStyleOpsRef.current.values(),
      { projectId: snap.projectId, artifactId: snap.artifactId },
    );
    unpersistedStyleOpsRef.current.clear();
    for (const op of mergedUnpersisted) {
      unpersistedStyleOpsRef.current.set(`${op.frameId}::${op.selector}`, op);
    }

    let nextHtml = snap.html;
    for (const op of pendingStyleOpsRef.current.values()) {
      if (op.projectId !== snap.projectId || op.artifactId !== snap.artifactId) {
        continue;
      }
      if (op.reset) {
        nextHtml = upsertStyleOverrideInArtifactHtml(
          nextHtml,
          op.frameId,
          op.selector,
          {},
          { reset: true },
        );
      }
      if (Object.keys(op.patch).length > 0) {
        nextHtml = upsertStyleOverrideInArtifactHtml(
          nextHtml,
          op.frameId,
          op.selector,
          op.patch,
        );
      }
    }
    pendingStyleOpsRef.current.clear();
    const baseline = styleUndoBaselineRef.current;
    styleUndoBaselineRef.current = null;
    if (baseline !== null && baseline !== nextHtml) {
      historyRef.current = pushHistory(historyRef.current, baseline);
      setHistoryCounts({
        undo: historyRef.current.past.length,
        redo: historyRef.current.future.length,
      });
    }
    latestHtmlRef.current = { ...snap, html: nextHtml };
  }, []);

  const persistLatestHtml = useCallback(
    async (opts?: { rebaseFromServer?: boolean }) => {
      const editVersionAtStart = styleEditSeqRef.current;
      flushPendingStyleOpsToLatestHtml();
      const snap = latestHtmlRef.current;
      const activeClient = clientRef.current;
      if (!activeClient || !snap) {
        return;
      }
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      const saveSeq = ++persistSeqRef.current;
      const styleOps = mergePendingStyleOps(
        unpersistedStyleOpsRef.current.values(),
        [],
        { projectId: snap.projectId, artifactId: snap.artifactId },
      );
      const diskBase =
        lastSyncedDiskRef.current &&
        lastSyncedDiskRef.current.projectId === snap.projectId &&
        lastSyncedDiskRef.current.artifactId === snap.artifactId
          ? lastSyncedDiskRef.current
          : null;

      setSaveState('saving');
      setSaveError(null);
      try {
        const result = await persistStyleEditsSafely({
          client: activeClient,
          projectId: snap.projectId,
          artifactId: snap.artifactId,
          localHtml: snap.html,
          localBaseUpdatedAt: diskBase?.updatedAt ?? null,
          localBaseHtml: diskBase?.html ?? snap.html,
          styleOps,
          rebaseFromServer: Boolean(opts?.rebaseFromServer),
          beginSelfMutation,
        });
        lastSelfSavedRef.current = {
          projectId: snap.projectId,
          artifactId: snap.artifactId,
          updatedAt: result.meta.updatedAt,
        };
        const key = makeTabKey(snap.projectId, snap.artifactId);
        if (tabStateRef.current.activeTab !== key || loadedArtifactKeyRef.current !== key) {
          patchSession(key, s => {
            if (!s.detail || s.workingHtml !== snap.html) return s;
            return {
              ...s, detail: { ...s.detail, meta: result.meta, html: result.finalHtml },
              workingHtml: result.finalHtml, lastSyncedHtml: result.finalHtml,
              lastSyncedUpdatedAt: result.meta.updatedAt, hasUnsavedEdits: false,
              pendingStyleOps: [], unpersistedStyleOps: [],
            };
          });
          return;
        }
        lastSyncedDiskRef.current = {
          projectId: snap.projectId,
          artifactId: snap.artifactId,
          updatedAt: result.meta.updatedAt,
          html: result.finalHtml,
        };
        const stillSameArtifact =
          latestHtmlRef.current?.projectId === snap.projectId &&
          latestHtmlRef.current?.artifactId === snap.artifactId;
        if (result.rebased && result.remoteDetail && stillSameArtifact) {
          const nextHistory = rebaseHistoryAfterExternalUpdate(
            result.remoteDetail.html,
            result.finalHtml,
          );
          historyRef.current = nextHistory;
          styleUndoBaselineRef.current =
            pendingStyleOpsRef.current.size > 0 ? result.finalHtml : null;
          setHistoryCounts({
            undo: nextHistory.past.length,
            redo: nextHistory.future.length,
          });
          latestHtmlRef.current = {
            projectId: snap.projectId,
            artifactId: snap.artifactId,
            html: result.finalHtml,
          };
          const detail = { ...result.remoteDetail, html: result.finalHtml, meta: result.meta };
          patchSession(key, s => ({ ...s, detail }));
        }
        const stillCurrentAndClean =
          persistSeqRef.current === saveSeq &&
          styleEditSeqRef.current === editVersionAtStart &&
          stillSameArtifact &&
          pendingStyleOpsRef.current.size === 0 &&
          saveTimerRef.current === null;
        if (stillCurrentAndClean) {
          unpersistedStyleOpsRef.current.clear();
          hasUnsavedStyleEditsRef.current = false;
          setSaveState('saved');
        }
      } catch (err) {
        console.error('Failed to persist artifact edits:', err);
        const stillCurrent =
          persistSeqRef.current === saveSeq &&
          latestHtmlRef.current?.projectId === snap.projectId &&
          latestHtmlRef.current?.artifactId === snap.artifactId;
        if (stillCurrent) {
          hasUnsavedStyleEditsRef.current = true;
          setSaveState('error');
          setSaveError(sanitizeErrorForUser(err, 'save', localeRef.current).message);
        }
      }
    },
    [flushPendingStyleOpsToLatestHtml, beginSelfMutation, tabStateRef, patchSession],
  );
  persistLatestHtmlRef.current = persistLatestHtml;

  useEffect(() => {
    const action = decideArtifactActionOnClientOrSelectionChange({
      hasClient: Boolean(client),
      selectedProjectId,
      selectedArtifactId,
      loadedArtifactKey: loadedArtifactKeyRef.current,
      hasUnsavedEdits: hasUnsavedStyleEditsRef.current,
      hasPendingStyleOps:
        pendingStyleOpsRef.current.size > 0 || unpersistedStyleOpsRef.current.size > 0,
      hasPendingSaveTimer: saveTimerRef.current !== null,
    });
    if (action === 'clear') {
      loadedArtifactKeyRef.current = null;
      hasUnsavedStyleEditsRef.current = false;
      unpersistedStyleOpsRef.current.clear();
      lastSyncedDiskRef.current = null;
      setArtifactDetail(null);
      setDsState(null);
      setActiveDsDoc(null);
      setLinkedAssets(null);
      return;
    }
    if (action === 'wait' || action === 'noop') {
      return;
    }
    if (action === 'flush-pending') {
      void persistLatestHtml({ rebaseFromServer: true });
      return;
    }

    // Check if the incoming tab already has a cached session (Core Guarantee #1)
    if (selectedProjectId && selectedArtifactId) {
      const targetKey = makeTabKey(selectedProjectId, selectedArtifactId);
      const cached = tabStateRef.current.sessions[targetKey];
      if (cached?.detail) {
        if (
          hasUnsavedStyleEditsRef.current ||
          pendingStyleOpsRef.current.size > 0 ||
          unpersistedStyleOpsRef.current.size > 0 ||
          saveTimerRef.current !== null
        ) {
          void persistLatestHtml({ rebaseFromServer: true });
        }
        loadedArtifactKeyRef.current = targetKey;
        historyRef.current = cached.history;
        setHistoryCounts({
          undo: cached.history.past.length,
          redo: cached.history.future.length,
        });
        pendingStyleOpsRef.current = new Map(
          cached.pendingStyleOps.map((op) => [`${op.frameId}::${op.selector}`, op]),
        );
        unpersistedStyleOpsRef.current = new Map(
          cached.unpersistedStyleOps.map((op) => [`${op.frameId}::${op.selector}`, op]),
        );
        hasUnsavedStyleEditsRef.current = cached.hasUnsavedEdits;
        styleUndoBaselineRef.current = null;
        const restoredHtml = cached.workingHtml ?? cached.detail.html;
        latestHtmlRef.current = {
          projectId: selectedProjectId,
          artifactId: selectedArtifactId,
          html: restoredHtml,
        };
        lastSyncedDiskRef.current = cached.lastSyncedUpdatedAt
          ? {
              projectId: selectedProjectId,
              artifactId: selectedArtifactId,
              updatedAt: cached.lastSyncedUpdatedAt,
              html: cached.lastSyncedHtml ?? cached.detail.html,
            }
          : null;
        if (restoredHtml !== cached.detail.html) {
          setArtifactDetail({ ...cached.detail, html: restoredHtml });
        }
        setZoom(cached.zoom);
        setFocusedFrameId(cached.focusedFrameId);
        setCanvasViewMode(cached.canvasViewMode);
        setSingleFitMode(cached.singleFitMode);
        setFrames(cached.frames);
        setPlayingFrameId(null);
        setSelectedElement(null);
        setSelectedFrameContainer(null);
        setSaveState('idle');
        setSaveError(null);
        setArtifactLoading(false);
        if (cached.detail.meta.kind === 'design-system') {
          void loadArtifactDesignSystem(selectedProjectId, selectedArtifactId);
        } else {
          setDsState(null);
        }
        void refreshLinkedAssets(selectedProjectId, selectedArtifactId);
        return;
      }
    }

    if (
      hasUnsavedStyleEditsRef.current ||
      pendingStyleOpsRef.current.size > 0 ||
      unpersistedStyleOpsRef.current.size > 0 ||
      saveTimerRef.current !== null
    ) {
      void persistLatestHtml({ rebaseFromServer: true });
    }
    void loadArtifact();
  }, [
    client,
    selectedProjectId,
    selectedArtifactId,
    loadArtifact,
    persistLatestHtml,
    tabStateRef,
    loadArtifactDesignSystem,
    refreshLinkedAssets,
  ]);

  // Keep the active tab's cached session synchronized so dirty dots & context sync stay live
  useEffect(() => {
    if (!selectedProjectId || !selectedArtifactId) {
      return;
    }
    const activeKey = makeTabKey(selectedProjectId, selectedArtifactId);
    if (loadedArtifactKeyRef.current !== activeKey || !artifactDetail) {
      return;
    }
    patchSession(activeKey, (prev) => ({
      ...prev,
      workingHtml: latestHtmlRef.current?.html ?? artifactDetail.html,
      lastSyncedUpdatedAt:
        lastSyncedDiskRef.current?.updatedAt ?? artifactDetail.meta.updatedAt,
      lastSyncedHtml: lastSyncedDiskRef.current?.html ?? artifactDetail.html,
      history: historyRef.current,
      pendingStyleOps: [...pendingStyleOpsRef.current.values()],
      unpersistedStyleOps: [...unpersistedStyleOpsRef.current.values()],
      hasUnsavedEdits: hasUnsavedStyleEditsRef.current,
      zoom,
      focusedFrameId,
      canvasViewMode,
      singleFitMode,
      frames,
    }));
  }, [
    selectedProjectId,
    selectedArtifactId,
    artifactDetail,
    historyCounts,
    saveState,
    zoom,
    focusedFrameId,
    canvasViewMode,
    singleFitMode,
    frames,
    patchSession,
  ]);

  const scheduleStyleSave = useCallback(() => {
    hasUnsavedStyleEditsRef.current = true;
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }
    setSaveState('saving');
    setSaveError(null);
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      void persistLatestHtml();
    }, 420);
  }, [persistLatestHtml]);

  const applyStylePatchToTarget = useCallback(
    (frameId: string, selector: string, patch: Record<string, string | null>) => {
      if (!currentProject || !artifactDetail || artifactDetail.meta.locked) {
        return;
      }
      iframeRef.current?.contentWindow?.postMessage(
        {
          type: '__studio_apply_element_style',
          frameId,
          selector,
          patch,
        },
        '*',
      );
      const mergeStyles = (
        prevStyles: ComputedElementStyles,
      ): ComputedElementStyles => {
        const next = { ...prevStyles } as Record<string, string | undefined>;
        for (const [k, v] of Object.entries(patch)) {
          if (v === null) {
            delete next[k];
          } else {
            next[k] = v;
          }
        }
        return next as unknown as ComputedElementStyles;
      };
      setSelectedElement((prev) =>
        prev && prev.frameId === frameId && prev.selector === selector
          ? {
              ...prev,
              hasOverrides: true,
              styles: mergeStyles(prev.styles),
            }
          : prev,
      );
      if (selector === 'frame') {
        setSelectedFrameContainer((prev) =>
          prev && prev.frameId === frameId && prev.styles
            ? { ...prev, styles: mergeStyles(prev.styles) }
            : prev,
        );
      }
      if (!latestHtmlRef.current) {
        latestHtmlRef.current = {
          projectId: currentProject.id,
          artifactId: artifactDetail.meta.id,
          html: artifactDetail.html,
        };
      }
      if (styleUndoBaselineRef.current === null) {
        styleUndoBaselineRef.current = latestHtmlRef.current.html;
      }
      const opKey = `${frameId}::${selector}`;
      const prevOp = pendingStyleOpsRef.current.get(opKey);
      styleEditSeqRef.current += 1;
      pendingStyleOpsRef.current.set(opKey, {
        projectId: currentProject.id,
        artifactId: artifactDetail.meta.id,
        frameId,
        selector,
        patch: prevOp ? { ...prevOp.patch, ...patch } : { ...patch },
        reset: Boolean(prevOp?.reset),
      });
      scheduleStyleSave();
    },
    [currentProject, artifactDetail, scheduleStyleSave],
  );

  const handleApplyElementStyle = useCallback(
    (patch: Record<string, string | null>) => {
      if (
        !selectedElement ||
        !currentProject ||
        !artifactDetail ||
        artifactDetail.meta.locked ||
        selectedElement.isLocked
      ) {
        return;
      }
      iframeRef.current?.contentWindow?.postMessage(
        {
          type: '__studio_preview_element_style',
          frameId: selectedElement.frameId,
          selector: selectedElement.selector,
          patch: null,
        },
        '*',
      );
      applyStylePatchToTarget(selectedElement.frameId, selectedElement.selector, patch);
    },
    [selectedElement, currentProject, artifactDetail, applyStylePatchToTarget],
  );

  const handlePreviewElementStyle = useCallback(
    (patch: Record<string, string> | null) => {
      if (
        !selectedElement ||
        !currentProject ||
        !artifactDetail ||
        artifactDetail.meta.locked ||
        selectedElement.isLocked
      ) {
        return;
      }
      iframeRef.current?.contentWindow?.postMessage(
        {
          type: '__studio_preview_element_style',
          frameId: selectedElement.frameId,
          selector: selectedElement.selector,
          patch,
        },
        '*',
      );
    },
    [selectedElement, currentProject, artifactDetail],
  );

  useEffect(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win || !selectedElement) return;
    return () => {
      win.postMessage(
        {
          type: '__studio_preview_element_style',
          frameId: selectedElement.frameId,
          selector: selectedElement.selector,
          patch: null,
        },
        '*',
      );
    };
  }, [selectedElement?.frameId, selectedElement?.selector, propertiesOpen]);

  const handleRemoveWorkspaceFont = useCallback(
    async (font: WorkspaceFontEntry) => {
      if (!client || !currentProject || font.scope === 'design-system') {
        return;
      }
      await client.removeFont(currentProject.id, font.id, {
        scope: font.scope,
        artifactId: font.artifactId,
      });
      await loadWorkspaceFonts(currentProject.id, selectedArtifactId);
    },
    [client, currentProject, selectedArtifactId, loadWorkspaceFonts],
  );

  const handleExportWorkspaceFont = useCallback(
    async (font: WorkspaceFontEntry) => {
      if (!currentProject || font.kind !== 'file') {
        return;
      }
      if (window.antielement?.exportWorkspaceFont) {
        const res = await window.antielement.exportWorkspaceFont({
          projectId: currentProject.id,
          fontId: font.id,
          family: font.family,
          scope: font.scope,
          artifactId: font.artifactId ?? selectedArtifactId ?? undefined,
          includeFamilyStyles: true,
        });
        if (!res.ok) {
          if (!res.canceled) {
            throw new Error(res.error || t('fontPicker.exportError'));
          }
          return;
        }
        if (res.filePath) {
          const filename = res.filePath.split(/[/\\]/).pop() ?? `${font.family}.zip`;
          showCanvasNotice(t('canvas.exportedNotice', { filename }));
        }
        return;
      }
      if (!daemonInfo) {
        throw new Error(t('fontPicker.exportError'));
      }
      const params = new URLSearchParams();
      params.set('scope', font.scope);
      params.set('includeFamilyStyles', '1');
      const artId = font.artifactId ?? selectedArtifactId;
      if (artId) params.set('artifactId', artId);
      const url = `http://${daemonInfo.host}:${daemonInfo.port}/api/projects/${encodeURIComponent(currentProject.id)}/fonts/${encodeURIComponent(font.id)}/export?${params.toString()}`;
      window.open(url, '_blank', 'noopener,noreferrer');
    },
    [currentProject, selectedArtifactId, daemonInfo, showCanvasNotice, t],
  );

  const handleResetElementStyle = useCallback(() => {
    if (
      !selectedElement ||
      !currentProject ||
      !artifactDetail ||
      artifactDetail.meta.locked ||
      selectedElement.isLocked
    ) {
      return;
    }
    iframeRef.current?.contentWindow?.postMessage(
      {
        type: '__studio_reset_element_style',
        frameId: selectedElement.frameId,
        selector: selectedElement.selector,
      },
      '*',
    );
    setSelectedElement((prev) => (prev ? { ...prev, hasOverrides: false } : prev));
    if (!latestHtmlRef.current) {
      latestHtmlRef.current = {
        projectId: currentProject.id,
        artifactId: artifactDetail.meta.id,
        html: artifactDetail.html,
      };
    }
    if (styleUndoBaselineRef.current === null) {
      styleUndoBaselineRef.current = latestHtmlRef.current.html;
    }
    const opKey = `${selectedElement.frameId}::${selectedElement.selector}`;
    styleEditSeqRef.current += 1;
    pendingStyleOpsRef.current.set(opKey, {
      projectId: currentProject.id,
      artifactId: artifactDetail.meta.id,
      frameId: selectedElement.frameId,
      selector: selectedElement.selector,
      patch: {},
      reset: true,
    });
    scheduleStyleSave();
  }, [selectedElement, currentProject, artifactDetail, scheduleStyleSave]);

  const exportFontCss = useMemo(() => buildBundledBuiltinFontFaceCss(), []);

  useEffect(() => {
    syncDocumentBuiltinFonts(document, {
      fontFaceCss: exportFontCss,
      stylesheetUrls: getBuiltinCdnStylesheetUrlsForSources([artifactDetail?.html]),
    });
  }, [exportFontCss, artifactDetail?.html]);

  useEffect(() => {
    if (!window.antielement?.onExportProgress) {
      return;
    }
    return window.antielement.onExportProgress((ev) => {
      setExportProgress(ev);
    });
  }, []);

  const captureActiveTabSnapshot = useCallback((): Partial<TabSessionState> | undefined => {
    const activeKey = tabStateRef.current.activeTab;
    if (activeKey === HOME_TAB_KEY || loadedArtifactKeyRef.current !== activeKey) {
      return undefined;
    }
    flushPendingStyleOpsToLatestHtml();
    if (
      hasUnsavedStyleEditsRef.current ||
      saveTimerRef.current !== null ||
      pendingStyleOpsRef.current.size > 0 ||
      unpersistedStyleOpsRef.current.size > 0
    ) {
      void persistLatestHtml();
    }
    return {
      workingHtml: latestHtmlRef.current?.html ?? artifactDetail?.html ?? null,
      lastSyncedUpdatedAt:
        lastSyncedDiskRef.current?.updatedAt ?? artifactDetail?.meta.updatedAt ?? null,
      lastSyncedHtml: lastSyncedDiskRef.current?.html ?? artifactDetail?.html ?? null,
      history: historyRef.current,
      pendingStyleOps: [...pendingStyleOpsRef.current.values()],
      unpersistedStyleOps: [...unpersistedStyleOpsRef.current.values()],
      hasUnsavedEdits: hasUnsavedStyleEditsRef.current,
      zoom,
      focusedFrameId,
      canvasViewMode,
      singleFitMode,
      frames,
    };
  }, [
    tabStateRef,
    flushPendingStyleOpsToLatestHtml,
    persistLatestHtml,
    artifactDetail,
    zoom,
    focusedFrameId,
    canvasViewMode,
    singleFitMode,
    frames,
  ]);

  const handleReturnHome = useCallback(() => {
    const snap = captureActiveTabSnapshot();
    setIsFullWindow(false);
    setPropertiesOpen(false);
    setSelectedElement(null);
    setSelectedFrameContainer(null);
    activateTab(HOME_TAB_KEY, snap);
  }, [captureActiveTabSnapshot, activateTab]);
  handleSwitchToHomeRef.current = handleReturnHome;

  const handleSelectTab = useCallback(
    (key: TabKey) => {
      if (tabStateRef.current.activeTab === key) {
        setIsFullWindow(false);
        return;
      }
      const snap = captureActiveTabSnapshot();
      setIsFullWindow(false);
      setPropertiesOpen(false);
      setNotesOpen(false);
      setSelectedElement(null);
      setSelectedFrameContainer(null);
      setActiveDsDoc(null);
      activateTab(key, snap);
    },
    [tabStateRef, captureActiveTabSnapshot, activateTab],
  );

  const handleCloseTab = useCallback(
    (key: TabKey) => {
      if (tabStateRef.current.activeTab === key) {
        if (
          hasUnsavedStyleEditsRef.current ||
          saveTimerRef.current !== null ||
          pendingStyleOpsRef.current.size > 0
        ) {
          void persistLatestHtml();
        }
        setIsFullWindow(false);
        setPropertiesOpen(false);
        setNotesOpen(false);
        setSelectedElement(null);
        setSelectedFrameContainer(null);
        setActiveDsDoc(null);
      }
      closeTab(key);
    },
    [tabStateRef, persistLatestHtml, closeTab],
  );
  handleCloseActiveTabRef.current = () => {
    const active = tabStateRef.current.activeTab;
    if (active !== HOME_TAB_KEY) {
      handleCloseTab(active);
    }
  };

  useEffect(() => {
    const flushPendingOnLeave = () => {
      if (hasPendingTweaksRef.current()) {
        void flushPendingTweaksRef.current?.();
      }
      if (
        hasUnsavedStyleEditsRef.current ||
        saveTimerRef.current !== null ||
        pendingStyleOpsRef.current.size > 0
      ) {
        void persistLatestHtml();
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushPendingOnLeave();
      }
    };
    window.addEventListener('blur', flushPendingOnLeave);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('blur', flushPendingOnLeave);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [persistLatestHtml]);

  const handleExportArtifact = useCallback(
    async (format: ExportFormat, targetFrameId?: string | null) => {
      if (!artifactDetail || !currentProject || exporting) {
        return;
      }
      if (!window.antielement?.exportArtifact) {
        setDialogError(
          sanitizeErrorForUser(new Error('Native export bridge unavailable'), 'export', localeRef.current),
        );
        return;
      }
      if (hasPendingTweaksRef.current()) {
        await flushPendingTweaksRef.current?.();
      }
      if (
        hasUnsavedStyleEditsRef.current ||
        saveTimerRef.current !== null ||
        pendingStyleOpsRef.current.size > 0
      ) {
        await persistLatestHtml();
      }
      const rawHtml = latestHtmlRef.current?.html ?? artifactDetail.html;
      const exportVendorScripts = client
        ? await resolveVendorScriptsForHtml(client.baseUrl, rawHtml, client.sessionToken)
        : activeVendorScripts;
      const { exportRawHtml, resolvedTargetId, exportFrames } = await buildArtifactExportPayload({
        format,
        rawHtml,
        artifactTitle: artifactDetail.meta.title,
        frames,
        targetFrameId,
        focusedFrameId,
        exportFontCss,
        combinedCanvasFontCss,
        workspaceFonts,
        workspaceStylesheetUrls: workspaceFontAssets.stylesheetUrls,
        linkedAssets,
        vendorScripts: exportVendorScripts,
      });

      setExporting(true);
      setExportProgress(null);
      setDialogError(null);
      try {
        const res = await window.antielement.exportArtifact({
          projectId: currentProject.id,
          artifactId: artifactDetail.meta.id,
          artifactTitle: artifactDetail.meta.title,
          format,
          rawHtml: exportRawHtml,
          frames: exportFrames,
          targetFrameId: resolvedTargetId,
          locale: localeRef.current,
        });
        if (!res.ok) {
          if (!res.canceled && res.error) {
            console.error('Artifact export error:', res.error);
            setDialogError({
              ...sanitizeErrorForUser(res.error, 'export', localeRef.current),
              onRetry: () => {
                void handleExportArtifact(format, targetFrameId);
              },
            });
          }
          return;
        }
        if (res.filePath) {
          const filename = res.filePath.split(/[\\/]/).pop() ?? res.filePath;
          const noticeText = t('canvas.exportedNotice', { filename });
          setExportNotice(noticeText);
          window.setTimeout(() => {
            setExportNotice((prev) => (prev === noticeText ? null : prev));
          }, 3000);
        }
      } catch (err) {
        console.error('Artifact export exception:', err);
        setDialogError({
          ...sanitizeErrorForUser(err, 'export', localeRef.current),
          onRetry: () => {
            void handleExportArtifact(format, targetFrameId);
          },
        });
      } finally {
        setExporting(false);
        setExportProgress(null);
      }
    },
    [
      artifactDetail,
      currentProject,
      exporting,
      persistLatestHtml,
      frames,
      exportFontCss,
      workspaceFonts,
      workspaceFontAssets,
      combinedCanvasFontCss,
      linkedAssets,
      focusedFrameId,
      client,
      activeVendorScripts,
    ],
  );

  const registerIframe = useCallback((el: HTMLIFrameElement | null) => {
    iframeRef.current = el;
  }, []);

  const handleViewportStateChange = useCallback(
    (state: {
      viewport?: TabSessionState['viewport'];
      zoom: number;
      focusedFrameId: string | null;
      viewMode: CanvasViewMode;
      singleFitMode: SingleFitMode;
      playingFrameId: string | null;
      frames?: CanvasFrameInfo[];
    }) => {
      const key = tabState.activeTab;
      if (key === HOME_TAB_KEY || key !== tabStateRef.current.activeTab) return;
      if (state.viewport) patchSession(key, s => ({ ...s, viewport: state.viewport }));
      setZoom((prev) => (Math.round(prev * 100) === Math.round(state.zoom * 100) ? prev : state.zoom));
      setFocusedFrameId(state.focusedFrameId);
      setCanvasViewMode(state.viewMode);
      setSingleFitMode(state.singleFitMode);
      setPlayingFrameId(state.playingFrameId);
      if (state.playingFrameId) {
        setToolMode('interact');
      }
      if (state.frames) {
        setFrames(state.frames);
        const pending = pendingOpenFrameRef.current;
        if (
          pending &&
          pending.projectId === selectedProjectIdRef.current &&
          pending.artifactId === selectedArtifactIdRef.current &&
          state.frames.some((f) => f.id === pending.frameId)
        ) {
          const targetFrameId = pending.frameId;
          pendingOpenFrameRef.current = null;
          sendCanvasCommand({ cmd: 'focus-frame', frameId: targetFrameId });
        }
      }
    },
    [sendCanvasCommand, tabState.activeTab, tabStateRef, patchSession],
  );

  const handlePinSelect = useCallback((commentId: string) => {
    setHighlightedCommentId(commentId);
    setPropertiesOpen(false);
    setNotesOpen(true);
  }, []);

  const handleElementSelect = useCallback((nextSel: SelectedElementInfo | null) => {
    setSelectedElement(nextSel);
    if (nextSel) {
      setSelectedFrameContainer(null);
    }
  }, []);

  const handleFrameContainerSelect = useCallback(
    (frame: SelectedFrameContainerState | null) => {
      setSelectedFrameContainer(frame);
      if (frame) {
        setSelectedElement(null);
      }
    },
    [],
  );

  const handleFrameStylesUpdated = useCallback(
    (frameId: string, styles: ComputedElementStyles) => {
      setSelectedFrameContainer((prev) =>
        prev && prev.frameId === frameId ? { ...prev, styles } : prev,
      );
    },
    [],
  );

  const handleSelectionLockChange = useCallback((isLocked: boolean) => {
    setSelectedElement((prev) => (prev ? { ...prev, isLocked } : prev));
  }, []);

  const handleSelectionRectChange = useCallback(
    ({
      rect,
      styles,
      hasOverrides,
    }: {
      rect: { left: number; top: number; width: number; height: number };
      styles?: SelectedElementInfo['styles'];
      hasOverrides?: boolean;
    }) => {
      setSelectedElement((prev) =>
        prev
          ? {
              ...prev,
              rect,
              styles: styles ?? prev.styles,
              hasOverrides: hasOverrides ?? prev.hasOverrides,
            }
          : prev,
      );
    },
    [],
  );

  const handleToggleProperties = useCallback(() => {
    setPreferredDrawerTab((prev) => ({ tab: 'element', seq: prev.seq + 1 }));
    setPropertiesOpen((prev) => {
      const next = !prev;
      if (next) setNotesOpen(false);
      return next;
    });
  }, []);

  const handleToggleTweaksDrawer = useCallback(() => {
    setPreferredDrawerTab((prev) => ({
      tab: tweaksController.hasTweaks ? 'tweaks' : 'element',
      seq: prev.seq + 1,
    }));
    setPropertiesOpen((prev) => {
      const next = !prev;
      if (next) setNotesOpen(false);
      return next;
    });
  }, [tweaksController.hasTweaks]);

  const handleEditModeAvailable = useCallback(
    (schema?: TweakSchemaMap | null) => {
      if (schema) {
        tweaksController.setTweakSchema(schema);
      }
    },
    [tweaksController],
  );

  const handleOpenFullWindow = useCallback((frame: CanvasFrameInfo) => {
    setFullWindowFrame({
      frameId: frame.id,
      title: frame.title,
      width: frame.width,
      height: frame.height,
    });
    setIsFullWindow(true);
  }, []);

  const handleExportArtboard = useCallback(
    (format: ExportFormat, frameId: string) => handleExportArtifact(format, frameId),
    [handleExportArtifact],
  );

  const getWorkingArtifactHtml = useCallback((): string | null => {
    if (!currentProject || !artifactDetail) return null;
    if (
      latestHtmlRef.current &&
      latestHtmlRef.current.projectId === currentProject.id &&
      latestHtmlRef.current.artifactId === artifactDetail.meta.id
    ) {
      flushPendingStyleOpsToLatestHtml();
      return latestHtmlRef.current.html;
    }
    return artifactDetail.html;
  }, [currentProject, artifactDetail, flushPendingStyleOpsToLatestHtml]);

  const persistMutatedHtml = useCallback(
    async (
      nextHtml: string,
      successNotice?: string,
      opts?: HtmlMutationOptions,
    ): Promise<boolean> => {
      const activeClient = clientRef.current;
      if (!activeClient || !currentProject || !artifactDetail) return false;
      const key = makeTabKey(currentProject.id, artifactDetail.meta.id);
      if (tabStateRef.current.activeTab !== key || loadedArtifactKeyRef.current !== key) return false;
      const syncedRefs = opts?.historyStep?.syncedRefs ?? opts?.sync?.after;
      if (syncedRefs && getWorkingArtifactHtml() !== opts?.beforeHtml) return false;
      // Compute the history for this tab before yielding. The active tab can change during the PUT.
      const nextHistory = opts?.historyStep?.nextState ?? (
        opts?.beforeHtml !== undefined && (opts.beforeHtml !== nextHtml || opts.sync)
          ? pushHistory(historyRef.current, opts.beforeHtml, opts.sync)
          : undefined
      );
      const editVersion = styleEditSeqRef.current;
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      persistSeqRef.current += 1;
      setSaveState('saving');
      setSaveError(null);
      try {
        const mutationId = beginSelfMutation();
        const saved = await activeClient.upsertArtifact(
          currentProject.id,
          artifactDetail.meta.id,
          {
            html: nextHtml,
            syncedRefs,
            expectedUpdatedAt: opts?.expectedUpdatedAt,
          },
          { mutationId },
        );
        if (tabStateRef.current.activeTab !== key || loadedArtifactKeyRef.current !== key) {
          patchSession(key, s => applyBackgroundHtmlSave(s, saved.meta, nextHtml, nextHistory));
          return true;
        }
        if (editVersion !== styleEditSeqRef.current) return true;
        pendingStyleOpsRef.current.clear();
        unpersistedStyleOpsRef.current.clear();
        styleUndoBaselineRef.current = null;
        hasUnsavedStyleEditsRef.current = false;
        lastSyncedDiskRef.current = {
          projectId: currentProject.id,
          artifactId: artifactDetail.meta.id,
          updatedAt: saved.meta.updatedAt,
          html: nextHtml,
        };
        if (nextHistory) {
          historyRef.current = nextHistory;
          setHistoryCounts({ undo: nextHistory.past.length, redo: nextHistory.future.length });
        }
        if (syncedRefs) void refreshLinkedAssets(currentProject.id, artifactDetail.meta.id);
        latestHtmlRef.current = {
          projectId: currentProject.id,
          artifactId: artifactDetail.meta.id,
          html: nextHtml,
        };
        lastSelfSavedRef.current = {
          projectId: currentProject.id,
          artifactId: artifactDetail.meta.id,
          updatedAt: saved.meta.updatedAt,
        };
        setArtifactDetail((prev) =>
          prev && prev.meta.id === artifactDetail.meta.id
            ? { ...prev, html: nextHtml, meta: saved.meta }
            : prev,
        );
        setSelectedElement(null);
        setSelectedFrameContainer(null);
        setSaveState('saved');
        if (successNotice) {
          showCanvasNotice(successNotice);
        }
        return true;
      } catch (err) {
        if (tabStateRef.current.activeTab !== key) return false;
        const msg = err instanceof Error ? err.message : String(err);
        if (/locked/i.test(msg)) {
          showCanvasNotice(msg);
        } else {
          setSaveState('error');
          setSaveError(sanitizeErrorForUser(err, 'save', localeRef.current).message);
        }
        return false;
      }
    },
    [client, currentProject, artifactDetail, showCanvasNotice, beginSelfMutation, getWorkingArtifactHtml,
      tabStateRef, patchSession, setArtifactDetail, refreshLinkedAssets],
  );

  const canPasteForTarget = useCallback(
    (targetKind: 'artifact' | 'frame' | 'element'): boolean => {
      if (!copiedCanvasItem) return false;
      if (copiedCanvasItem.kind === 'frame') {
        return targetKind === 'frame';
      }
      return targetKind === 'frame' || targetKind === 'element';
    },
    [copiedCanvasItem],
  );

  const canDeleteContextTarget = useCallback(
    (menu: CanvasContextMenuState): boolean => {
      if (menu.artifactLocked || menu.frameLocked || menu.isLocked) return false;
      if (menu.targetKind === 'artifact') return false;
      if (menu.targetKind === 'frame') {
        const total = Math.max(1, menu.totalFrames ?? frames.length);
        const hasLockedChildren = Boolean(
          artifactDetail?.locks?.elements.some((le) => le.frameId === menu.frameId),
        );
        return total > 1 && !hasLockedChildren;
      }
      return Boolean(menu.frameId && menu.selector && menu.selector !== 'frame');
    },
    [frames.length, artifactDetail?.locks?.elements],
  );

  const handleCanvasContextAction = useCallback(
    async (action: CanvasContextAction, menu: CanvasContextMenuState) => {
      if (!artifactDetail || !currentProject) return;

      const isLockedTarget = menu.artifactLocked || menu.frameLocked || menu.isLocked;
      const frameId = menu.frameId ?? frames[0]?.id ?? 'main';

      if (action === 'toggle-lock') {
        if (
          artifactDetail.meta.kind === 'design-system' ||
          menu.targetKind === 'artifact' ||
          menu.artifactLocked
        ) {
          await handleToggleArtifactLock(currentProject.id, artifactDetail.meta);
          return;
        }
        if (menu.targetKind === 'frame' && menu.frameId) {
          await handleToggleFrameLock(menu.frameId);
          return;
        }
        if (menu.targetKind === 'element' && menu.frameId && menu.selector) {
          await handleToggleElementLock({
            frameId: menu.frameId,
            selector: menu.selector,
            dcId: menu.dcId,
            label: menu.label,
          });
          return;
        }
        return;
      }

      if (action === 'copy-png') {
        if (copyingPngRef.current) return;
        if (!window.antielement?.copyPngToClipboard) {
          showCanvasNotice(
            sanitizeErrorForUser(new Error('Native clipboard bridge unavailable'), 'export', localeRef.current).message,
          );
          return;
        }
        const rawHtml = getWorkingArtifactHtml();
        if (!rawHtml) return;
        const targetMeta = frames.find((f) => f.id === frameId) ?? {
          id: frameId,
          title: menu.frameTitle || frameId,
          width: 1440,
          height: 900,
        };
        const copyVendorScripts = client
          ? await resolveVendorScriptsForHtml(client.baseUrl, rawHtml, client.sessionToken)
          : activeVendorScripts;
        const fullHtml = buildFullWindowHtml(rawHtml, frameId, exportFontCss, {
          workspaceFontCss: workspaceFontAssets.fontFaceCss,
          stylesheetUrls: mergeStylesheetUrls(
            workspaceFontAssets.stylesheetUrls,
            getBuiltinCdnStylesheetUrlsForSources([rawHtml]),
          ),
          vendorScripts: copyVendorScripts,
          motionContext: 'static-output',
        });
        copyingPngRef.current = true;
        setCopyingPng(true);
        try {
          const res = await window.antielement.copyPngToClipboard({
            frame: {
              id: targetMeta.id,
              title: targetMeta.title,
              width: targetMeta.width,
              height: targetMeta.height,
              html: fullHtml,
            },
            scale: 2,
            ...(menu.targetKind === 'element' && menu.elementRect
              ? { clipRect: menu.elementRect }
              : {}),
          });
          if (!res.ok) {
            showCanvasNotice(res.error || t('contextMenu.copyPngFailed'));
          } else {
            showCanvasNotice(t('contextMenu.copiedPng'));
          }
        } catch (err) {
          showCanvasNotice(
            err instanceof Error ? err.message : t('contextMenu.copyPngFailed'),
          );
        } finally {
          copyingPngRef.current = false;
          setCopyingPng(false);
        }
        return;
      }

      if (action === 'copy-html') {
        const rawHtml = getWorkingArtifactHtml();
        if (!rawHtml) return;
        let htmlText = '';
        if (menu.targetKind === 'element' && menu.selector && menu.selector !== 'frame') {
          htmlText =
            extractElementOuterHtml(rawHtml, frameId, menu.selector) ?? menu.outerHtml ?? '';
        } else {
          const [wsAssets, builtinAssets, copyVendorScripts] = await Promise.all([
            buildEmbeddedWorkspaceFontAssets(workspaceFonts),
            buildEmbeddedBuiltinFontAssetsForHtml(rawHtml),
            client
              ? resolveVendorScriptsForHtml(client.baseUrl, rawHtml, client.sessionToken)
              : Promise.resolve(activeVendorScripts),
          ]);
          htmlText = inlineVendorScriptsForStandaloneHtml(
            buildFullWindowHtml(rawHtml, frameId, builtinAssets.fontFaceCss, {
              workspaceFontCss: wsAssets.fontFaceCss,
              stylesheetUrls: mergeStylesheetUrls(
                wsAssets.stylesheetUrls,
                builtinAssets.stylesheetUrls,
              ),
              vendorScripts: copyVendorScripts,
              motionContext: 'standalone',
            }),
            copyVendorScripts,
          );
        }
        if (!htmlText) {
          showCanvasNotice(t('contextMenu.dynamicElementUnavailable'));
          return;
        }
        try {
          await navigator.clipboard.writeText(htmlText);
          showCanvasNotice(t('contextMenu.copiedHtml'));
        } catch {
          showCanvasNotice(t('contextMenu.copyFailed'));
        }
        return;
      }

      if (action === 'copy-properties') {
        if (!menu.styles) return;
        setCopiedProperties(extractCopyableStyleProperties(menu.styles));
        showCanvasNotice(t('contextMenu.copiedProperties'));
        return;
      }

      if (isLockedTarget) {
        showCanvasNotice(t('contextMenu.lockedNotice'));
        return;
      }

      if (action === 'paste-properties') {
        if (!copiedProperties) return;
        const sel = menu.targetKind === 'element' && menu.selector ? menu.selector : 'frame';
        applyStylePatchToTarget(frameId, sel, copiedProperties);
        showCanvasNotice(t('contextMenu.pastedProperties'));
        return;
      }

      if (action === 'flip-h' || action === 'flip-v') {
        if (!menu.styles) return;
        const sel = menu.targetKind === 'element' && menu.selector ? menu.selector : 'frame';
        const patch = computeToggleFlipPatch(
          menu.styles.transform,
          action === 'flip-h' ? 'horizontal' : 'vertical',
        );
        applyStylePatchToTarget(frameId, sel, patch);
        return;
      }

      if (action === 'swap-fill-stroke') {
        if (!menu.styles) return;
        const sel = menu.targetKind === 'element' && menu.selector ? menu.selector : 'frame';
        const patch = computeSwapFillAndStrokePatch(menu.styles);
        applyStylePatchToTarget(frameId, sel, patch);
        return;
      }

      const rawHtml = getWorkingArtifactHtml();
      if (!rawHtml) return;

      if (action === 'copy') {
        if (menu.targetKind === 'frame') {
          const block = extractFrameBlock(rawHtml, frameId);
          if (!block) {
            showCanvasNotice(t('contextMenu.dynamicPageUnavailable'));
            return;
          }
          setCopiedCanvasItem({ kind: 'frame', payload: block });
          try {
            await navigator.clipboard.writeText(block.blockHtml);
          } catch {
            // Non-fatal: in-app clipboard state is already updated.
          }
          showCanvasNotice(t('contextMenu.copiedPage'));
          return;
        }
        if (menu.targetKind === 'element' && menu.selector) {
          const snippet =
            extractElementOuterHtml(rawHtml, frameId, menu.selector) ?? menu.outerHtml ?? '';
          if (!snippet) {
            showCanvasNotice(t('contextMenu.dynamicElementUnavailable'));
            return;
          }
          setCopiedCanvasItem({ kind: 'element', html: snippet });
          try {
            await navigator.clipboard.writeText(snippet);
          } catch {
            // Non-fatal.
          }
          showCanvasNotice(t('contextMenu.copiedElement'));
          return;
        }
        return;
      }

      if (action === 'cut') {
        if (!canDeleteContextTarget(menu)) {
          showCanvasNotice(t('contextMenu.cannotDeleteLastPage'));
          return;
        }
        if (menu.targetKind === 'frame') {
          const block = extractFrameBlock(rawHtml, frameId);
          const del = deleteFrameInHtml(rawHtml, frameId);
          if (!block || !del.ok) {
            showCanvasNotice(t('contextMenu.dynamicPageUnavailable'));
            return;
          }
          setCopiedCanvasItem({ kind: 'frame', payload: block });
          await persistMutatedHtml(del.html, t('contextMenu.cutDone'), {
            clearSelection: true,
            beforeHtml: rawHtml,
          });
          return;
        }
        if (menu.targetKind === 'element' && menu.selector) {
          const snippet =
            extractElementOuterHtml(rawHtml, frameId, menu.selector) ?? menu.outerHtml ?? '';
          const del = deleteElementInHtml(rawHtml, frameId, menu.selector);
          if (!snippet || !del.ok) {
            showCanvasNotice(t('contextMenu.dynamicElementUnavailable'));
            return;
          }
          setCopiedCanvasItem({ kind: 'element', html: snippet });
          await persistMutatedHtml(del.html, t('contextMenu.cutDone'), {
            clearSelection: true,
            beforeHtml: rawHtml,
          });
          return;
        }
        return;
      }

      if (action === 'paste') {
        if (!copiedCanvasItem) return;
        if (copiedCanvasItem.kind === 'frame') {
          if (menu.targetKind !== 'frame') return;
          const res = pasteFrameBlockInHtml(
            rawHtml,
            frameId,
            copiedCanvasItem.payload,
            t('contextMenu.copySuffix'),
          );
          if (!res.ok) {
            showCanvasNotice(
              res.reason === 'format-mismatch'
                ? t('contextMenu.pasteFormatMismatch')
                : t('contextMenu.dynamicPageUnavailable'),
            );
            return;
          }
          await persistMutatedHtml(res.html, t('contextMenu.pasted'), { beforeHtml: rawHtml });
          return;
        }
        const targetSel = menu.targetKind === 'element' && menu.selector ? menu.selector : 'frame';
        const res = pasteElementInHtml(rawHtml, frameId, targetSel, copiedCanvasItem.html);
        if (!res.ok) {
          showCanvasNotice(t('contextMenu.dynamicElementUnavailable'));
          return;
        }
        await persistMutatedHtml(res.html, t('contextMenu.pasted'), { beforeHtml: rawHtml });
        return;
      }

      if (action === 'duplicate') {
        if (menu.targetKind === 'frame') {
          const res = duplicateFrameInHtml(rawHtml, frameId, t('contextMenu.copySuffix'));
          if (!res.ok) {
            showCanvasNotice(t('contextMenu.dynamicPageUnavailable'));
            return;
          }
          await persistMutatedHtml(res.html, t('contextMenu.duplicated'), { beforeHtml: rawHtml });
          return;
        }
        if (menu.targetKind === 'element' && menu.selector) {
          const res = duplicateElementInHtml(rawHtml, frameId, menu.selector);
          if (!res.ok) {
            showCanvasNotice(t('contextMenu.dynamicElementUnavailable'));
            return;
          }
          await persistMutatedHtml(res.html, t('contextMenu.duplicated'), { beforeHtml: rawHtml });
          return;
        }
        return;
      }

      if (action === 'move-first' || action === 'move-last') {
        const pos = action === 'move-first' ? 'first' : 'last';
        if (menu.targetKind === 'frame') {
          const res = moveFrameInHtml(rawHtml, frameId, pos);
          if (!res.ok) {
            showCanvasNotice(t('contextMenu.dynamicPageUnavailable'));
            return;
          }
          if (res.changed) {
            await persistMutatedHtml(
              res.html,
              pos === 'first' ? t('contextMenu.movedFirst') : t('contextMenu.movedLast'),
              { beforeHtml: rawHtml },
            );
          }
          return;
        }
        if (menu.targetKind === 'element' && menu.selector) {
          const res = moveElementInHtml(rawHtml, frameId, menu.selector, pos);
          if (!res.ok) {
            showCanvasNotice(t('contextMenu.dynamicElementUnavailable'));
            return;
          }
          if (res.changed) {
            await persistMutatedHtml(
              res.html,
              pos === 'first' ? t('contextMenu.movedFirst') : t('contextMenu.movedLast'),
              { beforeHtml: rawHtml },
            );
          }
          return;
        }
        return;
      }

      if (action === 'wrap-flex' || action === 'wrap-grid') {
        const layout = action === 'wrap-flex' ? 'flex' : 'grid';
        if (menu.targetKind === 'frame') {
          const res = wrapFrameContentsInHtml(rawHtml, frameId, layout);
          if (!res.ok) {
            showCanvasNotice(t('contextMenu.dynamicPageUnavailable'));
            return;
          }
          await persistMutatedHtml(
            res.html,
            layout === 'flex' ? t('contextMenu.wrappedFlex') : t('contextMenu.wrappedGrid'),
            { beforeHtml: rawHtml },
          );
          return;
        }
        if (menu.targetKind === 'element' && menu.selector) {
          const res = wrapElementInHtml(rawHtml, frameId, menu.selector, layout);
          if (!res.ok) {
            showCanvasNotice(t('contextMenu.dynamicElementUnavailable'));
            return;
          }
          await persistMutatedHtml(
            res.html,
            layout === 'flex' ? t('contextMenu.wrappedFlex') : t('contextMenu.wrappedGrid'),
            { clearSelection: true, beforeHtml: rawHtml },
          );
          return;
        }
        return;
      }

      if (action === 'delete') {
        if (!canDeleteContextTarget(menu)) {
          showCanvasNotice(t('contextMenu.cannotDeleteLastPage'));
          return;
        }
        if (menu.targetKind === 'frame') {
          const res = deleteFrameInHtml(rawHtml, frameId);
          if (!res.ok) {
            showCanvasNotice(
              res.reason === 'last-frame'
                ? t('contextMenu.cannotDeleteLastPage')
                : t('contextMenu.dynamicPageUnavailable'),
            );
            return;
          }
          await persistMutatedHtml(res.html, t('contextMenu.deleted'), {
            clearSelection: true,
            beforeHtml: rawHtml,
          });
          return;
        }
        if (menu.targetKind === 'element' && menu.selector) {
          const res = deleteElementInHtml(rawHtml, frameId, menu.selector);
          if (!res.ok) {
            showCanvasNotice(t('contextMenu.dynamicElementUnavailable'));
            return;
          }
          await persistMutatedHtml(res.html, t('contextMenu.deleted'), {
            clearSelection: true,
            beforeHtml: rawHtml,
          });
        }
      }
    },
    [
      artifactDetail,
      currentProject,
      frames,
      handleToggleArtifactLock,
      handleToggleFrameLock,
      handleToggleElementLock,
      getWorkingArtifactHtml,
      exportFontCss,
      showCanvasNotice,
      t,
      copiedProperties,
      applyStylePatchToTarget,
      canDeleteContextTarget,
      persistMutatedHtml,
      copiedCanvasItem,
    ],
  );

  const handleHistoryAction = useCallback(
    async (action: 'undo' | 'redo') => {
      const now = Date.now();
      if (now - lastHistoryTriggerRef.current < 80) {
        return;
      }
      lastHistoryTriggerRef.current = now;

      if (
        historyBusyRef.current ||
        viewModeRef.current !== 'canvas' ||
        !artifactDetail ||
        !currentProject
      ) {
        return;
      }
      if (artifactDetail.meta.locked) {
        showCanvasNotice(t('canvas.noticeArtifactLockedUnlockFirst'));
        return;
      }
      const currentHtml = getWorkingArtifactHtml();
      if (!currentHtml) return;

      const step =
        action === 'undo'
          ? popUndo(historyRef.current, currentHtml)
          : popRedo(historyRef.current, currentHtml);
      if (!step) {
        return;
      }

      historyBusyRef.current = true;
      try {
        await persistMutatedHtml(
          step.targetHtml,
          action === 'undo' ? t('canvas.undone') : t('canvas.redone'),
          {
            beforeHtml: currentHtml,
            historyStep: step,
            expectedUpdatedAt: lastSyncedDiskRef.current?.updatedAt ?? artifactDetail.meta.updatedAt,
          },
        );
      } finally {
        historyBusyRef.current = false;
      }
    },
    [artifactDetail, currentProject, getWorkingArtifactHtml, persistMutatedHtml, showCanvasNotice, t],
  );
  handleHistoryActionRef.current = handleHistoryAction;

  useEffect(() => {
    if (!window.antielement?.onHistoryAction) {
      return;
    }
    return window.antielement.onHistoryAction((action) => {
      const activeEl = document.activeElement as HTMLElement | null;
      const tag = activeEl?.tagName?.toLowerCase() ?? '';
      if (
        tag === 'input' ||
        tag === 'textarea' ||
        tag === 'select' ||
        Boolean(activeEl?.isContentEditable)
      ) {
        void window.antielement?.nativeEditAction?.(action);
        return;
      }
      void handleHistoryActionRef.current(action);
    });
  }, []);

  const handleCanvasShortcut = useCallback(
    (action: CanvasShortcutAction) => {
      if (action === 'undo' || action === 'redo') {
        void handleHistoryAction(action);
        return;
      }
      if (!artifactDetail) return;
      if (selectedElement) {
        const frameIdx = frames.findIndex((f) => f.id === selectedElement.frameId);
        void handleCanvasContextAction(action, {
          targetKind: 'element',
          frameId: selectedElement.frameId,
          frameTitle: frames[frameIdx]?.title ?? selectedElement.frameId,
          frameIndex: frameIdx,
          totalFrames: Math.max(1, frames.length),
          selector: selectedElement.selector,
          dcId: selectedElement.dcId,
          label: selectedElement.label,
          styles: selectedElement.styles,
          isLocked: Boolean(selectedElement.isLocked),
          frameLocked: Boolean(artifactDetail.locks?.frames.includes(selectedElement.frameId)),
          artifactLocked: Boolean(artifactDetail.meta.locked),
          x: 0,
          y: 0,
        });
        return;
      }
      if (selectedFrameContainer) {
        const frameIdx = frames.findIndex((f) => f.id === selectedFrameContainer.frameId);
        void handleCanvasContextAction(action, {
          targetKind: 'frame',
          frameId: selectedFrameContainer.frameId,
          frameTitle: selectedFrameContainer.frameTitle,
          frameIndex: frameIdx,
          totalFrames: Math.max(1, frames.length),
          styles: selectedFrameContainer.styles,
          isLocked: selectedFrameContainer.isLocked,
          frameLocked: selectedFrameContainer.isLocked,
          artifactLocked: Boolean(artifactDetail.meta.locked),
          x: 0,
          y: 0,
        });
      }
    },
    [
      artifactDetail,
      selectedElement,
      selectedFrameContainer,
      frames,
      handleCanvasContextAction,
      handleHistoryAction,
    ],
  );
  handleCanvasShortcutRef.current = handleCanvasShortcut;

  const handleDeleteComment = async (commentId: string) => {
    if (!client || !selectedProjectId || !selectedArtifactId) {
      return;
    }
    try {
      await client.deleteComment(selectedProjectId, selectedArtifactId, commentId);
      setArtifactDetail((prev) =>
        prev ? { ...prev, comments: prev.comments.filter((c) => c.id !== commentId) } : prev,
      );
    } catch (err) {
      console.error('Failed to delete comment:', err);
      setDialogError(sanitizeErrorForUser(err, 'comment', locale));
    }
  };

  const openCommentsCount = useMemo(
    () => (artifactDetail?.comments ?? []).filter((c) => c.status === 'open').length,
    [artifactDetail],
  );
  const commentVisibility = useMemo(
    () => ({ showOpen: showOpenComments, showResolved: showResolvedComments }),
    [showOpenComments, showResolvedComments],
  );

  const currentArtifactMeta = useMemo(
    () => currentProject?.artifacts.find((a) => a.id === selectedArtifactId) ?? null,
    [currentProject, selectedArtifactId],
  );

  const isDesignSystemArtifact =
    (artifactDetail?.meta.kind ?? currentArtifactMeta?.kind) === 'design-system';

  const isArtifactLocked = Boolean(
    artifactDetail?.meta.locked ?? currentArtifactMeta?.locked,
  );

  const activeMeta = artifactDetail?.meta ?? currentArtifactMeta;
  const isDesignSystemLocked = Boolean(
    dsState?.locked || (currentProject && activeMeta && isDesignSystemArtifactLocked(currentProject, activeMeta)),
  );

  const lockedPrimaryDsMeta = useMemo(
    () =>
      currentProject?.primaryDesignSystemId
        ? currentProject.artifacts.find(
            (a) => a.id === currentProject.primaryDesignSystemId && a.kind === 'design-system',
          ) ?? null
        : null,
    [currentProject],
  );

  const isProjectRootDesignMdLocked = Boolean(
    currentProject && isProjectDesignSystemLocked(currentProject),
  );

  const handleSelectDsCanvasFrame = useCallback(
    (frameId: string) => {
      setActiveDsDoc(null);
      sendCanvasCommand({ cmd: 'select-frame', frameId });
    },
    [sendCanvasCommand],
  );

  const handleOpenDsOverview = useCallback(() => {
    setActiveDsDoc(null);
    sendCanvasCommand({ cmd: 'set-view-mode', viewMode: 'overview' });
  }, [sendCanvasCommand]);

  const handleOpenDsDoc = useCallback((doc: DesignSystemDocEntry) => {
    setActiveDsDoc({
      id: doc.id,
      title: doc.title,
      path: doc.path,
      format: doc.format,
      content: doc.content,
      frameId: doc.frameId,
    });
  }, []);

  const handleOpenProjectDesignMd = useCallback(() => {
    setActiveDsDoc({
      id: 'project-design-md',
      title: 'DESIGN.md',
      path: 'DESIGN.md',
      format: 'markdown',
      content: dsState?.projectDesignMd ?? '',
      isProjectDesignMd: true,
    });
  }, [dsState?.projectDesignMd]);

  const handleOpenDsFile = useCallback(
    async (file: DesignSystemFileEntry) => {
      if (!client || !selectedProjectId || !selectedArtifactId) return;
      const docId = `file:${file.path}`;
      const format: ActiveDesignSystemDoc['format'] =
        file.kind === 'markdown'
          ? 'markdown'
          : file.kind === 'svg'
            ? 'svg'
            : file.kind === 'font' || file.kind === 'image' || file.kind === 'other'
              ? 'binary'
              : 'code';
      setActiveDsDoc({
        id: docId,
        title: file.path.split('/').pop() || file.path,
        path: file.path,
        format,
        content: '',
        loading: true,
      });
      try {
        const payload = await client.getDesignSystemFile(
          selectedProjectId,
          file.path,
          selectedArtifactId,
        );
        setActiveDsDoc({
          id: docId,
          title: file.path.split('/').pop() || file.path,
          path: payload.path,
          format,
          content: payload.content,
          mimeType: payload.mimeType,
          encoding: payload.encoding,
        });
      } catch (err) {
        setActiveDsDoc({
          id: docId,
          title: file.path.split('/').pop() || file.path,
          path: file.path,
          format,
          content: '',
          error: err instanceof Error ? err.message : 'Failed to load file',
        });
      }
    },
    [
      client,
      selectedProjectId,
      selectedArtifactId,
      artifactDetail,
      showCanvasNotice,
      beginSelfMutation,
      loadWorkspaceFonts,
    ],
  );

  const handleSaveDesignMd = useCallback(
    async (nextContent: string) => {
      if (!client || !selectedProjectId) return;
      if (isProjectRootDesignMdLocked) {
        showCanvasNotice(t('canvas.noticeDsLockedEditMd'));
        throw new Error('Design System is locked.');
      }
      await client.upsertDesignSystem(selectedProjectId, nextContent);
      setDsState((prev) => (prev ? { ...prev, projectDesignMd: nextContent } : prev));
      setActiveDsDoc((prev) =>
        prev?.isProjectDesignMd ? { ...prev, content: nextContent } : prev,
      );
    },
    [client, selectedProjectId, isProjectRootDesignMdLocked, showCanvasNotice, t],
  );

  const handleCommitDsToken = useCallback(
    async (patch: DesignSystemTokenPatch) => {
      if (!client || !selectedProjectId || !selectedArtifactId) return;
      if (isDesignSystemLocked) {
        showCanvasNotice(t('canvas.noticeDsLockedEditTokens'));
        return;
      }
      try {
        const mutationId = beginSelfMutation();
        const res = await client.patchDesignSystemToken(
          selectedProjectId,
          selectedArtifactId,
          patch,
          { mutationId },
        );
        lastSelfSavedRef.current = {
          projectId: selectedProjectId,
          artifactId: selectedArtifactId,
          updatedAt: res.updatedAt,
        };
        setDsState((prev) => (prev ? { ...prev, package: res.package } : prev));
        setSaveState('saved');
        setSaveError(null);
        if (patch.kind === 'type' && patch.family) {
          void loadWorkspaceFonts(selectedProjectId, selectedArtifactId);
        }
      } catch (err) {
        console.error('Failed to persist design system token:', err);
        setSaveState('error');
        setSaveError(sanitizeErrorForUser(err, 'save', localeRef.current).message);
      }
    },
    [
      client,
      selectedProjectId,
      selectedArtifactId,
      artifactDetail,
      showCanvasNotice,
      beginSelfMutation,
      loadWorkspaceFonts,
    ],
  );

  const activeFrameLabel = useMemo(() => {
    if (!focusedFrameId) {
      return frames[0]?.title ?? t('canvas.overviewFallback');
    }
    return frames.find((f) => f.id === focusedFrameId)?.title ?? focusedFrameId;
  }, [frames, focusedFrameId, t]);

  const visibleAgentActivity = useMemo(() => {
    if (!agentActivity) return null;
    if (
      dismissedActivityKey &&
      dismissedActivityKey === `${agentActivity.id}:${agentActivity.phase}`
    ) {
      return null;
    }
    return agentActivity;
  }, [agentActivity, dismissedActivityKey]);

  const activeCanvasActivity = useMemo(() => {
    if (!visibleAgentActivity || !selectedProjectId || !selectedArtifactId) {
      return null;
    }
    if (visibleAgentActivity.projectId !== selectedProjectId) {
      return null;
    }
    if (
      visibleAgentActivity.artifactId &&
      visibleAgentActivity.artifactId !== selectedArtifactId
    ) {
      return null;
    }
    return visibleAgentActivity;
  }, [visibleAgentActivity, selectedProjectId, selectedArtifactId]);

  const changelogDialog = (
    <ChangelogDialog
      open={changelogOpen}
      onClose={() => setChangelogOpen(false)}
      updateState={updateState}
      onCheckUpdates={handleCheckUpdates}
      onDownloadUpdate={handleDownloadUpdate}
      onCancelDownload={handleCancelUpdateDownload}
      onInstallUpdate={handleInstallUpdate}
      onOpenReleasePage={handleOpenReleasePage}
    />
  );

  const activeArtifactKind = normalizeArtifactKind(
    (artifactDetail?.meta as PolymorphicArtifactMeta | undefined)?.kind ??
      (currentArtifactMeta as PolymorphicArtifactMeta | undefined)?.kind,
  );

  const onHighlightNewComment = useCallback((commentId: string) => {
    if (tabState.activeTab !== tabStateRef.current.activeTab) return;
    setShowOpenComments(true);
    setHighlightedCommentId(commentId);
    setNotesOpen(true);
  }, [tabState.activeTab, tabStateRef]);

  const {
    syncingRefs,
    workbenchBusy,
    handleUpdateArtifactRefs,
    handleSyncOutdatedRefs,
    handleSaveWorkbenchPayload,
    handleInvokeWorkbenchDomainOp,
    handleToggleWorkbenchItemLock,
    handleCreateWorkbenchItemComment,
    handleExportCustomWorkbench,
  } = useWorkbenchController({
    client,
    currentProject,
    artifactDetail,
    activeArtifactKind,
    localeRef,
    lastSelfSavedRef,
    beginSelfMutation,
    setArtifactDetail,
    setProjects,
    refreshProjects,
    refreshLinkedAssets,
    getWorkingArtifactHtml,
    persistMutatedHtml,
    showCanvasNotice,
    setDialogError,
    onHighlightNewComment,
  });

  if (statusLoading) {
    return <HomeSkeleton />;
  }

  if (statusError) {
    return (
      <>
        <HomeSkeleton />
        <ErrorDialog
          open
          error={statusError}
          dismissible={false}
          retrying={statusLoading}
          retryLabel={t('canvas.startServiceAndRetry')}
          onRetry={() => void bootstrapConnection()}
        />
      </>
    );
  }

  if (viewMode === 'full-window' && artifactDetail) {
    return (
      <>
        <FullWindowView
          artifactId={`${currentProject?.id ?? 'proj'}/${artifactDetail.meta.id}`}
          frameId={fullWindowFrame.frameId}
          frameTitle={fullWindowFrame.title || artifactDetail.meta.title}
          frameWidth={fullWindowFrame.width}
          frameHeight={fullWindowFrame.height}
          html={artifactDetail.html}
          workspaceFontCss={combinedCanvasFontCss}
          workspaceStylesheetUrls={workspaceFontAssets.stylesheetUrls}
          vendorScripts={activeVendorScripts}
          vendorScriptsReady={vendorScriptsReady}
          liveTweakEdits={tweaksController.tweakState?.effectiveValues ?? null}
          registerIframe={(el) => {
            fullWindowIframeRef.current = el;
          }}
          fitMode={fullWindowFit}
          onFitModeChange={setFullWindowFit}
          onExit={() => setIsFullWindow(false)}
          onDownload={() =>
            void handleExportArtifact('frame-html', fullWindowFrame.frameId)
          }
        />
        <ErrorDialog
          open={Boolean(dialogError)}
          error={dialogError}
          retryLabel={dialogError?.retryLabel}
          onRetry={dialogError?.onRetry}
          onClose={() => setDialogError(null)}
        />
        {changelogDialog}
      </>
    );
  }

  const ActiveCustomWorkbench = isCustomWorkbenchKind(activeArtifactKind)
    ? getWorkbenchComponent(activeArtifactKind)
    : null;

  return (
    <TooltipProvider delayDuration={240}>
      <div className="ae-view-in flex h-screen w-screen flex-col overflow-hidden bg-background text-foreground">
        {/* Row 1: Persistent 42px Multi-Tab Studio Topbar */}
        <StudioTabBar
          projects={projects}
          tabs={tabState.tabs}
          activeTab={tabState.activeTab}
          dirtyTabKeys={dirtyTabKeys}
          wsConnected={wsConnected}
          daemonPort={daemonInfo?.port}
          hostsStatus={hostsStatus}
          agentActivity={visibleAgentActivity}
          updateState={updateState}
          onSelectHome={handleReturnHome}
          onSelectTab={handleSelectTab}
          onCloseTab={handleCloseTab}
          onOpenHostsGuide={() => {
            setSetupCheckError(null);
            setInstallNotice(null);
            setSetupOpen(true);
          }}
          onOpenChangelog={() => setChangelogOpen(true)}
        />

        {viewMode === 'home' ? (
          <HomeView
            embeddedInShell
            projects={projects}
            wsConnected={wsConnected}
            daemonPort={daemonInfo?.port}
            daemonBaseUrl={client?.baseUrl}
            daemonSessionToken={client?.sessionToken}
            trustedWorkspaces={trustedWorkspaces}
            deniedWorkspaces={deniedWorkspaces}
            hostsStatus={hostsStatus}
            agentActivity={visibleAgentActivity}
            updateState={updateState}
            busyAction={busyAction}
            onOpenArtifact={handleOpenArtifactFromHome}
            onTogglePin={handleTogglePin}
            onToggleLock={handleToggleArtifactLock}
            onArchiveArtifact={handleArchiveArtifact}
            onUnarchiveArtifact={handleUnarchiveArtifact}
            onRenameArtifact={handleRenameArtifact}
            onDuplicateArtifact={handleDuplicateArtifact}
            onMoveArtifact={handleMoveArtifact}
            onDeleteArtifact={handleDeleteArtifact}
            onCreateProject={handleCreateProject}
            onUpdateProjectWorkspaces={handleUpdateProjectWorkspaces}
            onToggleWorkspaceTrust={handleToggleWorkspaceTrust}
            onCreateStarterArtifact={handleCreateStarterArtifact}
            onOpenImport={(file) => {
              setDroppedImportFile(file ?? null);
              setImportOpen(true);
            }}
            onOpenCapture={() => setCaptureOpen(true)}
            onOpenHostsGuide={() => {
              setSetupCheckError(null);
              setInstallNotice(null);
              setSetupOpen(true);
            }}
            onOpenChangelog={() => setChangelogOpen(true)}
          />
        ) : (
          <>
            {/* Row 2: Active Artifact Workbench Header (hidden on Home tab) */}
            <WorkbenchHeader
              projects={projects}
              currentProject={currentProject}
              currentArtifactMeta={currentArtifactMeta as PolymorphicArtifactMeta | null}
              artifactDetail={artifactDetail as PolymorphicArtifactDetail | null}
              outdatedRefs={linkedAssets?.outdatedRefs}
              syncingRefs={syncingRefs}
              busyAction={busyAction}
              isArtifactLocked={isArtifactLocked}
              dsSidebarOpen={dsSidebarOpen}
              onToggleDsSidebar={() => setDsSidebarOpen((v) => !v)}
              onOpenArtifactTab={handleOpenArtifactFromHome}
              onCreateProject={handleCreateProject}
              onUpdateArtifactRefs={handleUpdateArtifactRefs}
              onSyncOutdatedRef={(item) => handleSyncOutdatedRefs([item])}
              onSyncAllOutdatedRefs={handleSyncOutdatedRefs}
              onToggleArtifactLock={() => {
                if (currentProject && (artifactDetail?.meta ?? currentArtifactMeta)) {
                  void handleToggleArtifactLock(
                    currentProject.id,
                    (artifactDetail?.meta ?? currentArtifactMeta)!,
                  );
                }
              }}
              frames={frames}
              focusedFrameId={focusedFrameId}
              activeFrameLabel={activeFrameLabel}
              canvasViewMode={canvasViewMode}
              singleFitMode={singleFitMode}
              playingFrameId={playingFrameId}
              toolMode={toolMode}
              onSelectToolMode={setToolMode}
              zoom={zoom}
              historyCounts={historyCounts}
              onHistoryAction={(action) => void handleHistoryAction(action)}
              onSendCanvasCommand={sendCanvasCommand}
              exporting={exporting}
              exportProgress={exportProgress}
              onExportCanvas={(format) => handleExportArtifact(format)}
              onExportCustomWorkbench={
                ActiveCustomWorkbench ? handleExportCustomWorkbench : undefined
              }
              propertiesOpen={propertiesOpen}
              hasTweaks={tweaksController.hasTweaks}
              overriddenTweaksCount={tweaksController.overriddenCount}
              hasTweakConflicts={tweaksController.tweakConflicts.length > 0}
              onToggleTweaks={handleToggleTweaksDrawer}
              notesOpen={notesOpen}
              openCommentsCount={openCommentsCount}
              showOpenComments={showOpenComments}
              onToggleNotes={() => {
                setNotesOpen((prev) => {
                  const next = !prev;
                  if (next) setPropertiesOpen(false);
                  return next;
                });
              }}
            />

            {/* Elevated Concentric Stage (Canvas OR Native React Custom Workbench) */}
            <div className="flex min-h-0 flex-1 overflow-hidden">
              {isDesignSystemArtifact && dsSidebarOpen && currentProject && artifactDetail ? (
                <DesignSystemSidebar
                  projectId={currentProject.id}
                  artifactId={artifactDetail.meta.id}
                  artifactTitle={artifactDetail.meta.title}
                  locked={isDesignSystemLocked}
                  dsState={dsState}
                  loading={dsLoading}
                  frames={frames}
                  focusedFrameId={focusedFrameId}
                  activeDocId={activeDsDoc?.id ?? null}
                  onSelectCanvasFrame={handleSelectDsCanvasFrame}
                  onOpenOverview={handleOpenDsOverview}
                  onOpenDoc={handleOpenDsDoc}
                  onOpenProjectDesignMd={handleOpenProjectDesignMd}
                  onOpenFile={(file) => void handleOpenDsFile(file)}
                />
              ) : null}

              <main
                className={
                  ActiveCustomWorkbench
                    ? 'ae-window-stage relative min-h-0 flex-1 overflow-hidden bg-surface'
                    : canvasViewMode === 'single'
                      ? 'relative min-h-0 flex-1 overflow-hidden border-t border-border bg-surface'
                      : isDesignSystemArtifact && dsSidebarOpen
                        ? 'ae-dot-stage ae-window-stage ae-window-stage--with-sidebar relative min-h-0 flex-1 overflow-hidden bg-surface'
                        : 'ae-dot-stage ae-window-stage relative min-h-0 flex-1 overflow-hidden bg-surface'
                }
              >
                {exportNotice || canvasNotice ? (
                  <div className="ae-glass ae-toast-in absolute top-3 left-1/2 z-40 flex -translate-x-1/2 items-center gap-2 rounded-lg border border-border-strong px-3 py-1.5 text-[12px] font-medium text-foreground shadow-lg">
                    <Icon
                      icon={exportNotice ? 'heroicons:check-circle' : 'lucide:lock'}
                      className={`h-4 w-4 ${exportNotice ? 'text-success' : 'text-amber-600'}`}
                    />
                    <span>{exportNotice ?? canvasNotice}</span>
                  </div>
                ) : null}

                {!currentProject || !selectedArtifactId ? (
                  <div className="flex h-full w-full items-center justify-center p-6">
                    <div className="ae-glass ae-dialog-in w-full max-w-[400px] rounded-2xl border border-border-strong p-5 text-center shadow-[var(--ae-shadow-float)]">
                      <h2 className="text-[14px] font-semibold text-foreground">
                        {t('canvas.noArtifactSelected')}
                      </h2>
                      <p className="mt-1.5 text-[12.5px] text-muted-foreground">
                        {t('canvas.noArtifactDesc')}
                      </p>
                      <div className="mt-4 flex justify-center">
                        <Button variant="primary" onClick={handleReturnHome}>
                          {t('canvas.backToHome')}
                        </Button>
                      </div>
                    </div>
                  </div>
                ) : artifactLoading && !artifactDetail ? (
                  <div
                    className="ae-dot-stage h-full w-full"
                    aria-label={t('canvas.loadingArtifactAria')}
                  />
                ) : artifactDetail && ActiveCustomWorkbench ? (
                  <ActiveCustomWorkbench
                    key={tabState.activeTab}
                    project={currentProject}
                    detail={
                      artifactDetail as ArtifactDetail & {
                        payload?: Record<string, unknown> | null;
                      }
                    }
                    daemonBaseUrl={client?.baseUrl}
                    daemonSessionToken={client?.sessionToken}
                    locked={isArtifactLocked}
                    busy={busyAction || workbenchBusy}
                    highlightedCommentId={highlightedCommentId}
                    onSavePayload={handleSaveWorkbenchPayload}
                    onInvokeDomainOp={handleInvokeWorkbenchDomainOp}
                    onToggleItemLock={handleToggleWorkbenchItemLock}
                    onCreateItemComment={handleCreateWorkbenchItemComment}
                    onOpenCommentsDrawer={() => setNotesOpen(true)}
                    onNotify={showCanvasNotice}
                    onRegisterSelfMutation={registerSelfMutation}
                  />
                ) : artifactDetail ? (
                  <ArtifactViewport
                    key={tabState.activeTab}
                    initialViewport={tabState.sessions[tabState.activeTab]?.viewport}
                    artifactId={`${currentProject.id}/${artifactDetail.meta.id}`}
                    html={artifactDetail.html}
                    updatedAt={tabState.sessions[tabState.activeTab]?.lastSyncedUpdatedAt ?? artifactDetail.meta.updatedAt}
                    incremental={tabState.sessions[tabState.activeTab]?.incrementalUpdatedAt === artifactDetail.meta.updatedAt}
                    isDesignSystem={isDesignSystemArtifact}
                    artifactLocked={isArtifactLocked}
                    locks={artifactDetail.locks ?? { frames: [], elements: [] }}
                    toolMode={toolMode}
                    studioTheme={studioTheme}
                    comments={artifactDetail.comments}
                    commentVisibility={commentVisibility}
                    highlightedCommentId={highlightedCommentId}
                    selectedElement={selectedElement}
                    propertiesOpen={propertiesOpen}
                    workspaceFontCss={combinedCanvasFontCss}
                    workspaceStylesheetUrls={workspaceFontAssets.stylesheetUrls}
                    workspaceFonts={workspaceFonts}
                    pageFonts={pageFonts}
                    systemFonts={systemFonts}
                    fontsLoading={fontsLoading}
                    vendorScripts={activeVendorScripts}
                    vendorScriptsReady={vendorScriptsReady}
                    vendorLibs={artifactDetail.vendorLibs}
                    liveTweakEdits={tweaksController.tweakState?.effectiveValues ?? null}
                    onInstallVendorLib={handleInstallVendorLib}
                    onExportWorkspaceFont={handleExportWorkspaceFont}
                    onRemoveWorkspaceFont={handleRemoveWorkspaceFont}
                    totalFrames={Math.max(1, frames.length)}
                    frames={frames}
                    agentActivity={activeCanvasActivity}
                    onDismissAgentActivity={() => {
                      if (activeCanvasActivity) {
                        setDismissedActivityKey(
                          `${activeCanvasActivity.id}:${activeCanvasActivity.phase}`,
                        );
                      }
                    }}
                    exporting={exporting}
                    exportProgress={exportProgress}
                    canPasteForTarget={canPasteForTarget}
                    hasCopiedProperties={Boolean(copiedProperties)}
                    copyingPng={copyingPng}
                    canDeleteContextTarget={canDeleteContextTarget}
                    registerIframe={registerIframe}
                    onViewportStateChange={handleViewportStateChange}
                    onPinSelect={handlePinSelect}
                    onElementSelect={handleElementSelect}
                    onFrameContainerSelect={handleFrameContainerSelect}
                    onFrameStylesUpdated={handleFrameStylesUpdated}
                    onContextAction={(action, menu) =>
                      void handleCanvasContextAction(action, menu)
                    }
                    onCanvasShortcut={handleCanvasShortcut}
                    onSelectionLockChange={handleSelectionLockChange}
                    onSelectionRectChange={handleSelectionRectChange}
                    onApplyElementStyle={handleApplyElementStyle}
                    onDsTokenCommit={handleCommitDsToken}
                    onToggleProperties={handleToggleProperties}
                    onToggleArtifactLock={() =>
                      void handleToggleArtifactLock(currentProject.id, artifactDetail.meta)
                    }
                    onToggleFrameLock={(fid) => void handleToggleFrameLock(fid)}
                    onToggleElementLock={(entry) => void handleToggleElementLock(entry)}
                    onLockBlockedNotice={showCanvasNotice}
                    onEditModeAvailable={handleEditModeAvailable}
                    onEditModeSetKeys={tweaksController.setTweaks}
                    onPageFontsChange={setPageFonts}
                    onOpenFullWindow={handleOpenFullWindow}
                    onExportArtboard={handleExportArtboard}
                    onCreateComment={handleCreateComment}
                  />
                ) : null}

                {activeDsDoc && !ActiveCustomWorkbench ? (
                  <DesignSystemDocViewer
                    doc={activeDsDoc}
                    locked={
                      activeDsDoc.isProjectDesignMd
                        ? isProjectRootDesignMdLocked
                        : isDesignSystemLocked
                    }
                    onUnlock={
                      currentProject
                        ? activeDsDoc.isProjectDesignMd
                          ? lockedPrimaryDsMeta?.locked
                            ? () =>
                                void handleToggleArtifactLock(
                                  currentProject.id,
                                  lockedPrimaryDsMeta,
                                )
                            : currentProject.designSystemLocked && client
                              ? () => {
                                  void client
                                    .updateProject(currentProject.id, {
                                      designSystemLocked: false,
                                    })
                                    .then(() => refreshProjects(client));
                                }
                              : undefined
                          : artifactDetail
                            ? () =>
                                void handleToggleArtifactLock(
                                  currentProject.id,
                                  artifactDetail.meta,
                                )
                            : undefined
                        : undefined
                    }
                    onClose={() => setActiveDsDoc(null)}
                    onJumpToFrame={(fid) => handleSelectDsCanvasFrame(fid)}
                    onSaveDesignMd={
                      activeDsDoc.isProjectDesignMd ? handleSaveDesignMd : undefined
                    }
                    onRetryLoad={
                      activeDsDoc.id.startsWith('file:') && dsState?.package
                        ? () => {
                            const match = dsState.package?.files.find(
                              (f) => f.path === activeDsDoc.path,
                            );
                            if (match) void handleOpenDsFile(match);
                          }
                        : undefined
                    }
                  />
                ) : null}

                {propertiesOpen && artifactDetail && currentProject && !ActiveCustomWorkbench ? (
                  <PropertiesDrawer
                    selection={selectedElement}
                    artifactLocked={isArtifactLocked}
                    saveState={saveState}
                    saveError={saveError}
                    workspaceFonts={workspaceFonts}
                    pageFonts={pageFonts}
                    systemFonts={systemFonts}
                    fontsLoading={fontsLoading}
                    preferredTab={preferredDrawerTab.tab}
                    preferredTabSeq={preferredDrawerTab.seq}
                    tweaks={{
                      tweakState: tweaksController.tweakState,
                      schema: tweaksController.tweakSchema,
                      locked: isArtifactLocked,
                      saveState: tweaksController.tweakSaveState,
                      saveError: tweaksController.tweakSaveError,
                      conflicts: tweaksController.tweakConflicts,
                      onSetTweaks: tweaksController.setTweaks,
                      onResetTweaks: tweaksController.resetTweaks,
                      onResolveConflict: tweaksController.resolveConflict,
                      onDismissDeletedConflict: tweaksController.dismissDeletedConflict,
                      onDismissIncompatibleOverride: tweaksController.dismissIncompatibleOverride,
                      onReplay: () =>
                        sendCanvasCommand({
                          cmd: 'replay-frame',
                          frameId: playingFrameId ?? focusedFrameId,
                        }),
                      onRetrySave: tweaksController.retrySaveTweaks,
                    }}
                    onApplyStyle={handleApplyElementStyle}
                    onPreviewStyle={handlePreviewElementStyle}
                    onExportWorkspaceFont={handleExportWorkspaceFont}
                    onRemoveWorkspaceFont={handleRemoveWorkspaceFont}
                    onResetElement={handleResetElementStyle}
                    onToggleLock={
                      selectedElement
                        ? () =>
                            void handleToggleElementLock({
                              frameId: selectedElement.frameId,
                              selector: selectedElement.selector,
                              dcId: selectedElement.dcId,
                              label: selectedElement.label,
                            })
                        : undefined
                    }
                    onRetrySave={() => void persistLatestHtml()}
                    onClose={() => setPropertiesOpen(false)}
                  />
                ) : null}

                {notesOpen && artifactDetail && currentProject ? (
                  <NotesDrawer
                    projectId={currentProject.id}
                    projectName={currentProject.name}
                    artifactId={artifactDetail.meta.id}
                    artifactTitle={artifactDetail.meta.title}
                    artifactKind={activeArtifactKind}
                    comments={artifactDetail.comments}
                    showOpen={showOpenComments}
                    showResolved={showResolvedComments}
                    onToggleShowOpen={() => setShowOpenComments((prev) => !prev)}
                    onToggleShowResolved={() => setShowResolvedComments((prev) => !prev)}
                    highlightedCommentId={highlightedCommentId}
                    onClose={() => setNotesOpen(false)}
                    onSelectComment={(comment) => {
                      setHighlightedCommentId(comment.id);
                      if (comment.anchor.frameId) {
                        sendCanvasCommand({
                          cmd: 'focus-frame',
                          frameId: comment.anchor.frameId,
                        });
                      }
                    }}
                    onToggleCommentStatus={handleToggleCommentStatus}
                    onDeleteComment={handleDeleteComment}
                  />
                ) : null}
              </main>
            </div>
          </>
        )}

        <ImportDialog
          open={importOpen}
          projects={projects}
          initialFile={droppedImportFile}
          defaultProjectId={selectedProjectId ?? projects[0]?.id ?? null}
          onClose={() => {
            setImportOpen(false);
            setDroppedImportFile(null);
          }}
          onImport={handleImportSubmit}
        />
        <BrowserCaptureDialog
          open={captureOpen}
          daemonPort={daemonInfo?.port}
          onClose={() => setCaptureOpen(false)}
        />
        <AiHostsSetupDialog
          open={setupOpen}
          hosts={hostsStatus}
          diagnostics={daemonDiagnostics}
          checking={setupChecking}
          installingHost={installingHost}
          uninstallingHost={uninstallingHost}
          restartingDaemon={restartingDaemon}
          checkError={setupCheckError}
          installNotice={installNotice}
          onRecheck={handleRecheckHosts}
          onInstallPlugin={handleInstallPlugin}
          onUninstallPlugin={handleUninstallPlugin}
          onRestartDaemon={handleRestartDaemon}
          onClose={() => setSetupOpen(false)}
        />
        <ErrorDialog
          open={Boolean(dialogError)}
          error={dialogError}
          retryLabel={dialogError?.retryLabel}
          onRetry={dialogError?.onRetry}
          onClose={() => setDialogError(null)}
        />
        {changelogDialog}
      </div>
    </TooltipProvider>
  );
};

export default App;
