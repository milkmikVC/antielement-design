import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '@iconify/react';
import type {
  ArtifactLocks,
  CommentAnchor,
  CommentItem,
  DesignSystemTokenPatch,
  ExportFormat,
  ExportProgressEvent,
} from '@antielement/shared';
import { useI18n } from '../i18n';
import {
  injectSingleCanvasRuntime,
  type CanvasRuntimeI18nStrings,
} from '../lib/singleCanvasRuntime';
import type {
  ComputedElementStyles,
  SelectedElementInfo,
  SelectionScreenRect,
} from '../lib/styleOverrides';
import googleSansLatinExtUrl from '../assets/fonts/google-sans-latin-ext.woff2?url';
import googleSansLatinUrl from '../assets/fonts/google-sans-latin.woff2?url';
import { ArtboardExportMenu, type ArtboardExportTarget } from './ArtboardExportMenu';
import {
  DesignSystemTokenEditorPopover,
  type DsEditorState,
  type DsTypeLiveView,
} from './DesignSystemTokenEditorPopover';
import { ElementSelectionToolbar } from './ElementSelectionToolbar';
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

interface CanvasContextMenuState {
  targetKind: 'artifact' | 'frame' | 'element';
  frameId?: string;
  frameTitle?: string;
  selector?: string;
  dcId?: string;
  label?: string;
  isLocked: boolean;
  frameLocked: boolean;
  artifactLocked: boolean;
  x: number;
  y: number;
}

interface ArtifactViewportProps {
  artifactId: string;
  html: string;
  isDesignSystem?: boolean;
  artifactLocked: boolean;
  locks: ArtifactLocks;
  toolMode: CanvasToolMode;
  studioTheme: StudioTheme;
  comments: CommentItem[];
  highlightedCommentId: string | null;
  selectedElement: SelectedElementInfo | null;
  propertiesOpen: boolean;
  totalFrames: number;
  exporting: boolean;
  exportProgress: ExportProgressEvent | null;
  registerIframe: (iframe: HTMLIFrameElement | null) => void;
  onViewportStateChange: (state: {
    zoom: number;
    focusedFrameId: string | null;
    viewMode: CanvasViewMode;
    singleFitMode: SingleFitMode;
    playingFrameId: string | null;
    frames?: CanvasFrameInfo[];
  }) => void;
  onPinSelect: (commentId: string) => void;
  onElementSelect: (selection: SelectedElementInfo | null) => void;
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
  onEditModeAvailable: () => void;
  onOpenFullWindow: (frame: CanvasFrameInfo) => void;
  onExportArtboard: (format: ExportFormat, frameId: string) => Promise<void>;
  onCreateComment: (anchor: CommentAnchor, body: string) => Promise<void>;
}

