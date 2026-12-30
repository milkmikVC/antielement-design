import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '@iconify/react';
import type {
  AgentActivityState,
  ArtifactLocks,
  CommentAnchor,
  CommentItem,
  DesignSystemTokenPatch,
  DownloadableVendorLibId,
  ExportFormat,
  ExportProgressEvent,
  TweakSchemaMap,
  VendorLibStatus,
  WorkspaceFontEntry,
} from '@antielement/shared';
import { useI18n } from '../i18n';
import { useCanvasSource } from '../lib/useCanvasSource';
import { useCanvasView } from '../lib/useCanvasView';
import { getShortcutLabel } from '../lib/platform';
import {
  injectSingleCanvasRuntime,
  type CanvasRuntimeI18nStrings,
  type CanvasViewportSnapshot,
  type CommentVisibility,
} from '../lib/singleCanvasRuntime';
import type {
  ComputedElementStyles,
  SelectedElementInfo,
  SelectionScreenRect,
} from '../lib/styleOverrides';
import {
  buildBundledBuiltinFontFaceCss,
  getAllBuiltinCdnStylesheetUrls,
  getBuiltinCdnStylesheetUrlsForSources,
  mergeStylesheetUrls,
  useBuiltinCdnFontsActivated,
} from '../lib/builtinFontsRuntime';
import { ArtboardExportMenu, type ArtboardExportTarget } from './ArtboardExportMenu';
import {
  CanvasContextMenu,
  type CanvasContextAction,
  type CanvasContextMenuState,
} from './CanvasContextMenu';
import {
  DesignSystemTokenEditorPopover,
  type DsEditorState,
  type DsTypeLiveView,
} from './DesignSystemTokenEditorPopover';
import { ElementSelectionToolbar } from './ElementSelectionToolbar';
import { MissingVendorLibBanner } from './MissingVendorLibBanner';
import { Button } from './ui/button';
import { Textarea } from './ui/textarea';

export type CanvasToolMode = 'interact' | 'hand' | 'comment';
export type CanvasViewMode = 'overview' | 'single';
export type SingleFitMode = 'fill' | 'fit';
export type StudioTheme = 'dark' | 'light';

export interface CanvasFrameInfo {
  id: string;
  title: string;
  width: number;
  height: number;
}

interface PendingCommentDraft {
  anchor: CommentAnchor;
  label: string;
  x: number;
  y: number;
}

export type CanvasShortcutAction = CanvasContextAction | 'undo' | 'redo';
export type { CanvasContextAction, CanvasContextMenuState, CommentVisibility };

const DEFAULT_COMMENT_VISIBILITY: CommentVisibility = {
  showOpen: true,
  showResolved: false,
};

interface ArtifactViewportProps {
  artifactId: string;
  initialViewport?: CanvasViewportSnapshot;
  html: string;
  updatedAt?: string;
  incremental?: boolean;
  isDesignSystem?: boolean;
  artifactLocked: boolean;
  locks: ArtifactLocks;
  toolMode: CanvasToolMode;
  studioTheme: StudioTheme;
  comments: CommentItem[];
  commentVisibility?: CommentVisibility;
  highlightedCommentId: string | null;
  selectedElement: SelectedElementInfo | null;
  propertiesOpen: boolean;
  workspaceFontCss?: string;
  workspaceStylesheetUrls?: string[];
  workspaceFonts?: WorkspaceFontEntry[];
  pageFonts?: string[];
  systemFonts?: string[];
  fontsLoading?: boolean;
  vendorScripts?: Record<string, string>;
  vendorScriptsReady?: boolean;
  vendorLibs?: VendorLibStatus[];
  liveTweakEdits?: Record<string, unknown> | null;
  onInstallVendorLib?: (libId: DownloadableVendorLibId) => Promise<unknown>;
  onExportWorkspaceFont?: (font: WorkspaceFontEntry) => Promise<void> | void;
  onRemoveWorkspaceFont?: (font: WorkspaceFontEntry) => Promise<void> | void;
  totalFrames: number;
  frames?: CanvasFrameInfo[];
  agentActivity?: AgentActivityState | null;
  onDismissAgentActivity?: () => void;
  exporting: boolean;
  exportProgress: ExportProgressEvent | null;
  canPasteForTarget: (targetKind: 'artifact' | 'frame' | 'element') => boolean;
  hasCopiedProperties: boolean;
  copyingPng: boolean;
  canDeleteContextTarget: (menu: CanvasContextMenuState) => boolean;
  registerIframe: (iframe: HTMLIFrameElement | null) => void;
  onViewportStateChange: (state: {
    viewport?: CanvasViewportSnapshot;
    zoom: number;
    focusedFrameId: string | null;
    viewMode: CanvasViewMode;
    singleFitMode: SingleFitMode;
    playingFrameId: string | null;
    frames?: CanvasFrameInfo[];
  }) => void;
  onPinSelect: (commentId: string) => void;
  onElementSelect: (selection: SelectedElementInfo | null) => void;
  onFrameContainerSelect: (
    frame: {
      frameId: string;
      frameTitle: string;
      isLocked: boolean;
      styles?: ComputedElementStyles;
    } | null,
  ) => void;
  onFrameStylesUpdated: (frameId: string, styles: ComputedElementStyles) => void;
  onContextAction: (action: CanvasContextAction, menu: CanvasContextMenuState) => void;
  onCanvasShortcut: (action: CanvasShortcutAction) => void;
  onSelectionLockChange: (isLocked: boolean) => void;
  onSelectionRectChange: (payload: {
    rect: SelectionScreenRect;
    styles?: ComputedElementStyles;
    hasOverrides?: boolean;
  }) => void;
  onApplyElementStyle: (patch: Record<string, string | null>) => void;
  onDsTokenCommit?: (patch: DesignSystemTokenPatch) => Promise<void>;
  onToggleProperties: () => void;
  onToggleArtifactLock: () => void;
  onToggleFrameLock: (frameId: string) => void;
  onToggleElementLock: (entry: {
    frameId: string;
    selector: string;
    dcId?: string;
    label?: string;
  }) => void;
  onLockBlockedNotice: (message: string) => void;
  onEditModeAvailable: (schema?: TweakSchemaMap | null) => void;
  onEditModeSetKeys?: (edits: Record<string, unknown>) => void;
  onPageFontsChange?: (families: string[]) => void;
  onOpenFullWindow: (frame: CanvasFrameInfo) => void;
  onExportArtboard: (format: ExportFormat, frameId: string) => Promise<void>;
  onCreateComment: (anchor: CommentAnchor, body: string) => Promise<void>;
}

