import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '@iconify/react';
import type {
  AntigravityIntegrationStatus,
  ArtifactDetail,
  ArtifactKind,
  ArtifactMeta,
  CommentAnchor,
  CommentItem,
  DaemonInfo,
  DaemonWsEvent,
  DesktopStatusSnapshot,
  ExportFormat,
  ExportProgressEvent,
  ImportArtifactInput,
  ProjectManifest,
} from '@antielement/shared';
import { connectDaemonWs, createDaemonClient, type DaemonClient } from './api/daemonClient';
import googleSansLatinExtUrl from './assets/fonts/google-sans-latin-ext.woff2?url';
import googleSansLatinUrl from './assets/fonts/google-sans-latin.woff2?url';
import { AntigravitySetupDialog } from './components/AntigravitySetupDialog';
import { ArtifactExportPopover } from './components/ArtifactExportPopover';
import {
  ArtifactViewport,
  type CanvasFrameInfo,
  type CanvasToolMode,
  type CanvasViewMode,
  type SingleFitMode,
  type StudioTheme,
} from './components/ArtifactViewport';
import { ErrorDialog } from './components/ErrorDialog';
import { FullWindowView, type FullWindowFitMode } from './components/FullWindowView';
import { HomeView } from './components/HomeView';
import { ImportDialog } from './components/ImportDialog';
import { NotesDrawer } from './components/NotesDrawer';
import { PropertiesDrawer, type SaveState } from './components/PropertiesDrawer';
import { Button } from './components/ui/button';
import { Input } from './components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from './components/ui/popover';
import { HomeSkeleton } from './components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './components/ui/tooltip';
import { sanitizeErrorForUser, type UserFacingError } from './lib/errorSanitizer';
import { buildFullWindowHtml } from './lib/singleCanvasRuntime';
import { STARTER_ARTIFACT_HTML, STARTER_DESIGN_MD } from './lib/starterTemplate';
import {
  upsertStyleOverrideInArtifactHtml,
  type SelectedElementInfo,
} from './lib/styleOverrides';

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
  const [propertiesOpen, setPropertiesOpen] = useState(false);
  const [selectedElement, setSelectedElement] = useState<SelectedElementInfo | null>(null);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [highlightedCommentId, setHighlightedCommentId] = useState<string | null>(null);

  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [frameMenuOpen, setFrameMenuOpen] = useState(false);
  const [zoomMenuOpen, setZoomMenuOpen] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');

  const [fullWindowFrame, setFullWindowFrame] = useState<{
    frameId: string | null;
    title: string;
    width: number;
    height: number;
  }>({ frameId: null, title: 'Preview', width: 1440, height: 900 });
  const [fullWindowFit, setFullWindowFit] = useState<FullWindowFitMode>('fit');

  const [importOpen, setImportOpen] = useState(false);
  const [droppedImportFile, setDroppedImportFile] = useState<File | null>(null);

  const [antigravityStatus, setAntigravityStatus] = useState<AntigravityIntegrationStatus | null>(
    null,
  );
  const [setupOpen, setSetupOpen] = useState(false);
  const [setupChecking, setSetupChecking] = useState(false);
  const [setupCheckError, setSetupCheckError] = useState<string | null>(null);
  const autoOpenedSetupRef = useRef(false);

  const [busyAction, setBusyAction] = useState(false);
  const [dialogError, setDialogError] = useState<DialogErrorState | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState<ExportProgressEvent | null>(null);
  const [exportNotice, setExportNotice] = useState<string | null>(null);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const latestHtmlRef = useRef<{ projectId: string; artifactId: string; html: string } | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const lastSelfSavedRef = useRef<{
    projectId: string;
    artifactId: string;
    updatedAt: string;
  } | null>(null);

  const client: DaemonClient | null = useMemo(
    () => (daemonInfo ? createDaemonClient(daemonInfo) : null),
    [daemonInfo],
  );

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', 'light');
  }, []);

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
      let snap: DesktopStatusSnapshot = await window.antielement.getStatus();
      if (snap.state !== 'connected' || !snap.daemonInfo) {
        snap = await window.antielement.ensureDaemon();
      }
      if (snap.state !== 'connected' || !snap.daemonInfo) {
        throw new Error(snap.error || 'Local daemon did not become ready.');
      }
      setDaemonInfo(snap.daemonInfo);
      if (snap.antigravity) {
        setAntigravityStatus(snap.antigravity);
        if (
          !autoOpenedSetupRef.current &&
          (snap.antigravity.state === 'not-installed' || snap.antigravity.state === 'disabled')
        ) {
          autoOpenedSetupRef.current = true;
          setSetupOpen(true);
        }
      }
      const daemonClient = createDaemonClient(snap.daemonInfo);
      await refreshProjects(daemonClient);
    } catch (err) {
      console.error('Studio startup connection error:', err);
      setDaemonInfo(null);
      setStatusError(sanitizeErrorForUser(err, 'startup'));
    } finally {
      setStatusLoading(false);
    }
  }, [refreshProjects]);

  const handleRecheckAntigravity = useCallback(async () => {
    if (!window.antielement || setupChecking) {
      return;
    }
    setSetupChecking(true);
    setSetupCheckError(null);
    try {
      const snap = await window.antielement.getStatus();
      if (snap.daemonInfo) {
        setDaemonInfo(snap.daemonInfo);
      }
      if (snap.antigravity) {
        setAntigravityStatus(snap.antigravity);
      }
      if (snap.error && snap.state !== 'connected') {
        console.error('Antigravity status check error:', snap.error);
        setSetupCheckError(sanitizeErrorForUser(snap.error, 'setup').message);
      }
    } catch (err) {
      console.error('Antigravity status inspect error:', err);
      setSetupCheckError(sanitizeErrorForUser(err, 'setup').message);
    } finally {
      setSetupChecking(false);
    }
  }, [setupChecking]);

  useEffect(() => {
    void bootstrapConnection();
  }, [bootstrapConnection]);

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

  const loadArtifact = useCallback(async () => {
    if (!client || !selectedProjectId || !selectedArtifactId) {
      setArtifactDetail(null);
      return;
    }
    setArtifactLoading(true);
    setDialogError(null);
    try {
      const detail = await client.getArtifact(selectedProjectId, selectedArtifactId);
      setArtifactDetail(detail);
      latestHtmlRef.current = {
        projectId: selectedProjectId,
        artifactId: selectedArtifactId,
        html: detail.html,
      };
      setSelectedElement(null);
      setSaveState('idle');
      setSaveError(null);
      setFrames([]);
      setFocusedFrameId(null);
      setCanvasViewMode('overview');
      setPlayingFrameId(null);
    } catch (err) {
      console.error('Failed to load artifact:', err);
      setDialogError({
        ...sanitizeErrorForUser(err, 'load-artifact'),
        onRetry: () => {
          void loadArtifact();
        },
      });
      setArtifactDetail(null);
    } finally {
      setArtifactLoading(false);
    }
  }, [client, selectedProjectId, selectedArtifactId]);

  useEffect(() => {
    void loadArtifact();
  }, [loadArtifact]);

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
      })
      .catch(() => {
        // Ignore transient context sync errors while daemon reconnects.
      });
  }, [client, viewMode, selectedProjectId, selectedArtifactId, focusedFrameId, fullWindowFrame.frameId]);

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
        } else if (
          event.type === 'artifact.updated' &&
          event.projectId === selectedProjectId &&
          event.artifactId === selectedArtifactId
        ) {
          const selfSaved = lastSelfSavedRef.current;
          if (
            selfSaved &&
            selfSaved.projectId === event.projectId &&
            selfSaved.artifactId === event.artifactId &&
            selfSaved.updatedAt === event.updatedAt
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
          void loadArtifact();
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
          setAntigravityStatus((prev) =>
            prev
              ? {
                  ...prev,
                  mcpConnected: true,
                  mcpLastSeenAt: event.lastSeenAt,
                  state:
                    prev.pluginInstalled && !prev.pluginDisabled ? 'connected' : prev.state,
                }
              : prev,
          );
        }
      },
      setWsConnected,
    );
    return dispose;
  }, [
    daemonInfo,
    client,
    selectedProjectId,
    selectedArtifactId,
    loadArtifact,
    refreshProjects,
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
      if (e.key === 'v' || e.key === 'V') {
        setToolMode('interact');
      } else if (e.key === 'h' || e.key === 'H') {
        setToolMode('hand');
      } else if (e.key === 'c' || e.key === 'C') {
        setToolMode('comment');
      } else if (e.key === '0') {
        sendCanvasCommand({ cmd: 'set-view-mode', viewMode: 'overview' });
      } else if (e.key === '1') {
        sendCanvasCommand({ cmd: 'set-view-mode', viewMode: 'single' });
      } else if (e.key === 'Escape') {
        setNotesOpen(false);
        setSwitcherOpen(false);
        setFrameMenuOpen(false);
        setZoomMenuOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [viewMode, sendCanvasCommand]);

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
      const cleanName = targetName.trim() || 'Atelier Starter';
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
        title: 'Starter Directions',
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
      setDialogError(sanitizeErrorForUser(err, 'create-project'));
    } finally {
      setBusyAction(false);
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
        title?.trim() || (kind === 'design-system' ? 'Core Design System' : 'Untitled Screen');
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
        html: STARTER_ARTIFACT_HTML,
      });
      await refreshProjects(client);
      setSelectedProjectId(projectId);
      setSelectedArtifactId(artId);
      setViewMode('canvas');
    } catch (err) {
      console.error('Failed to create artifact:', err);
      setDialogError(sanitizeErrorForUser(err, 'create-artifact'));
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
      setDialogError(sanitizeErrorForUser(err, 'save'));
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

  const handleCreateComment = async (anchor: CommentAnchor, body: string) => {
    if (!client || !selectedProjectId || !selectedArtifactId) {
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
      setHighlightedCommentId(res.comment.id);
      setNotesOpen(true);
    } catch (err) {
      console.error('Failed to create comment:', err);
      setDialogError(sanitizeErrorForUser(err, 'comment'));
      throw err;
    }
  };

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
    } catch (err) {
      console.error('Failed to update comment status:', err);
      setDialogError(sanitizeErrorForUser(err, 'comment'));
    }
  };

  const persistLatestHtml = useCallback(async () => {
    const snap = latestHtmlRef.current;
    if (!client || !snap) {
      return;
    }
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    setSaveState('saving');
    setSaveError(null);
    try {
      const saved = await client.upsertArtifact(snap.projectId, snap.artifactId, {
        html: snap.html,
      });
      lastSelfSavedRef.current = {
        projectId: snap.projectId,
        artifactId: snap.artifactId,
        updatedAt: saved.meta.updatedAt,
      };
      setSaveState('saved');
    } catch (err) {
      console.error('Failed to persist artifact edits:', err);
      setSaveState('error');
      setSaveError(sanitizeErrorForUser(err, 'save').message);
    }
  }, [client]);

  const scheduleStyleSave = useCallback(() => {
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

  const handleApplyElementStyle = useCallback(
    (patch: Record<string, string | null>) => {
      if (!selectedElement || !currentProject || !artifactDetail) {
        return;
      }
      iframeRef.current?.contentWindow?.postMessage(
        {
          type: '__studio_apply_element_style',
          frameId: selectedElement.frameId,
          selector: selectedElement.selector,
          patch,
        },
        '*',
      );
      setSelectedElement((prev) =>
        prev
          ? {
              ...prev,
              hasOverrides: true,
              styles: { ...prev.styles, ...patch } as SelectedElementInfo['styles'],
            }
          : prev,
      );
      const baseHtml = latestHtmlRef.current?.html ?? artifactDetail.html;
      latestHtmlRef.current = {
        projectId: currentProject.id,
        artifactId: artifactDetail.meta.id,
        html: upsertStyleOverrideInArtifactHtml(
          baseHtml,
          selectedElement.frameId,
          selectedElement.selector,
          patch,
        ),
      };
      scheduleStyleSave();
    },
    [selectedElement, currentProject, artifactDetail, scheduleStyleSave],
  );

  const handleResetElementStyle = useCallback(() => {
    if (!selectedElement || !currentProject || !artifactDetail) {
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
    const baseHtml = latestHtmlRef.current?.html ?? artifactDetail.html;
    latestHtmlRef.current = {
      projectId: currentProject.id,
      artifactId: artifactDetail.meta.id,
      html: upsertStyleOverrideInArtifactHtml(
        baseHtml,
        selectedElement.frameId,
        selectedElement.selector,
        {},
        { reset: true },
      ),
    };
    scheduleStyleSave();
  }, [selectedElement, currentProject, artifactDetail, scheduleStyleSave]);

  const exportFontCss = useMemo(() => {
    const base = typeof window !== 'undefined' ? window.location.href : 'http://localhost/';
    const extHref = new URL(googleSansLatinExtUrl, base).href;
    const latinHref = new URL(googleSansLatinUrl, base).href;
    return [
      `@font-face { font-family: 'Google Sans'; font-style: normal; font-weight: 400 700; font-display: swap; src: url('${extHref}') format('woff2'); unicode-range: U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF; }`,
      `@font-face { font-family: 'Google Sans'; font-style: normal; font-weight: 400 700; font-display: swap; src: url('${latinHref}') format('woff2'); unicode-range: U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD; }`,
    ].join('\n');
  }, []);

  useEffect(() => {
    if (!window.antielement?.onExportProgress) {
      return;
    }
    return window.antielement.onExportProgress((ev) => {
      setExportProgress(ev);
    });
  }, []);

  const handleReturnHome = useCallback(() => {
    if (saveTimerRef.current !== null) {
      void persistLatestHtml();
    }
    setPropertiesOpen(false);
    setSelectedElement(null);
    setViewMode('home');
  }, [persistLatestHtml]);

  const handleExportArtifact = useCallback(
    async (format: ExportFormat, targetFrameId?: string | null) => {
      if (!artifactDetail || !currentProject || exporting) {
        return;
      }
      if (!window.antielement?.exportArtifact) {
        setDialogError(sanitizeErrorForUser(new Error('Native export bridge unavailable'), 'export'));
        return;
      }
      if (saveTimerRef.current !== null) {
        await persistLatestHtml();
      }
      const rawHtml = latestHtmlRef.current?.html ?? artifactDetail.html;
      const exportFrames = (
        frames.length > 0
          ? frames
          : [{ id: 'main', title: artifactDetail.meta.title, width: 1440, height: 900 }]
      ).map((f) => ({
        id: f.id,
        title: f.title,
        width: f.width,
        height: f.height,
        html: buildFullWindowHtml(rawHtml, f.id, exportFontCss),
      }));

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
          targetFrameId: targetFrameId ?? focusedFrameId ?? exportFrames[0]?.id ?? null,
        });
        if (!res.ok) {
          if (!res.canceled && res.error) {
            console.error('Artifact export error:', res.error);
            setDialogError({
              ...sanitizeErrorForUser(res.error, 'export'),
              onRetry: () => {
                void handleExportArtifact(format, targetFrameId);
              },
            });
          }
          return;
        }
        if (res.filePath) {
          const filename = res.filePath.split(/[\\/]/).pop() ?? res.filePath;
          setExportNotice(`Exported ${filename}`);
          window.setTimeout(() => {
            setExportNotice((prev) => (prev === `Exported ${filename}` ? null : prev));
          }, 3000);
        }
      } catch (err) {
        console.error('Artifact export exception:', err);
        setDialogError({
          ...sanitizeErrorForUser(err, 'export'),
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
      focusedFrameId,
    ],
  );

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
      setDialogError(sanitizeErrorForUser(err, 'comment'));
    }
  };

  const openCommentsCount = useMemo(
    () => (artifactDetail?.comments ?? []).filter((c) => c.status === 'open').length,
    [artifactDetail],
  );

  const currentArtifactMeta = useMemo(
    () => currentProject?.artifacts.find((a) => a.id === selectedArtifactId) ?? null,
    [currentProject, selectedArtifactId],
  );

  const activeFrameLabel = useMemo(() => {
    if (!focusedFrameId) {
      return frames[0]?.title ?? 'Overview';
    }
    return frames.find((f) => f.id === focusedFrameId)?.title ?? focusedFrameId;
  }, [frames, focusedFrameId]);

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
          retryLabel="Start Service & Retry"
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
          antigravityStatus={antigravityStatus}
          busyAction={busyAction}
          onOpenArtifact={handleOpenArtifactFromHome}
          onTogglePin={handleTogglePin}
          onCreateProject={handleCreateProject}
          onCreateStarterArtifact={handleCreateStarterArtifact}
          onOpenImport={(file) => {
            setDroppedImportFile(file ?? null);
            setImportOpen(true);
          }}
          onOpenAntigravityGuide={() => {
            setSetupCheckError(null);
            setSetupOpen(true);
          }}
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
        <AntigravitySetupDialog
          open={setupOpen}
          status={antigravityStatus}
          daemonPort={daemonInfo?.port}
          wsConnected={wsConnected}
          checking={setupChecking}
          checkError={setupCheckError}
          onRecheck={handleRecheckAntigravity}
          onClose={() => setSetupOpen(false)}
        />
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
        <header className="ae-drag-region flex h-[54px] shrink-0 items-center justify-between gap-3 pl-[84px] pr-5">
          {/* Left: Wordmark + Return Home + Project/Artifact Breadcrumb */}
          <div className="flex min-w-0 items-center gap-3.5">
            <button
              type="button"
              onClick={handleReturnHome}
              className="flex shrink-0 cursor-pointer items-baseline gap-1.5 select-none p-0 text-[16px] leading-none transition-opacity hover:opacity-75"
              title="Back to Home"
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
                  <span>Artifacts</span>
                </Button>
              </TooltipTrigger>
              <TooltipContent>Back to Home (⌘⇧H)</TooltipContent>
            </Tooltip>

            <Popover open={switcherOpen} onOpenChange={setSwitcherOpen}>
              <PopoverTrigger asChild>
                <Button
                  variant="ghost"
                  size="default"
                  className="h-8.5 max-w-[340px] gap-1.5 rounded-[10px] px-3 text-[13.5px] text-foreground"
                >
                  <span className="truncate font-normal text-muted-foreground">
                    {currentProject?.name ?? 'Project'}
                  </span>
                  <span className="text-subtle-foreground">/</span>
                  <span className="truncate font-semibold">
                    {currentArtifactMeta?.title ?? 'Select Artifact'}
                  </span>
                  <Icon icon="heroicons:chevron-down" className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                </Button>
              </PopoverTrigger>
              <PopoverContent align="start" className="w-[332px] space-y-3 rounded-2xl p-3">
                <div>
                  <div className="mb-1.5 px-1 text-[10.5px] font-semibold uppercase tracking-wider text-subtle-foreground">
                    Projects
                  </div>
                  <div className="max-h-32 space-y-1 overflow-y-auto">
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
                          {proj.artifacts.length}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>

                {currentProject ? (
                  <div className="border-t border-border pt-2.5">
                    <div className="mb-1.5 px-1 text-[10.5px] font-semibold uppercase tracking-wider text-subtle-foreground">
                      Artifacts
                    </div>
                    <div className="max-h-36 space-y-1 overflow-y-auto">
                      {currentProject.artifacts.map((art) => (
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
                              DS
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
                      placeholder="New project..."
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
                    <span>All Frames (Overview)</span>
                    <span className="text-[12px] tabular-nums opacity-75">{frames.length}</span>
                  </button>
                  <div className="my-1 h-px bg-border" />
                  {frames.map((frame) => (
                    <button
                      key={frame.id}
                      type="button"
                      onClick={() => {
                        sendCanvasCommand({ cmd: 'select-frame', frameId: frame.id });
                        setFrameMenuOpen(false);
                      }}
                      className={`flex w-full cursor-pointer items-center justify-between rounded-lg px-3 py-2 text-left text-[13.5px] ${
                        focusedFrameId === frame.id
                          ? 'bg-[#e8f0fe] font-medium text-[#1a73e8]'
                          : 'hover:bg-surface-hover'
                      }`}
                    >
                      <span className="truncate">{frame.title}</span>
                    </button>
                  ))}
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
                    aria-label="Canvas overview"
                  >
                    <Icon icon="heroicons:squares-2x2" className="h-4 w-4" />
                  </button>
                </TooltipTrigger>
                <TooltipContent>Canvas Overview (0)</TooltipContent>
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
                    aria-label="Single page prototype view"
                  >
                    <Icon icon="heroicons:stop" className="h-4 w-4" />
                  </button>
                </TooltipTrigger>
                <TooltipContent>Single Page Prototype (1)</TooltipContent>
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
                  aria-label="Browse tool (V)"
                >
                  <Icon icon="lucide:mouse-pointer-2" className="h-4 w-4" />
                </button>
              </TooltipTrigger>
              <TooltipContent>Browse Canvas (V)</TooltipContent>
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
                  aria-label="Hand pan tool (H)"
                >
                  <Icon icon="lucide:hand" className="h-4 w-4" />
                </button>
              </TooltipTrigger>
              <TooltipContent>Pan Canvas (H or Space)</TooltipContent>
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
                  aria-label="Pin comment tool (C)"
                >
                  <Icon icon="lucide:message-circle" className="h-4 w-4" />
                </button>
              </TooltipTrigger>
              <TooltipContent>Add Comment (C)</TooltipContent>
            </Tooltip>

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
                    Fill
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
                    Fit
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
                      aria-label={playingFrameId ? 'Exit prototype play' : 'Play prototype'}
                    >
                      <Icon
                        icon={playingFrameId ? 'lucide:square' : 'lucide:play'}
                        className="h-3.5 w-3.5"
                      />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>
                    {playingFrameId ? 'Exit Play (Esc)' : 'Play Prototype'}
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
                  <span>Zoom In</span>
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
                  <span>Zoom Out</span>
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
                      <span>Fill Viewport</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        sendCanvasCommand({ cmd: 'set-single-fit', fitMode: 'fit' });
                        setZoomMenuOpen(false);
                      }}
                      className="flex w-full cursor-pointer items-center justify-between rounded-lg px-3 py-2 text-[13.5px] hover:bg-surface-hover"
                    >
                      <span>Fit Artboard</span>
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
                      <span>Fit All</span>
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
                      <span>Single Page</span>
                      <span className="text-[12px] text-subtle-foreground">1</span>
                    </button>
                  </>
                )}
              </PopoverContent>
            </Popover>
          </div>

          {/* Right: Tiny Live Dot + Download + Single Consolidated Inspector Icon (Heroicons list-bullet) */}
          <div className="flex items-center gap-2">
            <span
              title={
                daemonInfo
                  ? `Daemon ${wsConnected ? 'Live' : 'Reconnecting'} on :${daemonInfo.port}`
                  : 'Daemon Disconnected'
              }
              className={`mr-0.5 h-2 w-2 rounded-full ${
                wsConnected ? 'bg-success' : 'bg-accent'
              }`}
            />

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
                  aria-label="Toggle Comments"
                >
                  <Icon icon="lucide:message-circle-more" className="h-[18px] w-[18px]" />
                  {openCommentsCount > 0 ? (
                    <span className="absolute -top-1.5 -right-1.5 inline-grid h-4 min-w-4 place-items-center rounded-full border border-background bg-accent px-1 text-[10px] font-bold text-white">
                      {openCommentsCount}
                    </span>
                  ) : null}
                </Button>
              </TooltipTrigger>
              <TooltipContent>Comments</TooltipContent>
            </Tooltip>
          </div>
        </header>

        {/* Elevated 18px Dot-Grid Canvas Stage (or Edge-to-Edge Prototype Stage in Single View) */}
        <main
          className={
            canvasViewMode === 'single'
              ? 'relative min-h-0 flex-1 overflow-hidden border-t border-border bg-surface'
              : 'ae-dot-stage relative mx-2.5 mb-2.5 min-h-0 flex-1 overflow-hidden rounded-[18px] border border-border bg-surface shadow-[0_1px_2px_rgba(17,19,24,0.03),0_18px_44px_rgba(17,19,24,0.055)]'
          }
        >
          {exportNotice ? (
            <div className="ae-glass ae-toast-in absolute top-3 left-1/2 z-40 flex -translate-x-1/2 items-center gap-2 rounded-lg border border-border-strong px-3 py-1.5 text-[12px] font-medium text-foreground shadow-lg">
              <Icon icon="heroicons:check-circle" className="h-4 w-4 text-success" />
              <span>{exportNotice}</span>
            </div>
          ) : null}

          {!currentProject || !selectedArtifactId ? (
            <div className="flex h-full w-full items-center justify-center p-6">
              <div className="ae-glass ae-dialog-in w-full max-w-[400px] rounded-2xl border border-border-strong p-5 text-center shadow-[var(--ae-shadow-float)]">
                <h2 className="text-[14px] font-semibold text-foreground">No Artifact Selected</h2>
                <p className="mt-1.5 text-[12.5px] text-muted-foreground">
                  Return to Home to select, create, or import an artifact.
                </p>
                <div className="mt-4 flex justify-center">
                  <Button variant="primary" onClick={() => setViewMode('home')}>
                    Back to Home
                  </Button>
                </div>
              </div>
            </div>
          ) : artifactLoading && !artifactDetail ? (
            <div className="ae-dot-stage h-full w-full" aria-label="Loading artifact" />
          ) : artifactDetail ? (
            <ArtifactViewport
              artifactId={`${currentProject.id}/${artifactDetail.meta.id}`}
              html={artifactDetail.html}
              toolMode={toolMode}
              studioTheme={studioTheme}
              comments={artifactDetail.comments}
              highlightedCommentId={highlightedCommentId}
              selectedElement={selectedElement}
              propertiesOpen={propertiesOpen}
              totalFrames={Math.max(1, frames.length)}
              exporting={exporting}
              exportProgress={exportProgress}
              registerIframe={(el) => {
                iframeRef.current = el;
              }}
              onViewportStateChange={(state) => {
                setZoom(state.zoom);
                setFocusedFrameId(state.focusedFrameId);
                setCanvasViewMode(state.viewMode);
                setSingleFitMode(state.singleFitMode);
                setPlayingFrameId(state.playingFrameId);
                if (state.playingFrameId) {
                  setToolMode('interact');
                }
                setFrames(state.frames);
              }}
              onPinSelect={(commentId) => {
                setHighlightedCommentId(commentId);
                setPropertiesOpen(false);
                setNotesOpen(true);
              }}
              onElementSelect={(nextSel) => {
                setSelectedElement(nextSel);
              }}
              onSelectionRectChange={({ rect, styles, hasOverrides }) => {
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
              }}
              onApplyElementStyle={handleApplyElementStyle}
              onToggleProperties={() => {
                setPropertiesOpen((prev) => {
                  const next = !prev;
                  if (next) setNotesOpen(false);
                  return next;
                });
              }}
              onEditModeAvailable={() => {
                // Keep canvas clean on load.
              }}
              onOpenFullWindow={(frame) => {
                setFullWindowFrame({
                  frameId: frame.id,
                  title: frame.title,
                  width: frame.width,
                  height: frame.height,
                });
                setViewMode('full-window');
              }}
              onExportArtboard={(format, frameId) => handleExportArtifact(format, frameId)}
              onCreateComment={handleCreateComment}
            />
          ) : null}

          {propertiesOpen && artifactDetail && currentProject ? (
            <PropertiesDrawer
              selection={selectedElement}
              saveState={saveState}
              saveError={saveError}
              onApplyStyle={handleApplyElementStyle}
              onResetElement={handleResetElementStyle}
              onRetrySave={() => void persistLatestHtml()}
              onClose={() => setPropertiesOpen(false)}
            />
          ) : null}

          {notesOpen && artifactDetail && currentProject ? (
            <NotesDrawer
              projectId={currentProject.id}
              artifactId={artifactDetail.meta.id}
              artifactTitle={artifactDetail.meta.title}
              comments={artifactDetail.comments}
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
        <ErrorDialog
          open={Boolean(dialogError)}
          error={dialogError}
          retryLabel={dialogError?.retryLabel}
          onRetry={dialogError?.onRetry}
          onClose={() => setDialogError(null)}
        />
      </div>
    </TooltipProvider>
  );
};

export default App;
