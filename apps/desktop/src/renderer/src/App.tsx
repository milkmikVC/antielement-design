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
  ArtifactKind,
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
  ExportFormat,
  ExportProgressEvent,
  ImportArtifactInput,
  ProjectManifest,
  WorkspaceFontEntry,
} from '@antielement/shared';
import { connectDaemonWs, createDaemonClient, type DaemonClient } from './api/daemonClient';
import {
  buildBundledBuiltinFontFaceCss,
  buildEmbeddedBuiltinFontAssetsForHtml,
  getBuiltinCdnStylesheetUrlsForSources,
  mergeStylesheetUrls,
  syncDocumentBuiltinFonts,
} from './lib/builtinFontsRuntime';
import { AiHostsSetupDialog } from './components/AiHostsSetupDialog';
import { ArtifactExportPopover } from './components/ArtifactExportPopover';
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
import { LanguageSwitcher } from './components/LanguageSwitcher';
import { NotesDrawer } from './components/NotesDrawer';
import { PropertiesDrawer, type SaveState } from './components/PropertiesDrawer';
import { Button } from './components/ui/button';
import { Input } from './components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from './components/ui/popover';
import { HomeSkeleton } from './components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './components/ui/tooltip';
import { useI18n } from './i18n';
import { getShortcutLabel, getTitlebarPaddingClass } from './lib/platform';
import {
  createEmptyHistory,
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
import { buildFullWindowHtml, buildFullWindowHtmlBatch } from './lib/singleCanvasRuntime';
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

  const [viewMode, setViewMode] = useState<StudioViewMode>('home');
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusError, setStatusError] = useState<UserFacingError | null>(null);
  const [daemonInfo, setDaemonInfo] = useState<DaemonInfo | null>(null);
  const [wsConnected, setWsConnected] = useState(false);

  const [projects, setProjects] = useState<ProjectManifest[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [selectedArtifactId, setSelectedArtifactId] = useState<string | null>(null);
  const [artifactDetail, setArtifactDetail] = useState<ArtifactDetail | null>(null);
  const [artifactLoading, setArtifactLoading] = useState(false);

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

  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [frameMenuOpen, setFrameMenuOpen] = useState(false);
  const [zoomMenuOpen, setZoomMenuOpen] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');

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

  const beginSelfMutation = useCallback((): string => {
    const id =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `mut-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    selfMutationIdsRef.current.add(id);
    window.setTimeout(() => {
      selfMutationIdsRef.current.delete(id);
    }, 30_000);
    return id;
  }, []);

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

  const refreshProjects = useCallback(async (c: DaemonClient) => {
    const list = await c.listProjects();
    setProjects(list);
    setSelectedProjectId((prev) => {
      if (prev && list.some((p) => p.id === prev)) {
        return prev;
      }
      return list[0]?.id ?? null;
    });
  }, []);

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
        setSelectedProjectId((prev) => {
          if (prev && snap.projects.some((p) => p.id === prev)) {
            return prev;
          }
          return snap.projects[0]?.id ?? null;
        });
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

  useEffect(() => {
    if (!currentProject) {
      setSelectedArtifactId(null);
      setArtifactDetail(null);
      return;
    }
    setSelectedArtifactId((prev) => {
      if (prev && currentProject.artifacts.some((a) => a.id === prev)) {
        return prev;
      }
      return currentProject.artifacts[0]?.id ?? null;
    });
  }, [currentProject]);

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

  const loadArtifact = useCallback(
    async (opts?: { preserveState?: boolean }) => {
      const preserveState = Boolean(opts?.preserveState);
      if (!selectedProjectId || !selectedArtifactId) {
        loadedArtifactKeyRef.current = null;
        hasUnsavedStyleEditsRef.current = false;
        unpersistedStyleOpsRef.current.clear();
        lastSyncedDiskRef.current = null;
        setArtifactDetail(null);
        setDsState(null);
        setActiveDsDoc(null);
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
      setDialogError(null);
      try {
        const detail = await activeClient.getArtifact(selectedProjectId, selectedArtifactId);
        if (
          selectedProjectIdRef.current !== selectedProjectId ||
          selectedArtifactIdRef.current !== selectedArtifactId
        ) {
          return;
        }
        if (saveTimerRef.current !== null) {
          window.clearTimeout(saveTimerRef.current);
          saveTimerRef.current = null;
        }
        pendingStyleOpsRef.current.clear();
        unpersistedStyleOpsRef.current.clear();
        styleUndoBaselineRef.current = null;
        hasUnsavedStyleEditsRef.current = false;
        persistSeqRef.current += 1;
        loadedArtifactKeyRef.current = makeArtifactKey(selectedProjectId, selectedArtifactId);
        const previousHtml = latestHtmlRef.current?.html ?? null;
        if (!preserveState || (previousHtml !== null && previousHtml !== detail.html)) {
          historyRef.current = createEmptyHistory();
          setHistoryCounts({ undo: 0, redo: 0 });
        }
        setArtifactDetail(detail);
        lastSyncedDiskRef.current = {
          projectId: selectedProjectId,
          artifactId: selectedArtifactId,
          updatedAt: detail.meta.updatedAt,
          html: detail.html,
        };
        latestHtmlRef.current = {
          projectId: selectedProjectId,
          artifactId: selectedArtifactId,
          html: detail.html,
        };
        setSelectedElement(null);
        setSelectedFrameContainer(null);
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
          void loadArtifactDesignSystem(selectedProjectId, selectedArtifactId);
        } else {
          setDsState(null);
        }
      } catch (err) {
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
        if (!preserveState) {
          setArtifactLoading(false);
        }
      }
    },
    [selectedProjectId, selectedArtifactId, loadArtifactDesignSystem],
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

  useEffect(() => {
    syncDocumentWorkspaceFonts(document, workspaceFontAssets);
  }, [workspaceFontAssets]);

  useEffect(() => {
    if (!client) {
      return;
    }
    const activeFrame =
      viewMode === 'full-window'
        ? fullWindowFrame.frameId
        : viewMode === 'canvas'
          ? focusedFrameId
          : null;
    void client
      .setStudioContext({
        view: viewMode,
        projectId: viewMode !== 'home' ? selectedProjectId : null,
        artifactId: viewMode !== 'home' ? selectedArtifactId : null,
        frameId: activeFrame,
        locale,
      })
      .catch(() => {
        // Ignore transient context sync errors while daemon reconnects.
      });
  }, [
    client,
    wsConnected,
    viewMode,
    selectedProjectId,
    selectedArtifactId,
    focusedFrameId,
    fullWindowFrame.frameId,
    locale,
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
        } else if (event.type === 'project.updated') {
          setProjects((prev) =>
            prev.some((p) => p.id === event.projectId)
              ? prev.map((p) => (p.id === event.projectId ? event.manifest : p))
              : [event.manifest, ...prev],
          );
          if (event.projectId === selectedProjectId && selectedArtifactId) {
            const nextMeta = event.manifest.artifacts.find((a) => a.id === selectedArtifactId);
            if (nextMeta?.archived) {
              setArtifactDetail(null);
              setSelectedArtifactId(null);
              setViewMode('home');
            } else if (nextMeta) {
              setArtifactDetail((prev) => (prev ? { ...prev, meta: nextMeta } : prev));
              if (nextMeta.kind === 'design-system') {
                setDsState((prev) =>
                  prev
                    ? { ...prev, locked: Boolean(nextMeta.locked || event.manifest.designSystemLocked) }
                    : prev,
                );
              }
            }
          }
        } else if (
          event.type === 'locks.updated' &&
          event.projectId === selectedProjectId &&
          event.artifactId === selectedArtifactId
        ) {
          setArtifactDetail((prev) => (prev ? { ...prev, locks: event.locks } : prev));
        } else if (
          event.type === 'artifact.updated' &&
          event.projectId === selectedProjectId &&
          event.artifactId === selectedArtifactId
        ) {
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
            hasUnsavedStyleEditsRef.current ||
            pendingStyleOpsRef.current.size > 0 ||
            unpersistedStyleOpsRef.current.size > 0
          ) {
            void persistLatestHtmlRef.current?.({ rebaseFromServer: true });
            return;
          }
          void loadArtifact({ preserveState: true });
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
        } else if (
          event.type === 'artifact.deleted' &&
          event.projectId === selectedProjectId &&
          event.artifactId === selectedArtifactId
        ) {
          void refreshProjects(client);
        } else if (
          event.type === 'comments.updated' &&
          event.projectId === selectedProjectId &&
          event.artifactId === selectedArtifactId
        ) {
          setArtifactDetail((prev) => (prev ? { ...prev, comments: event.comments } : prev));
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

          if (!alreadyViewing) {
            setNotesOpen(false);
            setSwitcherOpen(false);
            setFrameMenuOpen(false);
            setZoomMenuOpen(false);
            pendingOpenFrameRef.current = event.frameId
              ? {
                  projectId: event.projectId,
                  artifactId: event.artifactId,
                  frameId: event.frameId,
                }
              : null;
            setSelectedProjectId(event.projectId);
            setSelectedArtifactId(event.artifactId);
            setViewMode('canvas');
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
  ]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'h') {
        e.preventDefault();
        setViewMode('home');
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
        setSwitcherOpen(false);
        setFrameMenuOpen(false);
        setZoomMenuOpen(false);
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

  const handleOpenArtifactFromHome = (projectId: string, artifactId: string) => {
    setSelectedProjectId(projectId);
    setSelectedArtifactId(artifactId);
    setNotesOpen(false);
    setViewMode('canvas');
  };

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
      setSelectedProjectId(projectId);
      setSelectedArtifactId('starter-directions');
      setNewProjectName('');
      setSwitcherOpen(false);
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
    kind: ArtifactKind,
    title?: string,
  ) => {
    if (!client || busyAction) {
      return;
    }
    setBusyAction(true);
    setDialogError(null);
    try {
      const cleanTitle =
        title?.trim() ||
        (kind === 'design-system' ? t('home.defaultDsTitle') : t('home.defaultArtifactTitle'));
      const targetProj = projects.find((p) => p.id === projectId);
      const existingIds = new Set((targetProj?.artifacts ?? []).map((a) => a.id));
      let artId = slugifyId(cleanTitle);
      let suffix = 2;
      while (existingIds.has(artId)) {
        artId = `${slugifyId(cleanTitle)}-${suffix}`;
        suffix += 1;
      }
      await client.upsertArtifact(projectId, artId, {
        title: cleanTitle,
        kind,
        html: kind === 'design-system' ? STARTER_DESIGN_SYSTEM_HTML : STARTER_ARTIFACT_HTML,
      });
      await refreshProjects(client);
      setSelectedProjectId(projectId);
      setSelectedArtifactId(artId);
      setViewMode('canvas');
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
        setProjects((prev) =>
          prev.map((p) =>
            p.id === projectId
              ? {
                  ...p,
                  ...(artifact.kind === 'design-system'
                    ? nextLocked ||
                      p.artifacts.some(
                        (a) => a.id !== artifact.id && a.kind === 'design-system' && a.locked,
                      )
                      ? { designSystemLocked: true }
                      : { designSystemLocked: undefined }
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
      const detail = await client.getArtifact(projectId, artifact.id);
      const targetProj = projects.find((p) => p.id === projectId);
      const existingIds = new Set((targetProj?.artifacts ?? []).map((a) => a.id));
      let copyId = `${artifact.id}-copy`;
      let suffix = 2;
      while (existingIds.has(copyId)) {
        copyId = `${artifact.id}-copy-${suffix}`;
        suffix += 1;
      }
      await client.upsertArtifact(projectId, copyId, {
        title: `${artifact.title} (Copy)`,
        description: detail.meta.description,
        kind: detail.meta.kind ?? 'design',
        designSystemId: detail.meta.designSystemId,
        html: detail.html,
      });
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
      const detail = await client.getArtifact(sourceProjectId, artifact.id);
      const targetProj = projects.find((p) => p.id === targetProjectId);
      const existingIds = new Set((targetProj?.artifacts ?? []).map((a) => a.id));
      let targetArtifactId = artifact.id;
      let suffix = 2;
      while (existingIds.has(targetArtifactId)) {
        targetArtifactId = `${artifact.id}-${suffix}`;
        suffix += 1;
      }

      await client.upsertArtifact(targetProjectId, targetArtifactId, {
        title: detail.meta.title,
        description: detail.meta.description,
        kind: detail.meta.kind ?? 'design',
        pinned: detail.meta.pinned,
        designSystemId: detail.meta.designSystemId,
        html: detail.html,
      });

      for (const comment of detail.comments) {
        const created = await client.createComment(targetProjectId, targetArtifactId, {
          anchor: comment.anchor,
          body: comment.body,
        });
        if (comment.status === 'resolved') {
          await client.updateComment(targetProjectId, targetArtifactId, created.comment.id, {
            status: 'resolved',
          });
        }
      }

      await client.deleteArtifact(sourceProjectId, artifact.id);
      await refreshProjects(client);
      if (selectedProjectId === sourceProjectId && selectedArtifactId === artifact.id) {
        setSelectedProjectId(targetProjectId);
        setSelectedArtifactId(targetArtifactId);
      }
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
      await refreshProjects(client);
      if (selectedProjectId === projectId && selectedArtifactId === artifact.id) {
        setArtifactDetail(null);
        setSelectedArtifactId(null);
        setViewMode('home');
      }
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
    await refreshProjects(client);
    if (selectedProjectId === projectId && selectedArtifactId === artifact.id) {
      setArtifactDetail(null);
      setSelectedArtifactId(null);
    }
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
    setSelectedProjectId(projectTarget.projectId);
    setSelectedArtifactId(result.meta.id);
    setViewMode('canvas');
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
          setArtifactDetail({
            ...result.remoteDetail,
            html: result.finalHtml,
            meta: result.meta,
          });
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
    [flushPendingStyleOpsToLatestHtml, beginSelfMutation],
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
      return;
    }
    if (action === 'wait' || action === 'noop') {
      return;
    }
    if (action === 'flush-pending') {
      void persistLatestHtml({ rebaseFromServer: true });
      return;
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
  }, [client, selectedProjectId, selectedArtifactId, loadArtifact, persistLatestHtml]);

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

  const handleReturnHome = useCallback(() => {
    if (
      hasUnsavedStyleEditsRef.current ||
      saveTimerRef.current !== null ||
      pendingStyleOpsRef.current.size > 0
    ) {
      void persistLatestHtml();
    }
    setPropertiesOpen(false);
    setSelectedElement(null);
    setSelectedFrameContainer(null);
    setViewMode('home');
  }, [persistLatestHtml]);

  useEffect(() => {
    const flushPendingOnLeave = () => {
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
      if (
        hasUnsavedStyleEditsRef.current ||
        saveTimerRef.current !== null ||
        pendingStyleOpsRef.current.size > 0
      ) {
        await persistLatestHtml();
      }
      const rawHtml = latestHtmlRef.current?.html ?? artifactDetail.html;
      const baseFrames =
        frames.length > 0
          ? frames
          : [{ id: 'main', title: artifactDetail.meta.title, width: 1440, height: 900 }];
      const resolvedTargetId = targetFrameId ?? focusedFrameId ?? baseFrames[0]?.id ?? null;

      let exportFrames: Array<{
        id: string;
        title: string;
        width: number;
        height: number;
        html: string;
      }> = [];

      if (format === 'artifact-html') {
        exportFrames = [];
      } else if (
        format === 'frame-png-1x' ||
        format === 'frame-png-2x' ||
        format === 'frame-pdf' ||
        format === 'frame-html'
      ) {
        const target = baseFrames.find((f) => f.id === resolvedTargetId) ?? baseFrames[0];
        if (target) {
          if (format === 'frame-html') {
            const [wsAssets, builtinAssets] = await Promise.all([
              buildEmbeddedWorkspaceFontAssets(workspaceFonts),
              buildEmbeddedBuiltinFontAssetsForHtml(rawHtml),
            ]);
            exportFrames = [
              {
                id: target.id,
                title: target.title,
                width: target.width,
                height: target.height,
                html: buildFullWindowHtml(rawHtml, target.id, builtinAssets.fontFaceCss, {
                  workspaceFontCss: wsAssets.fontFaceCss,
                  stylesheetUrls: mergeStylesheetUrls(
                    wsAssets.stylesheetUrls,
                    builtinAssets.stylesheetUrls,
                  ),
                }),
              },
            ];
          } else {
            exportFrames = [
              {
                id: target.id,
                title: target.title,
                width: target.width,
                height: target.height,
                html: buildFullWindowHtml(rawHtml, target.id, exportFontCss, {
                  workspaceFontCss: workspaceFontAssets.fontFaceCss,
                  stylesheetUrls: mergeStylesheetUrls(
                    workspaceFontAssets.stylesheetUrls,
                    getBuiltinCdnStylesheetUrlsForSources([rawHtml]),
                  ),
                }),
              },
            ];
          }
        }
      } else {
        const batchHtml = buildFullWindowHtmlBatch(
          rawHtml,
          baseFrames.map((f) => f.id),
          exportFontCss,
          {
            workspaceFontCss: workspaceFontAssets.fontFaceCss,
            stylesheetUrls: mergeStylesheetUrls(
              workspaceFontAssets.stylesheetUrls,
              getBuiltinCdnStylesheetUrlsForSources([rawHtml]),
            ),
          },
        );
        exportFrames = baseFrames.map((f) => ({
          id: f.id,
          title: f.title,
          width: f.width,
          height: f.height,
          html: batchHtml.get(f.id) ?? '',
        }));
      }

      setExporting(true);
      setExportProgress(null);
      setDialogError(null);
      try {
        const res = await window.antielement.exportArtifact({
          projectId: currentProject.id,
          artifactId: artifactDetail.meta.id,
          artifactTitle: artifactDetail.meta.title,
          format,
          rawHtml,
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
      focusedFrameId,
    ],
  );

  const registerIframe = useCallback((el: HTMLIFrameElement | null) => {
    iframeRef.current = el;
  }, []);

  const handleViewportStateChange = useCallback(
    (state: {
      zoom: number;
      focusedFrameId: string | null;
      viewMode: CanvasViewMode;
      singleFitMode: SingleFitMode;
      playingFrameId: string | null;
      frames?: CanvasFrameInfo[];
    }) => {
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
    [sendCanvasCommand],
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
    setPropertiesOpen((prev) => {
      const next = !prev;
      if (next) setNotesOpen(false);
      return next;
    });
  }, []);

  const handleEditModeAvailable = useCallback(() => {
    // Keep canvas clean on load.
  }, []);

  const handleOpenFullWindow = useCallback((frame: CanvasFrameInfo) => {
    setFullWindowFrame({
      frameId: frame.id,
      title: frame.title,
      width: frame.width,
      height: frame.height,
    });
    setViewMode('full-window');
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
      opts?: { clearSelection?: boolean; recordHistory?: boolean; beforeHtml?: string },
    ): Promise<boolean> => {
      const activeClient = clientRef.current;
      if (!activeClient || !currentProject || !artifactDetail) return false;
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      pendingStyleOpsRef.current.clear();
      unpersistedStyleOpsRef.current.clear();
      styleUndoBaselineRef.current = null;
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
          },
          { mutationId },
        );
        hasUnsavedStyleEditsRef.current = false;
        lastSyncedDiskRef.current = {
          projectId: currentProject.id,
          artifactId: artifactDetail.meta.id,
          updatedAt: saved.meta.updatedAt,
          html: nextHtml,
        };
        if (
          opts?.recordHistory !== false &&
          typeof opts?.beforeHtml === 'string' &&
          opts.beforeHtml !== nextHtml
        ) {
          historyRef.current = pushHistory(historyRef.current, opts.beforeHtml);
          setHistoryCounts({
            undo: historyRef.current.past.length,
            redo: historyRef.current.future.length,
          });
        }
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
    [client, currentProject, artifactDetail, showCanvasNotice, beginSelfMutation],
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
        const fullHtml = buildFullWindowHtml(rawHtml, frameId, exportFontCss, {
          workspaceFontCss: workspaceFontAssets.fontFaceCss,
          stylesheetUrls: mergeStylesheetUrls(
            workspaceFontAssets.stylesheetUrls,
            getBuiltinCdnStylesheetUrlsForSources([rawHtml]),
          ),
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
          const [wsAssets, builtinAssets] = await Promise.all([
            buildEmbeddedWorkspaceFontAssets(workspaceFonts),
            buildEmbeddedBuiltinFontAssetsForHtml(rawHtml),
          ]);
          htmlText = buildFullWindowHtml(rawHtml, frameId, builtinAssets.fontFaceCss, {
            workspaceFontCss: wsAssets.fontFaceCss,
            stylesheetUrls: mergeStylesheetUrls(
              wsAssets.stylesheetUrls,
              builtinAssets.stylesheetUrls,
            ),
          });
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
        const ok = await persistMutatedHtml(
          step.targetHtml,
          action === 'undo' ? t('canvas.undone') : t('canvas.redone'),
          { recordHistory: false },
        );
        if (ok) {
          historyRef.current = step.nextState;
          setHistoryCounts({
            undo: step.nextState.past.length,
            redo: step.nextState.future.length,
          });
        }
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

  const isDesignSystemLocked = Boolean(
    isArtifactLocked || dsState?.locked || currentProject?.designSystemLocked,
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
      if (isDesignSystemLocked) {
        showCanvasNotice(t('canvas.noticeDsLockedEditMd'));
        throw new Error('Design System is locked.');
      }
      await client.upsertDesignSystem(selectedProjectId, nextContent);
      setDsState((prev) => (prev ? { ...prev, projectDesignMd: nextContent } : prev));
      setActiveDsDoc((prev) =>
        prev?.isProjectDesignMd ? { ...prev, content: nextContent } : prev,
      );
    },
    [client, selectedProjectId, isDesignSystemLocked, showCanvasNotice, t],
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
          workspaceFontCss={workspaceFontAssets.fontFaceCss}
          workspaceStylesheetUrls={workspaceFontAssets.stylesheetUrls}
          fitMode={fullWindowFit}
          onFitModeChange={setFullWindowFit}
          onExit={() => setViewMode('canvas')}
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

  if (viewMode === 'home') {
    return (
      <>
        <HomeView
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
        <ImportDialog
          open={importOpen}
          projects={projects}
          initialFile={droppedImportFile}
          defaultProjectId={selectedProjectId}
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
        {changelogDialog}
        <ErrorDialog
          open={Boolean(dialogError)}
          error={dialogError}
          retryLabel={dialogError?.retryLabel}
          onRetry={dialogError?.onRetry}
          onClose={() => setDialogError(null)}
        />
      </>
    );
  }

  return (
    <TooltipProvider delayDuration={240}>
      <div className="ae-view-in flex h-screen w-screen flex-col overflow-hidden bg-background text-foreground">
        {/* Redesigned Canvas Topbar: Wordmark + < Artifacts + Breadcrumb | Floating Claude Toolbar | Single Inspector Icon */}
        <header
          className={`ae-drag-region flex h-[54px] shrink-0 items-center justify-between gap-3 ${getTitlebarPaddingClass('pr-5')}`}
        >
          {/* Left: Wordmark + Return Home + Project/Artifact Breadcrumb */}
          <div className="flex min-w-0 items-center gap-3.5">
            <button
              type="button"
              onClick={handleReturnHome}
              className="flex shrink-0 cursor-pointer items-baseline gap-1.5 select-none p-0 text-[16px] leading-none transition-opacity hover:opacity-75"
              title={t('canvas.backToHome')}
            >
              <span className="font-semibold tracking-[-0.025em] text-foreground">Antielement</span>
              <span className="font-normal tracking-[-0.015em] text-muted-foreground">Design</span>
            </button>
            <div className="h-4 w-px shrink-0 bg-border" />
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="default"
                  size="default"
                  className="h-8.5 rounded-[10px] bg-surface px-3 text-[13.5px] shadow-xs"
                  onClick={handleReturnHome}
                >
                  <Icon icon="heroicons:chevron-left" className="h-4 w-4" />
                  <span>{t('home.artifacts')}</span>
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                {t('canvas.backToHomeShortcut', { shortcut: getShortcutLabel('backToHome') })}
              </TooltipContent>
            </Tooltip>

            {isDesignSystemArtifact ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant={dsSidebarOpen ? 'active' : 'default'}
                    size="icon"
                    className="h-8.5 w-8.5 rounded-[10px] bg-surface shadow-xs"
                    onClick={() => setDsSidebarOpen((v) => !v)}
                    aria-label={t('canvas.toggleDsSidebarAria')}
                  >
                    <Icon icon="lucide:panel-left" className="h-4 w-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  {dsSidebarOpen ? t('canvas.hideDsSidebar') : t('canvas.showDsSidebar')}
                </TooltipContent>
              </Tooltip>
            ) : null}

            <Popover open={switcherOpen} onOpenChange={setSwitcherOpen}>
              <PopoverTrigger asChild>
                <Button
                  variant="ghost"
                  size="default"
                  className="h-8.5 max-w-[340px] gap-1.5 rounded-[10px] px-3 text-[13.5px] text-foreground"
                >
                  <span className="truncate font-normal text-muted-foreground">
                    {currentProject?.name ?? t('canvas.projectFallback')}
                  </span>
                  <span className="text-subtle-foreground">/</span>
                  <span className="truncate font-semibold">
                    {currentArtifactMeta?.title ?? t('canvas.selectArtifactFallback')}
                  </span>
                  <Icon icon="heroicons:chevron-down" className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                </Button>
              </PopoverTrigger>
              <PopoverContent align="start" className="w-[332px] space-y-3 rounded-2xl p-3">
                <div>
                  <div className="mb-1.5 px-1 text-[10.5px] font-semibold uppercase tracking-wider text-subtle-foreground">
                    {t('canvas.projectsLabel')}
                  </div>
                  <div className="ae-scroll-y max-h-32 space-y-1">
                    {projects.map((proj) => (
                      <button
                        key={proj.id}
                        type="button"
                        onClick={() => setSelectedProjectId(proj.id)}
                        className={`flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 text-left text-[12px] ${
                          proj.id === selectedProjectId
                            ? 'bg-accent-soft font-medium text-accent'
                            : 'hover:bg-surface-hover'
                        }`}
                      >
                        <span className="truncate">{proj.name}</span>
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {proj.artifacts.filter((a) => !a.archived).length}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>

                {currentProject ? (
                  <div className="border-t border-border pt-2.5">
                    <div className="mb-1.5 px-1 text-[10.5px] font-semibold uppercase tracking-wider text-subtle-foreground">
                      {t('canvas.artifactsLabel')}
                    </div>
                    <div className="ae-scroll-y max-h-36 space-y-1">
                      {currentProject.artifacts
                        .filter((art) => !art.archived)
                        .map((art) => (
                        <button
                          key={art.id}
                          type="button"
                          onClick={() => {
                            setSelectedArtifactId(art.id);
                            setSwitcherOpen(false);
                          }}
                          className={`flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 text-left text-[12px] ${
                            art.id === selectedArtifactId
                              ? 'bg-surface-hover font-medium text-foreground'
                              : 'text-muted-foreground hover:bg-surface-hover hover:text-foreground'
                          }`}
                        >
                          <span className="truncate">{art.title}</span>
                          {art.kind === 'design-system' ? (
                            <span className="rounded bg-ds-bg px-1.5 py-0.5 text-[10px] text-ds-fg">
                              {t('common.dsShort')}
                            </span>
                          ) : null}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}

                <form
                  className="border-t border-border pt-2.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (newProjectName.trim()) {
                      void handleCreateProject(newProjectName);
                    }
                  }}
                >
                  <div className="flex items-center gap-1.5">
                    <Input
                      value={newProjectName}
                      onChange={(e) => setNewProjectName(e.target.value)}
                      placeholder={t('canvas.newProjectPlaceholder')}
                      className="h-7 text-[11.5px]"
                    />
                    <Button
                      type="submit"
                      variant="primary"
                      size="xs"
                      disabled={busyAction || !newProjectName.trim()}
                      className="h-7 bg-[#14161b] text-white"
                    >
                      <Icon icon="heroicons:plus" className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </form>
              </PopoverContent>
            </Popover>
          </div>

          {/* Center: Claude Design-Style Floating White Capsule Toolbar */}
          <div className="inline-flex h-[36px] items-center gap-1.5 rounded-full border border-border bg-surface pr-2.5 pl-3 shadow-[0_2px_6px_rgba(17,19,24,0.045),0_8px_20px_rgba(17,19,24,0.05)]">
            {frames.length > 0 ? (
              <Popover open={frameMenuOpen} onOpenChange={setFrameMenuOpen}>
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    className="inline-flex h-7 max-w-[160px] cursor-pointer items-center gap-1 rounded-lg px-1.5 text-[13px] font-medium text-foreground hover:bg-black/[0.045]"
                  >
                    <span className="truncate">{activeFrameLabel}</span>
                    <Icon icon="heroicons:chevron-down" className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  </button>
                </PopoverTrigger>
                <PopoverContent align="center" className="w-64 rounded-2xl p-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      sendCanvasCommand({ cmd: 'set-view-mode', viewMode: 'overview' });
                      setFrameMenuOpen(false);
                    }}
                    className={`flex w-full cursor-pointer items-center justify-between rounded-lg px-3 py-2 text-[13.5px] ${
                      canvasViewMode === 'overview' && !focusedFrameId
                        ? 'bg-[#e8f0fe] font-medium text-[#1a73e8]'
                        : 'hover:bg-surface-hover'
                    }`}
                  >
                    <span>{t('canvas.allFramesOverview')}</span>
                    <span className="text-[12px] tabular-nums opacity-75">{frames.length}</span>
                  </button>
                  <div className="my-1 h-px bg-border" />
                  {frames.map((frame) => {
                    const frameLocked = Boolean(artifactDetail?.locks?.frames.includes(frame.id));
                    return (
                      <button
                        key={frame.id}
                        type="button"
                        onClick={() => {
                          sendCanvasCommand({ cmd: 'select-frame', frameId: frame.id });
                          setFrameMenuOpen(false);
                        }}
                        className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-[13.5px] ${
                          focusedFrameId === frame.id
                            ? 'bg-[#e8f0fe] font-medium text-[#1a73e8]'
                            : 'hover:bg-surface-hover'
                        }`}
                      >
                        <span className="truncate">{frame.title}</span>
                        {frameLocked ? (
                          <Icon icon="lucide:lock" className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                        ) : null}
                      </button>
                    );
                  })}
                </PopoverContent>
              </Popover>
            ) : null}

            {/* Overview vs Single Page Prototype Toggle ([⊞ | □]) */}
            <div className="inline-flex items-center rounded-[8px] bg-black/[0.05] p-0.5">
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={() => sendCanvasCommand({ cmd: 'set-view-mode', viewMode: 'overview' })}
                    className={`inline-grid h-6.5 w-7 cursor-pointer place-items-center rounded-[6px] ${
                      canvasViewMode === 'overview'
                        ? 'bg-surface text-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                    aria-label={t('canvas.canvasOverviewAria')}
                  >
                    <Icon icon="heroicons:squares-2x2" className="h-4 w-4" />
                  </button>
                </TooltipTrigger>
                <TooltipContent>{t('canvas.canvasOverviewTooltip')}</TooltipContent>
              </Tooltip>

              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={() => sendCanvasCommand({ cmd: 'set-view-mode', viewMode: 'single' })}
                    className={`inline-grid h-6.5 w-7 cursor-pointer place-items-center rounded-[6px] ${
                      canvasViewMode === 'single'
                        ? 'bg-surface text-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                    aria-label={t('canvas.singlePageAria')}
                  >
                    <Icon icon="heroicons:stop" className="h-4 w-4" />
                  </button>
                </TooltipTrigger>
                <TooltipContent>{t('canvas.singlePageTooltip')}</TooltipContent>
              </Tooltip>
            </div>

            <div className="mx-0.5 h-3.5 w-px bg-border" />

            {/* Icon-only Tools: Browse (V) / Hand (H) / Comment (C) — Lucide crisp tools */}
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={() => setToolMode('interact')}
                  className={`inline-grid h-7 w-7 cursor-pointer place-items-center rounded-[8px] transition-colors ${
                    toolMode === 'interact'
                      ? 'bg-[#e8f0fe] text-[#1a73e8]'
                      : 'text-foreground hover:bg-black/[0.055]'
                  }`}
                  aria-label={t('canvas.browseToolAria')}
                >
                  <Icon icon="lucide:mouse-pointer-2" className="h-4 w-4" />
                </button>
              </TooltipTrigger>
              <TooltipContent>{t('canvas.selectTooltip')}</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={() => setToolMode('hand')}
                  className={`inline-grid h-7 w-7 cursor-pointer place-items-center rounded-[8px] transition-colors ${
                    toolMode === 'hand'
                      ? 'bg-[#e8f0fe] text-[#1a73e8]'
                      : 'text-foreground hover:bg-black/[0.055]'
                  }`}
                  aria-label={t('canvas.handToolAria')}
                >
                  <Icon icon="lucide:hand" className="h-4 w-4" />
                </button>
              </TooltipTrigger>
              <TooltipContent>{t('canvas.panTooltip')}</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={() => setToolMode('comment')}
                  className={`inline-grid h-7 w-7 cursor-pointer place-items-center rounded-[8px] transition-colors ${
                    toolMode === 'comment'
                      ? 'bg-[#e8f0fe] text-[#1a73e8]'
                      : 'text-foreground hover:bg-black/[0.055]'
                  }`}
                  aria-label={t('canvas.commentToolAria')}
                >
                  <Icon icon="lucide:message-circle" className="h-4 w-4" />
                </button>
              </TooltipTrigger>
              <TooltipContent>{t('canvas.addCommentTooltip')}</TooltipContent>
            </Tooltip>

            {!isDesignSystemArtifact ? (
              <>
                <div className="mx-0.5 h-3.5 w-px bg-border" />
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      disabled={historyCounts.undo === 0 || isArtifactLocked}
                      onClick={() => void handleHistoryAction('undo')}
                      className={`inline-grid h-7 w-7 place-items-center rounded-[8px] transition-colors ${
                        historyCounts.undo === 0 || isArtifactLocked
                          ? 'cursor-default text-subtle-foreground/45'
                          : 'cursor-pointer text-foreground hover:bg-black/[0.055]'
                      }`}
                      aria-label={t('canvas.undoAria')}
                    >
                      <Icon icon="lucide:undo-2" className="h-4 w-4" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>
                    {t('canvas.undoTooltip', { shortcut: getShortcutLabel('undo') })}
                  </TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      disabled={historyCounts.redo === 0 || isArtifactLocked}
                      onClick={() => void handleHistoryAction('redo')}
                      className={`inline-grid h-7 w-7 place-items-center rounded-[8px] transition-colors ${
                        historyCounts.redo === 0 || isArtifactLocked
                          ? 'cursor-default text-subtle-foreground/45'
                          : 'cursor-pointer text-foreground hover:bg-black/[0.055]'
                      }`}
                      aria-label={t('canvas.redoAria')}
                    >
                      <Icon icon="lucide:redo-2" className="h-4 w-4" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>
                    {t('canvas.redoTooltip', { shortcut: getShortcutLabel('redo') })}
                  </TooltipContent>
                </Tooltip>
              </>
            ) : null}

            <div className="mx-0.5 h-3.5 w-px bg-border" />

            {canvasViewMode === 'single' ? (
              <>
                <div className="inline-flex items-center rounded-[8px] bg-black/[0.05] p-0.5">
                  <button
                    type="button"
                    onClick={() => sendCanvasCommand({ cmd: 'set-single-fit', fitMode: 'fill' })}
                    className={`h-6 cursor-pointer rounded-[6px] px-2.5 text-[12px] font-medium transition-all ${
                      singleFitMode === 'fill'
                        ? 'bg-surface text-[#1a73e8] shadow-xs ring-1 ring-[#1a73e8]/35'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {t('canvas.fill')}
                  </button>
                  <button
                    type="button"
                    onClick={() => sendCanvasCommand({ cmd: 'set-single-fit', fitMode: 'fit' })}
                    className={`h-6 cursor-pointer rounded-[6px] px-2.5 text-[12px] font-medium transition-all ${
                      singleFitMode === 'fit'
                        ? 'bg-surface text-[#1a73e8] shadow-xs ring-1 ring-[#1a73e8]/35'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {t('canvas.fit')}
                  </button>
                </div>

                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={() => sendCanvasCommand({ cmd: 'toggle-play' })}
                      className={`inline-grid h-7 w-7 cursor-pointer place-items-center rounded-[8px] transition-colors ${
                        playingFrameId
                          ? 'bg-[#e8f0fe] text-[#1a73e8]'
                          : 'text-foreground hover:bg-black/[0.055]'
                      }`}
                      aria-label={
                        playingFrameId
                          ? t('canvas.exitPlayAria')
                          : t('canvas.playPrototypeAria')
                      }
                    >
                      <Icon
                        icon={playingFrameId ? 'lucide:square' : 'lucide:play'}
                        className="h-3.5 w-3.5"
                      />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>
                    {playingFrameId
                      ? t('canvas.exitPlayTooltip')
                      : t('canvas.playPrototypeTooltip')}
                  </TooltipContent>
                </Tooltip>

                <div className="mx-0.5 h-3.5 w-px bg-border" />
              </>
            ) : null}

            {/* Compact Zoom Readout + Menu */}
            <Popover open={zoomMenuOpen} onOpenChange={setZoomMenuOpen}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-1.5 text-[12.5px] font-medium tabular-nums text-muted-foreground hover:bg-black/[0.045] hover:text-foreground"
                >
                  <span>{Math.round(zoom * 100)}%</span>
                  <Icon icon="heroicons:chevron-down" className="h-3.5 w-3.5" />
                </button>
              </PopoverTrigger>
              <PopoverContent align="center" className="w-44 rounded-xl p-1.5">
                <button
                  type="button"
                  onClick={() => {
                    sendCanvasCommand({ cmd: 'zoom-in' });
                    setZoomMenuOpen(false);
                  }}
                  className="flex w-full cursor-pointer items-center justify-between rounded-lg px-3 py-2 text-[13.5px] hover:bg-surface-hover"
                >
                  <span>{t('canvas.zoomIn')}</span>
                  <span className="text-[12px] text-subtle-foreground">+</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    sendCanvasCommand({ cmd: 'zoom-out' });
                    setZoomMenuOpen(false);
                  }}
                  className="flex w-full cursor-pointer items-center justify-between rounded-lg px-3 py-2 text-[13.5px] hover:bg-surface-hover"
                >
                  <span>{t('canvas.zoomOut')}</span>
                  <span className="text-[12px] text-subtle-foreground">−</span>
                </button>
                {canvasViewMode === 'single' ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        sendCanvasCommand({ cmd: 'set-single-fit', fitMode: 'fill' });
                        setZoomMenuOpen(false);
                      }}
                      className="flex w-full cursor-pointer items-center justify-between rounded-lg px-3 py-2 text-[13.5px] hover:bg-surface-hover"
                    >
                      <span>{t('canvas.fillViewport')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        sendCanvasCommand({ cmd: 'set-single-fit', fitMode: 'fit' });
                        setZoomMenuOpen(false);
                      }}
                      className="flex w-full cursor-pointer items-center justify-between rounded-lg px-3 py-2 text-[13.5px] hover:bg-surface-hover"
                    >
                      <span>{t('canvas.fitArtboard')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        sendCanvasCommand({ cmd: 'zoom-actual' });
                        setZoomMenuOpen(false);
                      }}
                      className="flex w-full cursor-pointer items-center justify-between rounded-lg px-3 py-2 text-[13.5px] hover:bg-surface-hover"
                    >
                      <span>100%</span>
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        sendCanvasCommand({ cmd: 'set-view-mode', viewMode: 'overview' });
                        setZoomMenuOpen(false);
                      }}
                      className="flex w-full cursor-pointer items-center justify-between rounded-lg px-3 py-2 text-[13.5px] hover:bg-surface-hover"
                    >
                      <span>{t('canvas.fitAll')}</span>
                      <span className="text-[12px] text-subtle-foreground">0</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        sendCanvasCommand({ cmd: 'set-view-mode', viewMode: 'single' });
                        setZoomMenuOpen(false);
                      }}
                      className="flex w-full cursor-pointer items-center justify-between rounded-lg px-3 py-2 text-[13.5px] hover:bg-surface-hover"
                    >
                      <span>{t('canvas.singlePage')}</span>
                      <span className="text-[12px] text-subtle-foreground">1</span>
                    </button>
                  </>
                )}
              </PopoverContent>
            </Popover>
          </div>

          {/* Right: Tiny Live Dot + Language + Download + Comments */}
          <div className="flex items-center gap-2">
            <span
              title={
                daemonInfo
                  ? t('canvas.daemonStatus', {
                      status: wsConnected
                        ? t('canvas.daemonLive')
                        : t('canvas.daemonReconnecting'),
                      port: daemonInfo.port,
                    })
                  : t('canvas.daemonDisconnected')
              }
              className={`mr-0.5 h-2 w-2 rounded-full ${
                wsConnected ? 'bg-success' : 'bg-accent'
              }`}
            />

            <LanguageSwitcher variant="icon" />

            {artifactDetail && currentProject ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className={
                      isArtifactLocked
                        ? 'h-8.5 w-8.5 rounded-[10px] text-amber-600 hover:bg-amber-500/[0.1] hover:text-amber-700'
                        : 'h-8.5 w-8.5 rounded-[10px]'
                    }
                    onClick={() => void handleToggleArtifactLock(currentProject.id, artifactDetail.meta)}
                    aria-label={
                      isArtifactLocked
                        ? t('canvas.unlockArtifactAria')
                        : t('canvas.lockArtifactAria')
                    }
                  >
                    <Icon
                      icon={isArtifactLocked ? 'lucide:lock' : 'lucide:lock-open'}
                      className="h-[17px] w-[17px]"
                    />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  {isArtifactLocked
                    ? t(isDesignSystemArtifact ? 'canvas.unlockDsTooltip' : 'canvas.unlockArtifactTooltip')
                    : t(isDesignSystemArtifact ? 'canvas.lockDsTooltip' : 'canvas.lockArtifactTooltip')}
                </TooltipContent>
              </Tooltip>
            ) : null}

            {artifactDetail ? (
              <ArtifactExportPopover
                artifactTitle={artifactDetail.meta.title}
                totalFrames={Math.max(1, frames.length)}
                exporting={exporting}
                progress={exportProgress}
                onExport={(format) => handleExportArtifact(format)}
              />
            ) : null}

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant={notesOpen ? 'active' : 'default'}
                  size="icon"
                  className="relative h-8.5 w-8.5 rounded-[10px] bg-surface shadow-xs"
                  onClick={() => {
                    setNotesOpen((prev) => {
                      const next = !prev;
                      if (next) setPropertiesOpen(false);
                      return next;
                    });
                  }}
                  aria-label={t('canvas.toggleCommentsAria')}
                >
                  <Icon icon="lucide:message-circle-more" className="h-[18px] w-[18px]" />
                  {openCommentsCount > 0 ? (
                    <span
                      className={`absolute -top-1.5 -right-1.5 inline-grid h-4 min-w-4 place-items-center rounded-full border border-background px-1 text-[10px] font-bold text-white transition-colors ${
                        showOpenComments ? 'bg-accent' : 'bg-muted-foreground/75'
                      }`}
                    >
                      {openCommentsCount}
                    </span>
                  ) : null}
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t('canvas.commentsTooltip')}</TooltipContent>
            </Tooltip>
          </div>
        </header>

        {/* Elevated Concentric Dot-Grid Canvas Stage (with optional left Design System Sidebar) */}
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
              canvasViewMode === 'single'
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
                    <Button variant="primary" onClick={() => setViewMode('home')}>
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
            ) : artifactDetail ? (
              <ArtifactViewport
                artifactId={`${currentProject.id}/${artifactDetail.meta.id}`}
                html={artifactDetail.html}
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
                workspaceFontCss={workspaceFontAssets.fontFaceCss}
                workspaceStylesheetUrls={workspaceFontAssets.stylesheetUrls}
                workspaceFonts={workspaceFonts}
                pageFonts={pageFonts}
                systemFonts={systemFonts}
                fontsLoading={fontsLoading}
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
                onContextAction={(action, menu) => void handleCanvasContextAction(action, menu)}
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
                onPageFontsChange={setPageFonts}
                onOpenFullWindow={handleOpenFullWindow}
                onExportArtboard={handleExportArtboard}
                onCreateComment={handleCreateComment}
              />
            ) : null}

            {activeDsDoc ? (
              <DesignSystemDocViewer
                doc={activeDsDoc}
                locked={isDesignSystemLocked}
                onUnlock={
                  artifactDetail && currentProject
                    ? () => void handleToggleArtifactLock(currentProject.id, artifactDetail.meta)
                    : undefined
                }
                onClose={() => setActiveDsDoc(null)}
                onJumpToFrame={(fid) => handleSelectDsCanvasFrame(fid)}
                onSaveDesignMd={activeDsDoc.isProjectDesignMd ? handleSaveDesignMd : undefined}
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

            {propertiesOpen && artifactDetail && currentProject ? (
              <PropertiesDrawer
                selection={selectedElement}
                artifactLocked={isArtifactLocked}
                saveState={saveState}
                saveError={saveError}
                workspaceFonts={workspaceFonts}
                pageFonts={pageFonts}
                systemFonts={systemFonts}
                fontsLoading={fontsLoading}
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
                    sendCanvasCommand({ cmd: 'focus-frame', frameId: comment.anchor.frameId });
                  }
                }}
                onToggleCommentStatus={handleToggleCommentStatus}
                onDeleteComment={handleDeleteComment}
              />
            ) : null}
          </main>
        </div>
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