export const ArtifactViewport: React.FC<ArtifactViewportProps> = ({
  artifactId,
  initialViewport,
  html,
  updatedAt,
  incremental = false,
  isDesignSystem = false,
  artifactLocked,
  locks,
  toolMode,
  studioTheme,
  comments,
  commentVisibility = DEFAULT_COMMENT_VISIBILITY,
  highlightedCommentId,
  selectedElement,
  propertiesOpen,
  workspaceFontCss = '',
  workspaceStylesheetUrls = [],
  workspaceFonts = [],
  pageFonts = [],
  systemFonts = [],
  fontsLoading = false,
  vendorScripts,
  vendorScriptsReady = true,
  vendorLibs = [],
  liveTweakEdits = null,
  onInstallVendorLib,
  onExportWorkspaceFont,
  onRemoveWorkspaceFont,
  totalFrames,
  frames = [],
  agentActivity = null,
  onDismissAgentActivity,
  exporting,
  exportProgress,
  canPasteForTarget,
  hasCopiedProperties,
  copyingPng,
  canDeleteContextTarget,
  registerIframe,
  onViewportStateChange,
  onPinSelect,
  onElementSelect,
  onFrameContainerSelect,
  onFrameStylesUpdated,
  onContextAction,
  onCanvasShortcut,
  onSelectionLockChange,
  onSelectionRectChange,
  onApplyElementStyle,
  onDsTokenCommit,
  onToggleProperties,
  onToggleArtifactLock: _onToggleArtifactLock,
  onToggleFrameLock,
  onToggleElementLock,
  onLockBlockedNotice,
  onEditModeAvailable,
  onEditModeSetKeys,
  onPageFontsChange,
  onOpenFullWindow,
  onExportArtboard,
  onCreateComment,
}) => {
  const { t } = useI18n();
  const tRef = useRef(t);
  tRef.current = t;
  const stageRef = useRef<HTMLDivElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const latestViewportRef = useRef<CanvasViewportSnapshot | null>(initialViewport ?? null);
  const agentActivityRef = useRef<AgentActivityState | null>(agentActivity);
  agentActivityRef.current = agentActivity;
  const [draft, setDraft] = useState<PendingCommentDraft | null>(null);
  const [exportMenuTarget, setExportMenuTarget] = useState<ArtboardExportTarget | null>(null);
  const [dsEditor, setDsEditor] = useState<DsEditorState | null>(null);
  const [contextMenu, setContextMenu] = useState<CanvasContextMenuState | null>(null);
  const [transforming, setTransforming] = useState(false);
  const [commentText, setCommentText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [stageSize, setStageSize] = useState<{ width: number; height: number }>({
    width: 1200,
    height: 800,
  });

  const callbacksRef = useRef({
    onViewportStateChange,
    onPinSelect,
    onElementSelect,
    onFrameContainerSelect,
    onFrameStylesUpdated,
    onCanvasShortcut,
    onSelectionLockChange,
    onSelectionRectChange,
    onDsTokenCommit,
    onToggleFrameLock,
    onLockBlockedNotice,
    onEditModeAvailable,
    onEditModeSetKeys,
    onPageFontsChange,
    onOpenFullWindow,
  });
  callbacksRef.current = {
    onViewportStateChange,
    onPinSelect,
    onElementSelect,
    onFrameContainerSelect,
    onFrameStylesUpdated,
    onCanvasShortcut,
    onSelectionLockChange,
    onSelectionRectChange,
    onDsTokenCommit,
    onToggleFrameLock,
    onLockBlockedNotice,
    onEditModeAvailable,
    onEditModeSetKeys,
    onPageFontsChange,
    onOpenFullWindow,
  };
  const builtinCdnActivated = useBuiltinCdnFontsActivated();
  const effectiveStylesheetUrls = useMemo(
    () =>
      mergeStylesheetUrls(
        workspaceStylesheetUrls,
        builtinCdnActivated
          ? getAllBuiltinCdnStylesheetUrls()
          : getBuiltinCdnStylesheetUrlsForSources([html]),
      ),
    [workspaceStylesheetUrls, builtinCdnActivated, html],
  );
  const workspaceFontCssRef = useRef(workspaceFontCss);
  workspaceFontCssRef.current = workspaceFontCss;
  const effectiveStylesheetUrlsRef = useRef(effectiveStylesheetUrls);
  effectiveStylesheetUrlsRef.current = effectiveStylesheetUrls;
  const stageWidthRef = useRef(stageSize.width);
  stageWidthRef.current = stageSize.width;
  const stageHeightRef = useRef(stageSize.height);
  stageHeightRef.current = stageSize.height;
  const artifactLockedRef = useRef(artifactLocked);
  artifactLockedRef.current = artifactLocked;

  const fontFaceCss = useMemo(() => buildBundledBuiltinFontFaceCss(), []);

  const runtimeI18n = useMemo<CanvasRuntimeI18nStrings>(
    () => ({
      play: t('runtime.play'),
      exitPlay: t('runtime.exitPlay'),
      replay: t('canvas.replay'),
      openFullWindow: t('runtime.openFullWindow'),
      exportArtboard: t('runtime.exportArtboard'),
      backToOverview: t('runtime.backToOverview'),
      exitPlayAndOverview: t('runtime.exitPlayAndOverview'),
      lockPage: t('runtime.lockPage'),
      unlockPage: t('runtime.unlockPage'),
      artifactLocked: t('runtime.artifactLocked'),
      lockedSuffix: t('runtime.lockedSuffix'),
      agentWorking: t('runtime.agentWorking'),
      agentUpdated: t('runtime.agentUpdated'),
    }),
    [t],
  );
  const runtimeI18nRef = useRef(runtimeI18n);
  runtimeI18nRef.current = runtimeI18n;
  const liveTweakEditsRef = useRef(liveTweakEdits);
  liveTweakEditsRef.current = liveTweakEdits;

  // Any change to the injected runtime must reload from the newest saved HTML.
  const config = useMemo(
    () => ({ artifactId, fontFaceCss, isDesignSystem, vendorScripts, vendorScriptsReady }),
    [artifactId, fontFaceCss, isDesignSystem, vendorScripts, vendorScriptsReady],
  );
  const source = useCanvasSource(iframeRef, html, incremental && !isDesignSystem, config, () => {
    callbacksRef.current.onElementSelect(null);
    callbacksRef.current.onFrameContainerSelect(null);
  });
  useCanvasView(iframeRef, artifactId, updatedAt, source.key, source.isReady);
  const injectedHtml = useMemo(() => {
    if (!source.html || !source.config.vendorScriptsReady) {
      return '';
    }
    return injectSingleCanvasRuntime(source.html, {
      fontFaceCss: source.config.fontFaceCss,
      workspaceFontCss: workspaceFontCssRef.current,
      stylesheetUrls: effectiveStylesheetUrlsRef.current,
      isDesignSystem: source.config.isDesignSystem,
      i18n: runtimeI18nRef.current,
      initialViewport: latestViewportRef.current,
      vendorScripts: source.config.vendorScripts,
    });
  }, [source.html, source.key, source.config]);

  const syncIframeState = () => {
    const win = iframeRef.current?.contentWindow;
    if (!win) {
      return;
    }
    win.postMessage({ type: '__studio_set_mode', mode: toolMode }, '*');
    win.postMessage({ type: '__studio_set_theme', theme: studioTheme }, '*');
    win.postMessage({ type: '__studio_set_i18n', strings: runtimeI18n }, '*');
    win.postMessage(
      {
        type: '__studio_sync_fonts',
        fontFaceCss: workspaceFontCss,
        stylesheetUrls: effectiveStylesheetUrls,
      },
      '*',
    );
    win.postMessage(
      {
        type: '__studio_sync_comments',
        comments,
        highlightedCommentId,
        visibility: commentVisibility,
      },
      '*',
    );
    win.postMessage(
      {
        type: '__studio_sync_locks',
        artifactLocked,
        locks,
      },
      '*',
    );
    const activeAct = agentActivityRef.current;
    win.postMessage(
      {
        type: '__studio_agent_activity',
        activity: activeAct
          ? {
              phase: activeAct.phase,
              frameId: activeAct.frameId ?? null,
              message: activeAct.message,
            }
          : null,
      },
      '*',
    );
    const activeTweaks = liveTweakEditsRef.current;
    if (activeTweaks && Object.keys(activeTweaks).length > 0) {
      win.postMessage({ type: '__studio_apply_tweaks', edits: activeTweaks }, '*');
    }
  };

  useEffect(() => {
    syncIframeState();
  }, [
    toolMode,
    studioTheme,
    comments,
    commentVisibility,
    highlightedCommentId,
    runtimeI18n,
    artifactLocked,
    locks,
    workspaceFontCss,
    effectiveStylesheetUrls,
    agentActivity,
  ]);

  useEffect(() => {
    if (!agentActivity || (agentActivity.phase !== 'working' && agentActivity.phase !== 'applying')) {
      setElapsedSec(0);
      return;
    }
    const startMs = Date.parse(agentActivity.startedAt);
    const compute = () => {
      if (Number.isNaN(startMs)) {
        setElapsedSec(0);
        return;
      }
      setElapsedSec(Math.max(0, Math.floor((Date.now() - startMs) / 1000)));
    };
    compute();
    const timer = window.setInterval(compute, 1000);
    return () => window.clearInterval(timer);
  }, [agentActivity]);

  const dsEditorRef = useRef(dsEditor);
  dsEditorRef.current = dsEditor;

  const dismissDsEditor = () => {
    if (dsEditorRef.current) {
      iframeRef.current?.contentWindow?.postMessage(
        { type: '__studio_ds_close_editor' },
        '*',
      );
    }
    setDsEditor(null);
  };

  useEffect(() => {
    if (artifactLocked) {
      dismissDsEditor();
      setDraft(null);
    }
  }, [artifactLocked]);

  useEffect(() => {
    if (toolMode !== 'interact') {
      setContextMenu(null);
      dismissDsEditor();
    }
  }, [toolMode]);

  useEffect(() => {
    if (!contextMenu) {
      return;
    }
    const isInsideMenu = (target: EventTarget | null) =>
      target instanceof Element && Boolean(target.closest('[data-ae-context-menu="1"]'));
    const onDismissPointer = (e: PointerEvent) => {
      if (isInsideMenu(e.target)) {
        return;
      }
      setContextMenu(null);
    };
    const onDismissWheel = (e: WheelEvent) => {
      if (isInsideMenu(e.target)) {
        return;
      }
      setContextMenu(null);
    };
    const onDismissKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setContextMenu(null);
      }
    };
    const onDismissBlur = () => setContextMenu(null);
    window.addEventListener('pointerdown', onDismissPointer, true);
    window.addEventListener('wheel', onDismissWheel, true);
    window.addEventListener('keydown', onDismissKey, true);
    window.addEventListener('blur', onDismissBlur);
    return () => {
      window.removeEventListener('pointerdown', onDismissPointer, true);
      window.removeEventListener('wheel', onDismissWheel, true);
      window.removeEventListener('keydown', onDismissKey, true);
      window.removeEventListener('blur', onDismissBlur);
    };
  }, [contextMenu]);

  useEffect(() => {
    setDraft(null);
    setExportMenuTarget(null);
    setDsEditor(null);
    setContextMenu(null);
    setTransforming(false);
    setCommentText('');
  }, [artifactId]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) {
      return;
    }
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setStageSize({ width: rect.width, height: rect.height });
      }
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const iframeWin = iframeRef.current?.contentWindow;
      if (!iframeWin || event.source !== iframeWin) {
        return;
      }
      const data = event.data as Record<string, unknown> | null;
      if (!data || typeof data !== 'object') {
        return;
      }
      const cbs = callbacksRef.current;
      if (data.type === '__studio_viewport_state') {
        const nextZoom = typeof data.zoom === 'number' ? data.zoom : 1;
        const nextFocusedFrameId =
          typeof data.focusedFrameId === 'string' ? data.focusedFrameId : null;
        const nextViewMode: CanvasViewMode = data.viewMode === 'single' ? 'single' : 'overview';
        const nextSingleFitMode: SingleFitMode = data.singleFitMode === 'fit' ? 'fit' : 'fill';
        if (typeof data.x === 'number' && typeof data.y === 'number') {
          latestViewportRef.current = {
            x: data.x,
            y: data.y,
            zoom: nextZoom,
            viewMode: nextViewMode,
            singleFitMode: nextSingleFitMode,
            focusedFrameId: nextFocusedFrameId,
          };
        }
        cbs.onViewportStateChange({
          viewport: latestViewportRef.current ?? undefined,
          zoom: nextZoom,
          focusedFrameId: nextFocusedFrameId,
          viewMode: nextViewMode,
          singleFitMode: nextSingleFitMode,
          playingFrameId: typeof data.playingFrameId === 'string' ? data.playingFrameId : null,
          ...(Array.isArray(data.frames) ? { frames: data.frames as CanvasFrameInfo[] } : {}),
        });
      } else if (data.type === '__studio_pin_click' && typeof data.commentId === 'string') {
        cbs.onPinSelect(data.commentId);
      } else if (data.type === '__edit_mode_available') {
        const schema =
          data.schema && typeof data.schema === 'object'
            ? (data.schema as TweakSchemaMap)
            : null;
        cbs.onEditModeAvailable(schema);
      } else if (data.type === '__edit_mode_set_keys') {
        const edits = (
          data.edits && typeof data.edits === 'object'
            ? data.edits
            : data.keys && typeof data.keys === 'object'
              ? data.keys
              : null
        ) as Record<string, unknown> | null;
        if (edits && Object.keys(edits).length > 0) {
          cbs.onEditModeSetKeys?.(edits);
        }
      } else if (data.type === '__studio_page_fonts' && Array.isArray(data.families)) {
        const list = data.families.filter((f): f is string => typeof f === 'string' && f.trim().length > 0);
        cbs.onPageFontsChange?.(list);
      } else if (data.type === '__studio_open_full_window' && typeof data.frameId === 'string') {
        const w = typeof data.width === 'number' ? data.width : 1440;
        const h =
          typeof data.height === 'number'
            ? data.height
            : w <= 480
              ? 844
              : Math.round((w * 900) / 1440);
        cbs.onOpenFullWindow({
          id: data.frameId,
          title: typeof data.title === 'string' ? data.title : data.frameId,
          width: w,
          height: h,
        });
      } else if (data.type === '__studio_download_artifact') {
        const fid = typeof data.frameId === 'string' ? data.frameId : 'main';
        const ftitle = typeof data.title === 'string' ? data.title : fid;
        const fw = typeof data.width === 'number' ? data.width : 1440;
        const fh = typeof data.height === 'number' ? data.height : 900;
        const cx = typeof data.clientX === 'number' ? data.clientX : stageWidthRef.current - 24;
        const cy = typeof data.clientY === 'number' ? data.clientY : 72;
        setExportMenuTarget({
          frameId: fid,
          title: ftitle,
          width: fw,
          height: fh,
          x: cx,
          y: cy,
        });
      } else if (data.type === '__studio_viewport_transform_active') {
        setTransforming(Boolean(data.active));
      } else if (data.type === '__studio_dismiss_context_menu') {
        setContextMenu(null);
      } else if (data.type === '__studio_element_selected') {
        const nextSel = (data.selection as SelectedElementInfo | null) ?? null;
        if (nextSel) {
          setContextMenu(null);
        }
        cbs.onElementSelect(nextSel);
      } else if (data.type === '__studio_frame_selected') {
        if (typeof data.frameId === 'string') {
          cbs.onFrameContainerSelect({
            frameId: data.frameId,
            frameTitle: typeof data.frameTitle === 'string' ? data.frameTitle : data.frameId,
            isLocked: Boolean(data.isLocked),
            styles: data.styles as ComputedElementStyles | undefined,
          });
        } else {
          cbs.onFrameContainerSelect(null);
        }
      } else if (
        data.type === '__studio_frame_styles_updated' &&
        typeof data.frameId === 'string' &&
        data.styles
      ) {
        cbs.onFrameStylesUpdated(data.frameId, data.styles as ComputedElementStyles);
      } else if (data.type === '__studio_canvas_shortcut' && typeof data.action === 'string') {
        cbs.onCanvasShortcut(data.action as CanvasShortcutAction);
      } else if (data.type === '__studio_selection_lock_state') {
        cbs.onSelectionLockChange(Boolean(data.isLocked));
      } else if (data.type === '__studio_toggle_frame_lock' && typeof data.frameId === 'string') {
        cbs.onToggleFrameLock(data.frameId);
      } else if (data.type === '__studio_lock_blocked') {
        const noticeKey =
          data.scope === 'artifact'
            ? 'canvas.noticeCommentArtifactLocked'
            : data.scope === 'frame'
              ? 'canvas.noticeCommentPageGenericLocked'
              : 'canvas.noticeCommentElementLocked';
        cbs.onLockBlockedNotice(tRef.current(noticeKey));
      } else if (data.type === '__studio_context_menu') {
        const cx = typeof data.clientX === 'number' ? data.clientX : 200;
        const cy = typeof data.clientY === 'number' ? data.clientY : 160;
        const elRectRaw = data.elementRect as
          | { x?: unknown; y?: unknown; width?: unknown; height?: unknown }
          | undefined;
        setContextMenu({
          targetKind:
            data.targetKind === 'artifact'
              ? 'artifact'
              : data.targetKind === 'frame'
                ? 'frame'
                : 'element',
          frameId: typeof data.frameId === 'string' ? data.frameId : undefined,
          frameTitle: typeof data.frameTitle === 'string' ? data.frameTitle : undefined,
          frameIndex: typeof data.frameIndex === 'number' ? data.frameIndex : undefined,
          totalFrames: typeof data.totalFrames === 'number' ? data.totalFrames : undefined,
          selector: typeof data.selector === 'string' ? data.selector : undefined,
          dcId: typeof data.dcId === 'string' ? data.dcId : undefined,
          label: typeof data.label === 'string' ? data.label : undefined,
          styles: data.styles as ComputedElementStyles | undefined,
          elementRect:
            elRectRaw &&
            typeof elRectRaw.x === 'number' &&
            typeof elRectRaw.y === 'number' &&
            typeof elRectRaw.width === 'number' &&
            typeof elRectRaw.height === 'number'
              ? {
                  x: elRectRaw.x,
                  y: elRectRaw.y,
                  width: elRectRaw.width,
                  height: elRectRaw.height,
                }
              : undefined,
          outerHtml: typeof data.outerHtml === 'string' ? data.outerHtml : undefined,
          canMoveFirst: typeof data.canMoveFirst === 'boolean' ? data.canMoveFirst : undefined,
          canMoveLast: typeof data.canMoveLast === 'boolean' ? data.canMoveLast : undefined,
          isLocked: Boolean(data.isLocked),
          frameLocked: Boolean(data.frameLocked),
          artifactLocked: Boolean(data.artifactLocked),
          x: cx,
          y: cy,
        });
      } else if (data.type === '__studio_selection_rect' && data.rect) {
        cbs.onSelectionRectChange({
          rect: data.rect as SelectionScreenRect,
          styles: data.styles as ComputedElementStyles | undefined,
          hasOverrides:
            typeof data.hasOverrides === 'boolean' ? data.hasOverrides : undefined,
        });
      } else if (data.type === '__studio_comment_pick') {
        const anchor = data.anchor as CommentAnchor | undefined;
        if (!anchor) {
          return;
        }
        const stageRect = stageRef.current?.getBoundingClientRect();
        const clientX = typeof data.clientX === 'number' ? data.clientX : 240;
        const clientY = typeof data.clientY === 'number' ? data.clientY : 180;
        const maxW = stageRect ? stageRect.width : window.innerWidth;
        const maxH = stageRect ? stageRect.height : window.innerHeight;
        setDraft({
          anchor,
          label: typeof data.label === 'string' ? data.label : anchor.frameId || 'canvas',
          x: Math.max(16, Math.min(maxW - 316, clientX + 12)),
          y: Math.max(16, Math.min(maxH - 188, clientY + 12)),
        });
        setCommentText('');
      } else if (data.type === '__studio_ds_open_editor' && data.rect) {
        if (artifactLockedRef.current) {
          cbs.onLockBlockedNotice(tRef.current('canvas.noticeDsLockedEditTokens'));
          return;
        }
        const rect = data.rect as DsEditorState['rect'];
        if (data.editorKind === 'color' && typeof data.tokenName === 'string') {
          setDsEditor({
            editorKind: 'color',
            tokenName: data.tokenName,
            value: typeof data.value === 'string' ? data.value : '#000000',
            rect,
          });
        } else if (
          data.editorKind === 'type' &&
          typeof data.groupName === 'string' &&
          typeof data.styleName === 'string'
        ) {
          setDsEditor({
            editorKind: 'type',
            groupName: data.groupName,
            styleName: data.styleName,
            familyKey: typeof data.familyKey === 'string' ? data.familyKey : 'sans',
            familyLabel: typeof data.familyLabel === 'string' ? data.familyLabel : 'Sans',
            families:
              data.families && typeof data.families === 'object'
                ? (data.families as Record<string, string>)
                : { sans: 'system-ui, sans-serif' },
            fontSize: typeof data.fontSize === 'string' ? data.fontSize : '14px',
            lineHeight: typeof data.lineHeight === 'string' ? data.lineHeight : '20px',
            fontWeight: typeof data.fontWeight === 'string' ? data.fontWeight : '500',
            letterSpacing: typeof data.letterSpacing === 'string' ? data.letterSpacing : '0em',
            rect,
          });
        }
      } else if (data.type === '__studio_ds_token_commit' && data.patch) {
        if (artifactLockedRef.current) {
          cbs.onLockBlockedNotice(tRef.current('canvas.noticeDsLockedEditTokens'));
          return;
        }
        void cbs.onDsTokenCommit?.(data.patch as DesignSystemTokenPatch);
      }
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const handleOpenCommentFromSelection = () => {
    if (!selectedElement) {
      return;
    }
    const maxW = stageSize.width || window.innerWidth;
    const maxH = stageSize.height || window.innerHeight;
    const x = Math.max(16, Math.min(maxW - 316, selectedElement.rect.left + 12));
    const y = Math.max(
      16,
      Math.min(maxH - 188, selectedElement.rect.top + selectedElement.rect.height + 12),
    );
    setDraft({
      anchor: selectedElement.anchor,
      label: selectedElement.label,
      x,
      y,
    });
    setCommentText('');
  };

  const handleSubmitComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft || !commentText.trim() || submitting) {
      return;
    }
    setSubmitting(true);
    try {
      await onCreateComment(draft.anchor, commentText.trim());
      setDraft(null);
      setCommentText('');
    } finally {
      setSubmitting(false);
    }
  };

  if (!injectedHtml) {
    return null;
  }

  const isAgentWorking =
    agentActivity?.phase === 'working' || agentActivity?.phase === 'applying';
  const activityTargetFrameTitle = agentActivity?.frameId
    ? frames.find((f) => f.id === agentActivity.frameId)?.title ?? agentActivity.frameId
    : null;
  const activityLabel = (() => {
    if (!agentActivity) return '';
    if (agentActivity.message) return agentActivity.message;
    if (agentActivity.phase === 'working') return t('agent.workingDefault');
    if (agentActivity.phase === 'applying') return t('agent.applyingDefault');
    if (agentActivity.phase === 'error') return t('agent.errorDefault');
    if (agentActivity.operation === 'inject_fonts') return t('agent.doneFonts');
    if (agentActivity.operation === 'upsert_design_system_package') {
      return t('agent.doneDesignSystem');
    }
    if (activityTargetFrameTitle) {
      return t('agent.doneFrame', { frame: activityTargetFrameTitle });
    }
    return t('agent.doneDefault');
  })();
  const formattedElapsed = `${Math.floor(elapsedSec / 60)}:${String(elapsedSec % 60).padStart(2, '0')}`;

  return (
    <div ref={stageRef} className="relative h-full w-full overflow-hidden">
      <iframe
        key={source.key}
        ref={(el) => {
          iframeRef.current = el;
          registerIframe(el);
        }}
        className="block h-full w-full border-0 bg-background"
        title={`artifact-${artifactId}`}
        sandbox="allow-scripts allow-forms allow-modals allow-popups"
        srcDoc={injectedHtml}
        onLoad={() => { source.onLoad(); syncIframeState(); }}
      />

      {onInstallVendorLib && vendorLibs.some((lib) => !lib.installed && lib.tier === 'downloadable') ? (
        <div className="pointer-events-none absolute inset-x-0 top-3.5 z-30 flex justify-center px-4">
          <MissingVendorLibBanner
            missingLibs={vendorLibs}
            onInstallLib={onInstallVendorLib}
            className="pointer-events-auto w-full max-w-[460px]"
          />
        </div>
      ) : null}

      {agentActivity ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-4 z-30">
          <div
            role="status"
            aria-live="polite"
            className={`ae-glass ae-agent-pill-in pointer-events-auto absolute bottom-0 left-1/2 flex max-w-[min(520px,calc(100%-32px))] items-center gap-2.5 rounded-full border px-3.5 py-2 text-[12.5px] font-medium text-foreground shadow-[var(--ae-shadow-float)] ${
              agentActivity.phase === 'done'
                ? 'border-success/35'
                : agentActivity.phase === 'error'
                  ? 'border-danger/35'
                  : 'border-accent/35'
            }`}
          >
            {isAgentWorking ? (
              <span className="flex shrink-0 items-center gap-[3px] pl-0.5" aria-hidden="true">
                <span
                  className="ae-agent-wave-dot h-1.5 w-1.5 rounded-full bg-accent"
                  style={{ animationDelay: '0ms' }}
                />
                <span
                  className="ae-agent-wave-dot h-1.5 w-1.5 rounded-full bg-accent"
                  style={{ animationDelay: '160ms' }}
                />
                <span
                  className="ae-agent-wave-dot h-1.5 w-1.5 rounded-full bg-accent"
                  style={{ animationDelay: '320ms' }}
                />
              </span>
            ) : agentActivity.phase === 'done' ? (
              <Icon
                icon="heroicons:check-circle-solid"
                className="h-4 w-4 shrink-0 text-success"
              />
            ) : (
              <Icon
                icon="heroicons:exclamation-circle-solid"
                className="h-4 w-4 shrink-0 text-danger"
              />
            )}

            {agentActivity.host ? (
              <span className="shrink-0 rounded-full border border-border bg-surface/90 px-2 py-0.5 text-[10.5px] font-semibold text-muted-foreground">
                {agentActivity.host === 'codex'
                  ? t('agent.hostCodex')
                  : t('agent.hostAntigravity')}
              </span>
            ) : null}

            <span className="truncate">{activityLabel}</span>

            {isAgentWorking && activityTargetFrameTitle ? (
              <span className="max-w-[140px] shrink-0 truncate rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent">
                {activityTargetFrameTitle}
              </span>
            ) : null}

            {isAgentWorking && elapsedSec > 0 ? (
              <span className="shrink-0 font-mono text-[11px] tabular-nums text-subtle-foreground">
                {formattedElapsed}
              </span>
            ) : null}

            {onDismissAgentActivity ? (
              <button
                type="button"
                onClick={onDismissAgentActivity}
                aria-label={t('agent.dismissAria')}
                className="ml-0.5 inline-grid h-5 w-5 shrink-0 cursor-pointer place-items-center rounded-full text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground"
              >
                <Icon icon="heroicons:x-mark" className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {!isDesignSystem &&
      !artifactLocked &&
      toolMode === 'interact' &&
      selectedElement &&
      !draft &&
      !contextMenu &&
      !transforming ? (
        <ElementSelectionToolbar
          selection={selectedElement}
          stageWidth={stageSize.width}
          stageHeight={stageSize.height}
          propertiesOpen={propertiesOpen}
          onApplyStyle={onApplyElementStyle}
          onComment={handleOpenCommentFromSelection}
          onToggleProperties={onToggleProperties}
          onToggleLock={() =>
            onToggleElementLock({
              frameId: selectedElement.frameId,
              selector: selectedElement.selector,
              dcId: selectedElement.dcId,
              label: selectedElement.label,
            })
          }
        />
      ) : null}

      {contextMenu ? (
        <CanvasContextMenu
          menu={contextMenu}
          isDesignSystem={isDesignSystem}
          stageWidth={stageSize.width}
          stageHeight={stageSize.height}
          canPaste={canPasteForTarget(contextMenu.targetKind)}
          hasCopiedProperties={hasCopiedProperties}
          copyingPng={copyingPng}
          canDeleteTarget={canDeleteContextTarget(contextMenu)}
          onAction={(action) => {
            const target = contextMenu;
            setContextMenu(null);
            onContextAction(action, target);
          }}
        />
      ) : null}

      {isDesignSystem && dsEditor && toolMode === 'interact' ? (
        <DesignSystemTokenEditorPopover
          editor={dsEditor}
          stageWidth={stageSize.width}
          stageHeight={stageSize.height}
          workspaceFonts={workspaceFonts}
          pageFonts={pageFonts}
          systemFonts={systemFonts}
          fontsLoading={fontsLoading}
          onExportWorkspaceFont={onExportWorkspaceFont}
          onRemoveWorkspaceFont={onRemoveWorkspaceFont}
          onLiveUpdate={(patch: DesignSystemTokenPatch, typeView?: DsTypeLiveView) => {
            iframeRef.current?.contentWindow?.postMessage(
              {
                type: '__studio_ds_live_token_update',
                patch,
                ...(typeView ? { view: typeView } : {}),
              },
              '*',
            );
          }}
          onCommit={(patch) => {
            void callbacksRef.current.onDsTokenCommit?.(patch);
          }}
          onClose={() => {
            setDsEditor(null);
            iframeRef.current?.contentWindow?.postMessage(
              { type: '__studio_ds_close_editor' },
              '*',
            );
          }}
        />
      ) : null}

      {exportMenuTarget ? (
        <ArtboardExportMenu
          target={exportMenuTarget}
          totalFrames={totalFrames}
          stageWidth={stageSize.width}
          stageHeight={stageSize.height}
          exporting={exporting}
          progress={exportProgress}
          onSelectFormat={(format, frameId) => {
            void onExportArtboard(format, frameId).finally(() => {
              setExportMenuTarget(null);
            });
          }}
          onClose={() => {
            if (!exporting) setExportMenuTarget(null);
          }}
        />
      ) : null}

      {draft ? (
        <div
          className="ae-glass ae-pop-in absolute z-30 w-[300px] rounded-xl border border-border-strong p-3 shadow-[var(--ae-shadow-float)]"
          style={{ left: `${draft.x}px`, top: `${draft.y}px` }}
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="truncate font-mono text-[11px] font-medium text-accent">
              {draft.label}
            </span>
            <Button
              variant="ghost"
              size="icon"
              className="h-6 w-6 text-muted-foreground"
              onClick={() => setDraft(null)}
              aria-label={t('viewport.cancelCommentAria')}
            >
              <Icon icon="heroicons:x-mark" className="h-3.5 w-3.5" />
            </Button>
          </div>
          <form onSubmit={handleSubmitComment}>
            <Textarea
              autoFocus
              rows={3}
              className="min-h-[76px] resize-y"
              placeholder={t('viewport.commentPlaceholder')}
              value={commentText}
              onChange={(e) => setCommentText(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  void handleSubmitComment(e);
                } else if (e.key === 'Escape') {
                  setDraft(null);
                }
              }}
            />
            <div className="mt-2 flex items-center justify-between gap-2">
              <span className="text-[11px] text-subtle-foreground">
                {t('viewport.pinHint', { shortcut: getShortcutLabel('pinComment') })}
              </span>
              <div className="flex items-center gap-1.5">
                <Button variant="ghost" size="xs" onClick={() => setDraft(null)}>
                  {t('common.cancel')}
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="xs"
                  disabled={submitting || !commentText.trim()}
                >
                  {submitting ? t('viewport.pinning') : t('viewport.addComment')}
                </Button>
              </div>
            </div>
          </form>
        </div>
      ) : null}
    </div>
  );
};