export const ArtifactViewport: React.FC<ArtifactViewportProps> = ({
  artifactId,
  html,
  isDesignSystem = false,
  artifactLocked,
  locks,
  toolMode,
  studioTheme,
  comments,
  highlightedCommentId,
  selectedElement,
  propertiesOpen,
  totalFrames,
  exporting,
  exportProgress,
  registerIframe,
  onViewportStateChange,
  onPinSelect,
  onElementSelect,
  onSelectionLockChange,
  onSelectionRectChange,
  onApplyElementStyle,
  onDsTokenCommit,
  onToggleProperties,
  onToggleArtifactLock,
  onToggleFrameLock,
  onToggleElementLock,
  onLockBlockedNotice,
  onEditModeAvailable,
  onOpenFullWindow,
  onExportArtboard,
  onCreateComment,
}) => {
  const { t } = useI18n();
  const tRef = useRef(t);
  tRef.current = t;
  const stageRef = useRef<HTMLDivElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [draft, setDraft] = useState<PendingCommentDraft | null>(null);
  const [exportMenuTarget, setExportMenuTarget] = useState<ArtboardExportTarget | null>(null);
  const [dsEditor, setDsEditor] = useState<DsEditorState | null>(null);
  const [contextMenu, setContextMenu] = useState<CanvasContextMenuState | null>(null);
  const [commentText, setCommentText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [stageSize, setStageSize] = useState<{ width: number; height: number }>({
    width: 1200,
    height: 800,
  });

  const callbacksRef = useRef({
    onViewportStateChange,
    onPinSelect,
    onElementSelect,
    onSelectionLockChange,
    onSelectionRectChange,
    onDsTokenCommit,
    onToggleFrameLock,
    onLockBlockedNotice,
    onEditModeAvailable,
    onOpenFullWindow,
  });
  callbacksRef.current = {
    onViewportStateChange,
    onPinSelect,
    onElementSelect,
    onSelectionLockChange,
    onSelectionRectChange,
    onDsTokenCommit,
    onToggleFrameLock,
    onLockBlockedNotice,
    onEditModeAvailable,
    onOpenFullWindow,
  };
  const stageWidthRef = useRef(stageSize.width);
  stageWidthRef.current = stageSize.width;
  const stageHeightRef = useRef(stageSize.height);
  stageHeightRef.current = stageSize.height;
  const artifactLockedRef = useRef(artifactLocked);
  artifactLockedRef.current = artifactLocked;

  const fontFaceCss = useMemo(() => {
    const base = typeof window !== 'undefined' ? window.location.href : 'http://localhost/';
    const extHref = new URL(googleSansLatinExtUrl, base).href;
    const latinHref = new URL(googleSansLatinUrl, base).href;
    return [
      `@font-face { font-family: 'Google Sans'; font-style: normal; font-weight: 400 700; font-display: swap; src: url('${extHref}') format('woff2'); unicode-range: U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF; }`,
      `@font-face { font-family: 'Google Sans'; font-style: normal; font-weight: 400 700; font-display: swap; src: url('${latinHref}') format('woff2'); unicode-range: U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD; }`,
    ].join('\n');
  }, []);

  const runtimeI18n = useMemo<CanvasRuntimeI18nStrings>(
    () => ({
      play: t('runtime.play'),
      exitPlay: t('runtime.exitPlay'),
      openFullWindow: t('runtime.openFullWindow'),
      exportArtboard: t('runtime.exportArtboard'),
      backToOverview: t('runtime.backToOverview'),
      exitPlayAndOverview: t('runtime.exitPlayAndOverview'),
      lockPage: t('runtime.lockPage'),
      unlockPage: t('runtime.unlockPage'),
      artifactLocked: t('runtime.artifactLocked'),
      lockedSuffix: t('runtime.lockedSuffix'),
    }),
    [t],
  );
  const runtimeI18nRef = useRef(runtimeI18n);
  runtimeI18nRef.current = runtimeI18n;

  const injectedHtml = useMemo(() => {
    if (!html) {
      return '';
    }
    return injectSingleCanvasRuntime(html, {
      fontFaceCss,
      isDesignSystem,
      i18n: runtimeI18nRef.current,
    });
  }, [html, fontFaceCss, isDesignSystem]);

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
        type: '__studio_sync_comments',
        comments,
        highlightedCommentId,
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
  };

  useEffect(() => {
    syncIframeState();
  }, [toolMode, studioTheme, comments, highlightedCommentId, runtimeI18n, artifactLocked, locks]);

  useEffect(() => {
    if (artifactLocked) {
      setDsEditor(null);
      setDraft(null);
    }
  }, [artifactLocked]);

  useEffect(() => {
    if (toolMode !== 'interact') {
      setContextMenu(null);
    }
  }, [toolMode]);

  useEffect(() => {
    if (!contextMenu) {
      return;
    }
    const onDismissPointer = () => setContextMenu(null);
    const onDismissKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setContextMenu(null);
      }
    };
    window.addEventListener('pointerdown', onDismissPointer);
    window.addEventListener('keydown', onDismissKey);
    return () => {
      window.removeEventListener('pointerdown', onDismissPointer);
      window.removeEventListener('keydown', onDismissKey);
    };
  }, [contextMenu]);

  useEffect(() => {
    setDraft(null);
    setExportMenuTarget(null);
    setDsEditor(null);
    setContextMenu(null);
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
        cbs.onViewportStateChange({
          zoom: typeof data.zoom === 'number' ? data.zoom : 1,
          focusedFrameId: typeof data.focusedFrameId === 'string' ? data.focusedFrameId : null,
          viewMode: data.viewMode === 'single' ? 'single' : 'overview',
          singleFitMode: data.singleFitMode === 'fit' ? 'fit' : 'fill',
          playingFrameId: typeof data.playingFrameId === 'string' ? data.playingFrameId : null,
          ...(Array.isArray(data.frames) ? { frames: data.frames as CanvasFrameInfo[] } : {}),
        });
      } else if (data.type === '__studio_pin_click' && typeof data.commentId === 'string') {
        cbs.onPinSelect(data.commentId);
      } else if (data.type === '__edit_mode_available') {
        cbs.onEditModeAvailable();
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
      } else if (data.type === '__studio_element_selected') {
        setContextMenu(null);
        cbs.onElementSelect((data.selection as SelectedElementInfo | null) ?? null);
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
        const maxW = Math.max(240, stageWidthRef.current);
        const maxH = Math.max(180, stageHeightRef.current);
        setContextMenu({
          targetKind:
            data.targetKind === 'artifact'
              ? 'artifact'
              : data.targetKind === 'frame'
                ? 'frame'
                : 'element',
          frameId: typeof data.frameId === 'string' ? data.frameId : undefined,
          frameTitle: typeof data.frameTitle === 'string' ? data.frameTitle : undefined,
          selector: typeof data.selector === 'string' ? data.selector : undefined,
          dcId: typeof data.dcId === 'string' ? data.dcId : undefined,
          label: typeof data.label === 'string' ? data.label : undefined,
          isLocked: Boolean(data.isLocked),
          frameLocked: Boolean(data.frameLocked),
          artifactLocked: Boolean(data.artifactLocked),
          x: Math.max(12, Math.min(maxW - 220, cx)),
          y: Math.max(12, Math.min(maxH - 130, cy)),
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

  return (
    <div ref={stageRef} className="relative h-full w-full overflow-hidden">
      <iframe
        key={artifactId}
        ref={(el) => {
          iframeRef.current = el;
          registerIframe(el);
        }}
        className="block h-full w-full border-0 bg-background"
        title={`artifact-${artifactId}`}
        sandbox="allow-scripts allow-forms allow-modals allow-popups"
        srcDoc={injectedHtml}
        onLoad={syncIframeState}
      />

      {!isDesignSystem && !artifactLocked && toolMode === 'interact' && selectedElement && !draft ? (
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
        <div
          role="menu"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
          style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
          className="ae-glass ae-pop-in absolute z-40 min-w-[196px] rounded-[14px] border border-border-strong bg-surface/98 p-1.5 text-foreground shadow-[var(--ae-shadow-pop)] backdrop-blur-md"
        >
          {contextMenu.targetKind === 'artifact' || contextMenu.artifactLocked ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setContextMenu(null);
                onToggleArtifactLock();
              }}
              className="flex w-full cursor-pointer items-center gap-2 rounded-[9px] px-2.5 py-2 text-left text-[13px] text-foreground transition-colors hover:bg-black/[0.055]"
            >
              <Icon icon="lucide:lock-open" className="h-3.5 w-3.5 text-amber-600" />
              <span>{t('viewport.unlockArtifact')}</span>
            </button>
          ) : (
            <>
              {contextMenu.targetKind === 'element' && contextMenu.frameId && contextMenu.selector ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const target = contextMenu;
                    setContextMenu(null);
                    onToggleElementLock({
                      frameId: target.frameId!,
                      selector: target.selector!,
                      dcId: target.dcId,
                      label: target.label,
                    });
                  }}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-[9px] px-2.5 py-2 text-left text-[13px] text-foreground transition-colors hover:bg-black/[0.055]"
                >
                  <Icon
                    icon={contextMenu.isLocked ? 'lucide:lock-open' : 'lucide:lock'}
                    className={`h-3.5 w-3.5 ${contextMenu.isLocked ? 'text-amber-600' : 'text-foreground'}`}
                  />
                  <span>
                    {contextMenu.isLocked ? t('viewport.unlockElement') : t('viewport.lockElement')}
                  </span>
                </button>
              ) : null}

              {!isDesignSystem && contextMenu.frameId ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const fid = contextMenu.frameId!;
                    setContextMenu(null);
                    onToggleFrameLock(fid);
                  }}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-[9px] px-2.5 py-2 text-left text-[13px] text-foreground transition-colors hover:bg-black/[0.055]"
                >
                  <Icon
                    icon={
                      contextMenu.frameLocked ||
                      (contextMenu.targetKind === 'frame' && contextMenu.isLocked)
                        ? 'lucide:lock-open'
                        : 'lucide:lock'
                    }
                    className={`h-3.5 w-3.5 ${
                      contextMenu.frameLocked ||
                      (contextMenu.targetKind === 'frame' && contextMenu.isLocked)
                        ? 'text-amber-600'
                        : 'text-foreground'
                    }`}
                  />
                  <span>
                    {contextMenu.frameLocked ||
                    (contextMenu.targetKind === 'frame' && contextMenu.isLocked)
                      ? t('viewport.unlockPage')
                      : t('viewport.lockPage')}
                  </span>
                </button>
              ) : null}

              {isDesignSystem ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setContextMenu(null);
                    onToggleArtifactLock();
                  }}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-[9px] px-2.5 py-2 text-left text-[13px] text-foreground transition-colors hover:bg-black/[0.055]"
                >
                  <Icon icon="lucide:lock" className="h-3.5 w-3.5 text-foreground" />
                  <span>{t('viewport.lockDesignSystem')}</span>
                </button>
              ) : null}
            </>
          )}
        </div>
      ) : null}

      {isDesignSystem && dsEditor && toolMode === 'interact' ? (
        <DesignSystemTokenEditorPopover
          editor={dsEditor}
          stageWidth={stageSize.width}
          stageHeight={stageSize.height}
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
              <span className="text-[11px] text-subtle-foreground">{t('viewport.pinHint')}</span>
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
