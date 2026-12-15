import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '@iconify/react';
import type {
  AgentActivityState,
  AiHostIntegrationStatus,
  AiHostsIntegrationStatus,
  AppUpdateState,
  ArchiveArtifactResult,
  ArtifactDetail,
  ArtifactKind,
  ArtifactMeta,
  ProjectManifest,
} from '@antielement/shared';
import { APP_VERSION } from '@antielement/shared/version';
import {
  buildBundledBuiltinFontFaceCss,
  getBuiltinCdnStylesheetUrlsForSources,
} from '../lib/builtinFontsRuntime';
import { useI18n, type DesktopMessages } from '../i18n';
import type { Translator } from '@antielement/shared/i18n';
import { getTitlebarPaddingClass } from '../lib/platform';
import { buildThumbnailHtml, type ThumbnailPreviewPayload } from '../lib/singleCanvasRuntime';
import {
  ArtifactActionMenu,
  DeleteArtifactDialog,
  formatStorageBytes,
  RenameArtifactDialog,
  RestoreArtifactDialog,
} from './ArtifactActionMenu';
import { LanguageSwitcher } from './LanguageSwitcher';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { ThumbnailSkeleton } from './ui/skeleton';
import { Switch } from './ui/switch';

export type HomeLayoutView = 'grid' | 'list';
export type HomeTypeFilter = 'any' | ArtifactKind;
export type HomeSortBy = 'updated' | 'name';

export interface HomeArtifactEntry {
  project: ProjectManifest;
  artifact: ArtifactMeta;
}

interface HomeViewProps {
  projects: ProjectManifest[];
  wsConnected: boolean;
  daemonPort?: number;
  daemonBaseUrl?: string;
  daemonSessionToken?: string;
  trustedWorkspaces?: string[];
  deniedWorkspaces?: string[];
  hostsStatus: AiHostsIntegrationStatus | null;
  agentActivity?: AgentActivityState | null;
  updateState?: AppUpdateState | null;
  busyAction: boolean;
  onOpenArtifact: (projectId: string, artifactId: string) => void;
  onTogglePin: (projectId: string, artifact: ArtifactMeta) => Promise<void>;
  onToggleLock: (projectId: string, artifact: ArtifactMeta) => Promise<void>;
  onArchiveArtifact: (projectId: string, artifact: ArtifactMeta) => Promise<ArchiveArtifactResult>;
  onUnarchiveArtifact: (
    projectId: string,
    artifact: ArtifactMeta,
    options?: { openAfterRestore?: boolean; suppressErrorDialog?: boolean },
  ) => Promise<void>;
  onRenameArtifact: (projectId: string, artifact: ArtifactMeta, nextTitle: string) => Promise<void>;
  onDuplicateArtifact: (projectId: string, artifact: ArtifactMeta) => Promise<void>;
  onMoveArtifact: (
    sourceProjectId: string,
    artifact: ArtifactMeta,
    targetProjectId: string,
  ) => Promise<void>;
  onDeleteArtifact: (projectId: string, artifact: ArtifactMeta) => Promise<void>;
  onCreateProject: (name: string) => Promise<void>;
  onUpdateProjectWorkspaces: (projectId: string, workspacePaths: string[]) => Promise<boolean>;
  onToggleWorkspaceTrust?: (workspacePath: string, trusted: boolean) => Promise<void>;
  onCreateStarterArtifact: (projectId: string, kind: ArtifactKind, title?: string) => Promise<void>;
  onOpenImport: (droppedFile?: File) => void;
  onOpenCapture: () => void;
  onOpenHostsGuide: () => void;
  onOpenChangelog: () => void;
}

function formatRelativeTime(iso: string, t: Translator<DesktopMessages>): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
  if (Number.isNaN(diffSec) || diffSec < 60) {
    return t('home.timeJustNow');
  }
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) {
    return t('home.timeMinutesAgo', { count: mins });
  }
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) {
    return t('home.timeHoursAgo', { count: hrs });
  }
  const days = Math.floor(hrs / 24);
  return t('home.timeDaysAgo', { count: days });
}

const MAX_THUMBNAIL_IMAGE_CACHE = 48;
const MAX_IFRAME_HTML_CACHE = 16;
const MAX_CONCURRENT_THUMB_FETCHES = 3;

interface CachedThumbnailImage {
  dataUrl: string;
  width: number;
  height: number;
}

class LruCache<K, V> {
  private readonly map = new Map<K, V>();
  private readonly maxEntries: number;

  constructor(maxEntries: number) {
    this.maxEntries = maxEntries;
  }

  get(key: K): V | undefined {
    const val = this.map.get(key);
    if (val === undefined) {
      return undefined;
    }
    this.map.delete(key);
    this.map.set(key, val);
    return val;
  }

  set(key: K, value: V): void {
    if (this.map.has(key)) {
      this.map.delete(key);
    }
    this.map.set(key, value);
    while (this.map.size > this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.map.delete(oldestKey);
    }
  }
}

const thumbnailImageCache = new LruCache<string, CachedThumbnailImage>(MAX_THUMBNAIL_IMAGE_CACHE);
const iframeHtmlCache = new LruCache<string, ThumbnailPreviewPayload>(MAX_IFRAME_HTML_CACHE);

let activeThumbFetches = 0;
const thumbFetchQueue: Array<() => void> = [];

async function withThumbFetchSlot<T>(signal: AbortSignal, fn: () => Promise<T>): Promise<T> {
  if (signal.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  if (activeThumbFetches >= MAX_CONCURRENT_THUMB_FETCHES) {
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        const idx = thumbFetchQueue.indexOf(grant);
        if (idx >= 0) {
          thumbFetchQueue.splice(idx, 1);
        }
        reject(new DOMException('Aborted', 'AbortError'));
      };
      const grant = () => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      };
      signal.addEventListener('abort', onAbort, { once: true });
      thumbFetchQueue.push(grant);
    });
  }
  activeThumbFetches += 1;
  try {
    return await fn();
  } finally {
    activeThumbFetches = Math.max(0, activeThumbFetches - 1);
    const next = thumbFetchQueue.shift();
    if (next) {
      next();
    }
  }
}

const ArtifactThumbnailFallback: React.FC<{ artifact: ArtifactMeta; compact?: boolean }> = ({
  artifact,
  compact = false,
}) => {
  const { t } = useI18n();
  const isDs = artifact.kind === 'design-system';

  if (compact) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-surface-elevated text-subtle-foreground">
        <Icon
          icon={isDs ? 'heroicons:swatch' : 'heroicons:rectangle-stack'}
          className="h-3.5 w-3.5"
        />
      </div>
    );
  }

  return (
    <div className="flex h-full w-full flex-col justify-between p-3 text-left">
      <div className="flex items-center justify-between text-[10px] font-medium text-muted-foreground">
        <span>{isDs ? t('common.designSystemBadge') : t('common.canvasBadge')}</span>
        <Icon
          icon={isDs ? 'heroicons:swatch' : 'heroicons:rectangle-stack'}
          className="h-3.5 w-3.5 text-subtle-foreground"
        />
      </div>
      <div className="truncate text-[12px] font-semibold text-foreground">{artifact.title}</div>
    </div>
  );
};

const ArchivedArtifactPreview: React.FC<{ artifact: ArtifactMeta; compact?: boolean }> = ({
  artifact,
  compact = false,
}) => {
  const { t } = useI18n();
  const compressed = artifact.archiveCompressedBytes;
  const original = artifact.archiveOriginalBytes;
  const savedPercent =
    typeof compressed === 'number' && typeof original === 'number' && original > 0 && compressed < original
      ? Math.round(((original - compressed) / original) * 100)
      : null;

  if (compact) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-black/[0.035] text-muted-foreground">
        <Icon icon="lucide:archive" className="h-3.5 w-3.5" />
      </div>
    );
  }

  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-black/[0.025] px-4 text-center">
      <div className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-border-strong bg-surface/90 text-muted-foreground shadow-2xs">
        <Icon icon="lucide:archive" className="h-5 w-5" />
      </div>
      <div className="space-y-0.5">
        <div className="text-[12.5px] font-medium text-foreground/80">
          {t('home.archivedStorageLabel')}
        </div>
        {typeof compressed === 'number' ? (
          <div className="flex items-center justify-center gap-1.5 text-[11.5px] tabular-nums text-muted-foreground">
            <span>{formatStorageBytes(compressed)}</span>
            {savedPercent !== null && savedPercent > 0 ? (
              <span className="rounded-full bg-black/[0.055] px-1.5 py-0.5 text-[10.5px] font-medium text-foreground/75">
                {t('home.archivedSavedBadge', { percent: savedPercent })}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
};

interface ArtifactThumbnailProps {
  projectId: string;
  artifact: ArtifactMeta;
  daemonBaseUrl?: string;
  daemonSessionToken?: string;
  fontFaceCss: string;
  compact?: boolean;
}

const ArtifactThumbnail: React.FC<ArtifactThumbnailProps> = ({
  projectId,
  artifact,
  daemonBaseUrl,
  daemonSessionToken,
  fontFaceCss,
  compact = false,
}) => {
  const cacheKey = `${projectId}/${artifact.id}@${artifact.updatedAt}`;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [inView, setInView] = useState(false);
  const [boxSize, setBoxSize] = useState<{ width: number; height: number }>({
    width: compact ? 64 : 380,
    height: compact ? 40 : 238,
  });
  const [imageThumb, setImageThumb] = useState<CachedThumbnailImage | null>(
    () => thumbnailImageCache.get(cacheKey) ?? null,
  );
  const [iframePayload, setIframePayload] = useState<ThumbnailPreviewPayload | null>(
    () => iframeHtmlCache.get(cacheKey) ?? null,
  );
  const [fetchError, setFetchError] = useState(false);
  const [visualLoaded, setVisualLoaded] = useState(() => Boolean(thumbnailImageCache.get(cacheKey)));

  useEffect(() => {
    const cachedImg = thumbnailImageCache.get(cacheKey) ?? null;
    const cachedIframe = iframeHtmlCache.get(cacheKey) ?? null;
    setImageThumb(cachedImg);
    setIframePayload(cachedIframe);
    setFetchError(false);
    setVisualLoaded(Boolean(cachedImg));
  }, [cacheKey]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) {
      return;
    }
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setBoxSize({ width: rect.width, height: rect.height });
      }
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) {
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        const intersecting = entries.some((entry) => entry.isIntersecting);
        setInView(intersecting);
      },
      { rootMargin: '260px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!inView || !daemonBaseUrl) {
      return;
    }

    const cachedImg = thumbnailImageCache.get(cacheKey);
    if (cachedImg) {
      setImageThumb(cachedImg);
      setVisualLoaded(true);
      return;
    }

    const controller = new AbortController();
    setFetchError(false);

    const thumbBridge =
      window.antielement?.getCachedThumbnail && window.antielement?.renderThumbnail
        ? {
            getCachedThumbnail: window.antielement.getCachedThumbnail,
            renderThumbnail: window.antielement.renderThumbnail,
          }
        : null;

    const load = async () => {
      if (thumbBridge) {
        const disk = await thumbBridge.getCachedThumbnail({
          projectId,
          artifactId: artifact.id,
          updatedAt: artifact.updatedAt,
        });
        if (controller.signal.aborted) {
          return;
        }
        if (disk.ok && disk.hit && disk.dataUrl && disk.width && disk.height) {
          const entry: CachedThumbnailImage = {
            dataUrl: disk.dataUrl,
            width: disk.width,
            height: disk.height,
          };
          thumbnailImageCache.set(cacheKey, entry);
          setImageThumb(entry);
          return;
        }
      } else {
        const cachedIframe = iframeHtmlCache.get(cacheKey);
        if (cachedIframe) {
          setIframePayload(cachedIframe);
          return;
        }
      }

      const detail = await withThumbFetchSlot(controller.signal, async () => {
        const res = await fetch(
          `${daemonBaseUrl}/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifact.id)}`,
          {
            signal: controller.signal,
            ...(daemonSessionToken
              ? { headers: { 'X-Antielement-Token': daemonSessionToken } }
              : {}),
          },
        );
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        return (await res.json()) as ArtifactDetail;
      });

      if (controller.signal.aborted) {
        return;
      }
      if (!detail.html || !detail.html.trim()) {
        setFetchError(true);
        return;
      }

      const built = buildThumbnailHtml(detail.html, fontFaceCss, {
        stylesheetUrls: getBuiltinCdnStylesheetUrlsForSources([detail.html]),
      });

      if (thumbBridge) {
        const rendered = await thumbBridge.renderThumbnail({
          projectId,
          artifactId: artifact.id,
          updatedAt: artifact.updatedAt,
          html: built.html,
          width: built.width,
          height: built.height,
        });
        if (controller.signal.aborted) {
          return;
        }
        if (rendered.ok && rendered.dataUrl && rendered.width && rendered.height) {
          const entry: CachedThumbnailImage = {
            dataUrl: rendered.dataUrl,
            width: rendered.width,
            height: rendered.height,
          };
          thumbnailImageCache.set(cacheKey, entry);
          setImageThumb(entry);
          return;
        }
      }

      iframeHtmlCache.set(cacheKey, built);
      setIframePayload(built);
    };

    void load().catch((err) => {
      if (!controller.signal.aborted && (err as Error).name !== 'AbortError') {
        setFetchError(true);
      }
    });

    return () => controller.abort();
  }, [
    inView,
    daemonBaseUrl,
    daemonSessionToken,
    projectId,
    artifact.id,
    artifact.updatedAt,
    cacheKey,
    fontFaceCss,
  ]);

  const iframeMetrics = useMemo(() => {
    if (!iframePayload) {
      return null;
    }
    const boxW = Math.max(1, boxSize.width);
    const boxH = Math.max(1, boxSize.height);
    const isMobile = iframePayload.width < 600;
    if (isMobile) {
      const scale = Math.min((boxW * 0.88) / iframePayload.width, (boxH * 0.92) / iframePayload.height);
      return {
        scale,
        frameW: iframePayload.width,
        frameH: iframePayload.height,
        left: (boxW - iframePayload.width * scale) / 2,
        top: (boxH - iframePayload.height * scale) / 2,
        isMobile: true,
      };
    }
    const scale = boxW / iframePayload.width;
    const frameH = Math.max(iframePayload.height, Math.ceil(boxH / scale));
    return {
      scale,
      frameW: iframePayload.width,
      frameH,
      left: 0,
      top: 0,
      isMobile: false,
    };
  }, [iframePayload, boxSize]);

  const mobileImageBox = useMemo(() => {
    if (!imageThumb || imageThumb.width >= 600 || compact) {
      return null;
    }
    const boxW = Math.max(1, boxSize.width);
    const boxH = Math.max(1, boxSize.height);
    const scale = Math.min((boxW * 0.88) / imageThumb.width, (boxH * 0.92) / imageThumb.height);
    const w = imageThumb.width * scale;
    const h = imageThumb.height * scale;
    return {
      left: (boxW - w) / 2,
      top: (boxH - h) / 2,
      width: w,
      height: h,
    };
  }, [imageThumb, boxSize, compact]);

  return (
    <div ref={containerRef} className="relative h-full w-full overflow-hidden">
      {fetchError || !daemonBaseUrl ? (
        <ArtifactThumbnailFallback artifact={artifact} compact={compact} />
      ) : (
        <>
          <div
            className={`pointer-events-none absolute inset-0 transition-opacity duration-200 ${
              visualLoaded ? 'opacity-0' : 'opacity-100'
            }`}
          >
            <ThumbnailSkeleton compact={compact} />
          </div>
          {imageThumb ? (
            mobileImageBox ? (
              <div
                className={`pointer-events-none absolute overflow-hidden rounded-[6px] border border-black/[0.08] bg-white shadow-[0_6px_18px_rgba(17,19,24,0.12)] transition-opacity duration-200 ${
                  visualLoaded ? 'opacity-100' : 'opacity-0'
                }`}
                style={{
                  left: `${mobileImageBox.left}px`,
                  top: `${mobileImageBox.top}px`,
                  width: `${mobileImageBox.width}px`,
                  height: `${mobileImageBox.height}px`,
                }}
              >
                <img
                  src={imageThumb.dataUrl}
                  alt=""
                  draggable={false}
                  onLoad={() => setVisualLoaded(true)}
                  onError={() => {
                    setImageThumb(null);
                    setFetchError(true);
                  }}
                  className="block h-full w-full object-cover object-top select-none"
                />
              </div>
            ) : (
              <img
                src={imageThumb.dataUrl}
                alt=""
                draggable={false}
                onLoad={() => setVisualLoaded(true)}
                onError={() => {
                  setImageThumb(null);
                  setFetchError(true);
                }}
                className={`pointer-events-none block h-full w-full object-cover object-top select-none transition-opacity duration-200 ${
                  visualLoaded ? 'opacity-100' : 'opacity-0'
                }`}
              />
            )
          ) : inView && iframePayload && iframeMetrics ? (
            <div
              className={`pointer-events-none absolute overflow-hidden bg-white transition-opacity duration-200 ${
                visualLoaded ? 'opacity-100' : 'opacity-0'
              } ${
                iframeMetrics.isMobile
                  ? 'rounded-[6px] border border-black/[0.08] shadow-[0_6px_18px_rgba(17,19,24,0.12)]'
                  : ''
              }`}
              style={{
                left: `${iframeMetrics.left}px`,
                top: `${iframeMetrics.top}px`,
                width: `${iframeMetrics.frameW}px`,
                height: `${iframeMetrics.frameH}px`,
                transform: `scale(${iframeMetrics.scale})`,
                transformOrigin: 'top left',
              }}
            >
              <iframe
                title={`thumb-${projectId}-${artifact.id}`}
                srcDoc={iframePayload.html}
                sandbox="allow-scripts"
                tabIndex={-1}
                loading="lazy"
                onLoad={() => setVisualLoaded(true)}
                className="pointer-events-none block h-full w-full border-0 bg-white"
              />
            </div>
          ) : null}
        </>
      )}
    </div>
  );
};

export const HomeView: React.FC<HomeViewProps> = ({
  projects,
  wsConnected,
  daemonPort,
  daemonBaseUrl,
  daemonSessionToken,
  trustedWorkspaces = [],
  deniedWorkspaces = [],
  hostsStatus,
  agentActivity = null,
  updateState,
  busyAction,
  onOpenArtifact,
  onTogglePin,
  onToggleLock,
  onArchiveArtifact,
  onUnarchiveArtifact,
  onRenameArtifact,
  onDuplicateArtifact,
  onMoveArtifact,
  onDeleteArtifact,
  onCreateProject,
  onUpdateProjectWorkspaces,
  onToggleWorkspaceTrust,
  onCreateStarterArtifact,
  onOpenImport,
  onOpenCapture,
  onOpenHostsGuide,
  onOpenChangelog,
}) => {
  const { t } = useI18n();
  const fontFaceCss = useMemo(() => buildBundledBuiltinFontFaceCss(), []);
  const [layoutView, setLayoutView] = useState<HomeLayoutView>('grid');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<HomeSortBy>('updated');
  const [typeFilter, setTypeFilter] = useState<HomeTypeFilter>('any');
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [showArchived, setShowArchived] = useState(false);

  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [newMode, setNewMode] = useState<'project' | 'design' | 'design-system'>('project');
  const [newName, setNewName] = useState('');
  const [dragActive, setDragActive] = useState(false);
  const [renameTarget, setRenameTarget] = useState<HomeArtifactEntry | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<HomeArtifactEntry | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<HomeArtifactEntry | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const showToast = (message: string) => {
    setToastMessage(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null);
      toastTimerRef.current = null;
    }, 2200);
  };

  const handleCopyArtifactId = async (project: ProjectManifest, artifact: ArtifactMeta) => {
    const value = `${project.id}/${artifact.id}`;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
      } else {
        const area = document.createElement('textarea');
        area.value = value;
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        document.execCommand('copy');
        document.body.removeChild(area);
      }
      showToast(t('home.toastCopied', { value }));
    } catch {
      showToast(t('home.toastId', { value }));
    }
  };

  const handleToggleArchiveEntry = async (project: ProjectManifest, artifact: ArtifactMeta) => {
    try {
      if (artifact.archived) {
        await onUnarchiveArtifact(project.id, artifact, { openAfterRestore: false });
        showToast(t('home.toastUnarchived', { title: artifact.title }));
        return;
      }
      const res = await onArchiveArtifact(project.id, artifact);
      const compressed = formatStorageBytes(res.compressedBytes);
      const savedPercent =
        res.originalBytes > 0 && res.savedBytes > 0
          ? Math.round((res.savedBytes / res.originalBytes) * 100)
          : 0;
      showToast(
        savedPercent > 0
          ? t('home.toastArchivedSaved', {
              title: artifact.title,
              compressed,
              percent: savedPercent,
            })
          : t('home.toastArchived', {
              title: artifact.title,
              compressed,
            }),
      );
    } catch {
      // ErrorDialog is surfaced by App.tsx.
    }
  };

  const allEntries = useMemo<HomeArtifactEntry[]>(() => {
    const out: HomeArtifactEntry[] = [];
    for (const project of projects) {
      for (const artifact of project.artifacts) {
        out.push({ project, artifact });
      }
    }
    return out;
  }, [projects]);

  const activeEntriesCount = useMemo(
    () => allEntries.filter(({ artifact }) => !artifact.archived).length,
    [allEntries],
  );
  const archivedEntriesCount = allEntries.length - activeEntriesCount;

  const filteredEntries = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const list = allEntries.filter(({ project, artifact }) => {
      if (!showArchived && artifact.archived) {
        return false;
      }
      const artKind = artifact.kind ?? 'design';
      if (typeFilter !== 'any' && artKind !== typeFilter) {
        return false;
      }
      if (pinnedOnly && !artifact.pinned) {
        return false;
      }
      if (query) {
        const hay = `${artifact.title} ${artifact.id} ${project.name} ${artifact.description ?? ''}`.toLowerCase();
        if (!hay.includes(query)) {
          return false;
        }
      }
      return true;
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'name') {
        return a.artifact.title.localeCompare(b.artifact.title);
      }
      return b.artifact.updatedAt.localeCompare(a.artifact.updatedAt);
    });
  }, [allEntries, showArchived, typeFilter, pinnedOnly, searchQuery, sortBy]);

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busyAction) {
      return;
    }
    if (newMode === 'project' || projects.length === 0) {
      await onCreateProject(newName.trim() || t('home.defaultProjectTitle'));
    } else {
      const targetProj = projects[0]?.id;
      if (!targetProj) {
        return;
      }
      await onCreateStarterArtifact(
        targetProj,
        newMode,
        newName.trim() ||
          (newMode === 'design-system'
            ? t('home.defaultDsTitle')
            : t('home.defaultArtifactTitle')),
      );
    }
    setNewName('');
    setNewMenuOpen(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      onOpenImport(file);
    }
  };

  const activeFiltersCount =
    (typeFilter !== 'any' ? 1 : 0) + (pinnedOnly ? 1 : 0) + (showArchived ? 1 : 0);

  const agyStatus = hostsStatus?.antigravity ?? null;
  const codexStatus = hostsStatus?.codex ?? null;
  const agyState = agyStatus?.state ?? 'not-installed';
  const codexState = codexStatus?.state ?? 'not-installed';
  const agyActive = agyState === 'connected';
  const codexActive = codexState === 'connected' || codexState === 'configured';
  const anyHostReady = agyActive || codexActive;
  const anyOutdated = Boolean(
    (agyStatus?.pluginInstalled && agyStatus.pluginOutdated) ||
      (codexStatus?.pluginInstalled && codexStatus.pluginOutdated),
  );

  const hostDotColor = (s: AiHostIntegrationStatus | null): string => {
    const st = s?.state ?? 'not-installed';
    if (st === 'connected' || st === 'configured') {
      return s?.pluginOutdated ? 'bg-amber-500' : 'bg-success';
    }
    if (st === 'needs-restart' || st === 'disabled') {
      return 'bg-amber-500';
    }
    return 'bg-accent';
  };

  const formatHostStateSummary = (s: AiHostIntegrationStatus | null): string => {
    const st = s?.state ?? 'not-installed';
    if (st === 'connected') {
      const base = t('home.hostStateConnected', {
        port: daemonPort ?? t('home.agyConnectedPortLive'),
      });
      return s?.pluginOutdated && s.pluginBundledVersion
        ? `${base} (${t('home.hostUpdateAvailable', { version: s.pluginBundledVersion })})`
        : base;
    }
    if (st === 'configured') {
      const base = t('home.hostStateReady');
      return s?.pluginOutdated && s.pluginBundledVersion
        ? `${base} (${t('home.hostUpdateAvailable', { version: s.pluginBundledVersion })})`
        : base;
    }
    if (st === 'needs-restart') return t('home.hostStateNeedsRestart');
    if (st === 'disabled') return t('home.hostStateDisabled');
    return t('home.hostStateNotInstalled');
  };

  const hostsPillLabel =
    agyActive && codexActive
      ? t('home.aiHosts')
      : agyActive
        ? t('home.antigravity')
        : codexActive
          ? t('home.codex')
          : agyState !== 'not-installed' && codexState === 'not-installed'
            ? t('home.antigravity')
            : codexState !== 'not-installed' && agyState === 'not-installed'
              ? t('home.codex')
              : t('home.connectAi');

  const hostsSummaryDotClass = anyHostReady
    ? anyOutdated
      ? 'bg-amber-500'
      : 'bg-success'
    : agyState === 'needs-restart' ||
        agyState === 'disabled' ||
        codexState === 'disabled'
      ? 'bg-amber-500'
      : 'bg-accent';

  const hostsTitle = t('home.hostsTooltip', {
    antigravity: formatHostStateSummary(agyStatus),
    codex: formatHostStateSummary(codexStatus),
  });
  const hasUpdateBadge =
    updateState?.status === 'available' || updateState?.status === 'ready-to-install';

  return (
    <div
      className="ae-view-in flex h-screen w-screen flex-col overflow-hidden bg-background text-foreground"
      onDragOver={(e) => {
        e.preventDefault();
        setDragActive(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) {
          return;
        }
        setDragActive(false);
      }}
      onDrop={handleDrop}
    >
      {/* Topbar: Wordmark + Artifacts Count | Language + Antigravity + Import + New */}
      <header
        className={`ae-drag-region flex h-[54px] shrink-0 items-center justify-between gap-4 ${getTitlebarPaddingClass('pr-5')}`}
      >
        <div className="flex min-w-0 items-center gap-3.5">
          <div className="flex shrink-0 items-center gap-2 select-none">
            <div className="flex items-baseline gap-1.5 text-[16px] leading-none">
              <span className="font-semibold tracking-[-0.025em] text-foreground">Antielement</span>
              <span className="font-normal tracking-[-0.015em] text-muted-foreground">Design</span>
            </div>
            <button
              type="button"
              onClick={onOpenChangelog}
              title={
                hasUpdateBadge && updateState?.release
                  ? t('home.updateAvailableTooltip', { version: updateState.release.version })
                  : t('home.releaseNotesTooltip')
              }
              aria-label={t('home.releaseNotesAria')}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium tabular-nums transition-colors ${
                hasUpdateBadge
                  ? 'border-accent/35 bg-accent/10 text-accent hover:border-accent/55'
                  : 'border-border bg-surface text-muted-foreground hover:border-border-strong hover:text-foreground'
              }`}
            >
              <span>v{APP_VERSION}</span>
              {hasUpdateBadge ? (
                <>
                  <span className="h-1.5 w-1.5 rounded-full bg-accent" />
                  <span>
                    {updateState?.status === 'ready-to-install'
                      ? t('home.updateBadgeRestart')
                      : t('home.updateBadgeUpdate')}
                  </span>
                </>
              ) : null}
            </button>
          </div>
          <div className="h-4 w-px shrink-0 bg-border" />
          <div className="inline-flex h-8.5 items-center gap-2 rounded-[10px] border border-border bg-surface px-3 text-[13.5px] font-semibold shadow-xs">
            <span>{t('home.artifacts')}</span>
            <span className="text-[12px] font-medium tabular-nums text-subtle-foreground">
              {showArchived ? allEntries.length : activeEntriesCount}
            </span>
          </div>
        </div>

        {/* Right: Language Switcher + AI Hosts Guide + Import + New */}
        <div className="flex items-center gap-2.5">
          <LanguageSwitcher variant="icon" />
          <Button
            variant="default"
            size="default"
            title={hostsTitle}
            className={`h-8.5 rounded-[10px] px-3 text-[13px] shadow-xs ${
              anyHostReady
                ? 'bg-surface text-foreground'
                : 'border-border-strong bg-surface text-foreground'
            }`}
            onClick={onOpenHostsGuide}
          >
            {agyActive && codexActive ? (
              <span className="inline-flex items-center gap-1" aria-hidden="true">
                <span className={`h-2 w-2 rounded-full ${hostDotColor(agyStatus)}`} />
                <span className={`h-2 w-2 rounded-full ${hostDotColor(codexStatus)}`} />
              </span>
            ) : (
              <span className={`h-2 w-2 rounded-full ${hostsSummaryDotClass}`} />
            )}
            <span>{hostsPillLabel}</span>
          </Button>
          <Button
            variant="default"
            size="default"
            className="h-8.5 rounded-[10px] bg-surface px-3.5 text-[13.5px] shadow-xs"
            onClick={onOpenCapture}
          >
            <Icon icon="lucide:scan" className="h-4 w-4" />
            <span>{t('home.capture')}</span>
          </Button>
          <Button
            variant="default"
            size="default"
            className="h-8.5 rounded-[10px] bg-surface px-3.5 text-[13.5px] shadow-xs"
            onClick={() => onOpenImport()}
          >
            <Icon icon="heroicons:arrow-up-tray" className="h-4 w-4" />
            <span>{t('home.import')}</span>
          </Button>

          <Popover open={newMenuOpen} onOpenChange={setNewMenuOpen}>
            <PopoverTrigger asChild>
              <Button
                variant="primary"
                size="default"
                className="h-8.5 rounded-[10px] bg-[#14161b] px-3.5 text-[13.5px] text-white shadow-xs hover:bg-[#232730] hover:brightness-100"
              >
                <Icon icon="heroicons:plus" className="h-4 w-4" />
                <span>{t('home.new')}</span>
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-76 rounded-2xl p-3">
              <div className="mb-2.5 flex items-center gap-1 rounded-[9px] border border-border bg-black/[0.04] p-0.5">
                <button
                  type="button"
                  onClick={() => setNewMode('project')}
                  className={`flex-1 cursor-pointer rounded-[7px] py-1 text-[11.5px] font-medium ${
                    newMode === 'project' || projects.length === 0
                      ? 'bg-surface text-foreground shadow-xs'
                      : 'text-muted-foreground'
                  }`}
                >
                  {t('home.newTabProject')}
                </button>
                {projects.length > 0 ? (
                  <>
                    <button
                      type="button"
                      onClick={() => setNewMode('design')}
                      className={`flex-1 cursor-pointer rounded-[7px] py-1 text-[11.5px] font-medium ${
                        newMode === 'design'
                          ? 'bg-surface text-foreground shadow-xs'
                          : 'text-muted-foreground'
                      }`}
                    >
                      {t('home.newTabDesign')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setNewMode('design-system')}
                      className={`flex-1 cursor-pointer rounded-[7px] py-1 text-[11.5px] font-medium ${
                        newMode === 'design-system'
                          ? 'bg-surface text-foreground shadow-xs'
                          : 'text-muted-foreground'
                      }`}
                    >
                      {t('home.newTabDesignSystem')}
                    </button>
                  </>
                ) : null}
              </div>

              <form onSubmit={(e) => void handleCreateSubmit(e)} className="space-y-2.5">
                <Input
                  autoFocus
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder={
                    newMode === 'project' || projects.length === 0
                      ? t('home.newProjectPlaceholder')
                      : newMode === 'design-system'
                        ? t('home.newDsPlaceholder')
                        : t('home.newArtifactPlaceholder')
                  }
                />
                <div className="flex justify-end gap-1.5">
                  <Button variant="ghost" size="xs" onClick={() => setNewMenuOpen(false)}>
                    {t('common.cancel')}
                  </Button>
                  <Button
                    type="submit"
                    variant="primary"
                    size="xs"
                    disabled={busyAction}
                    className="bg-[#14161b] text-white hover:bg-[#232730]"
                  >
                    {busyAction ? t('common.creating') : t('common.create')}
                  </Button>
                </div>
              </form>
            </PopoverContent>
          </Popover>
        </div>
      </header>

      {/* Multi-layered Elevated Concentric White Stage */}
      <main className="ae-window-stage relative flex min-h-0 flex-1 flex-col overflow-hidden bg-surface">
        {dragActive ? (
          <div className="absolute inset-2.5 z-40 flex flex-col items-center justify-center rounded-[8px] border-2 border-dashed border-accent bg-surface/95 backdrop-blur-sm">
            <Icon icon="heroicons:arrow-up-tray" className="mb-2 h-6 w-6 text-accent" />
            <div className="text-[14px] font-semibold">{t('home.dropTitle')}</div>
            <div className="mt-1 text-[12px] text-muted-foreground">
              {t('home.dropSubtitle')}
            </div>
          </div>
        ) : null}

        <div className="ae-scroll-y-centered min-h-0 flex-1 px-8 py-6">
          <div className="mx-auto max-w-[1320px]">
            {/* Workspace Sub-bar: Counts left, Search + Filter Popover + Grid|List right */}
            <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-baseline gap-3">
                <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-foreground">
                  {t('home.artifacts')}
                </h1>
                <span className="text-[13.5px] tabular-nums text-muted-foreground">
                  {t('home.countSummary', {
                    projectCount: projects.length,
                    projectUnit:
                      projects.length === 1
                        ? t('home.projectSingular')
                        : t('home.projectPlural'),
                    artifactCount: filteredEntries.length,
                    artifactUnit:
                      filteredEntries.length === 1
                        ? t('home.artifactSingular')
                        : t('home.artifactPlural'),
                  })}
                </span>
              </div>

              <div className="flex items-center gap-2">
                {searchOpen ? (
                  <div className="flex items-center gap-1.5 rounded-[10px] border border-border-strong bg-surface-elevated px-2.5">
                    <Icon icon="heroicons:magnifying-glass" className="h-4 w-4 text-muted-foreground" />
                    <input
                      autoFocus
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder={t('home.filterPlaceholder')}
                      className="h-9 w-48 bg-transparent text-[13.5px] text-foreground placeholder:text-subtle-foreground focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery('');
                        setSearchOpen(false);
                      }}
                      className="cursor-pointer text-muted-foreground hover:text-foreground"
                      aria-label={t('home.clearSearchAria')}
                    >
                      <Icon icon="heroicons:x-mark" className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ) : (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-9 w-9 rounded-[10px]"
                    onClick={() => setSearchOpen(true)}
                    aria-label={t('home.searchArtifactsAria')}
                  >
                    <Icon icon="heroicons:magnifying-glass" className="h-4 w-4" />
                  </Button>
                )}

                <Popover>
                  <PopoverTrigger asChild>
                    <Button
                      variant={activeFiltersCount > 0 ? 'active' : 'ghost'}
                      size="icon"
                      className="relative h-9 w-9 rounded-[10px]"
                      aria-label={t('home.filterAndSortAria')}
                    >
                      <Icon icon="lucide:list-filter" className="h-4 w-4" />
                      {activeFiltersCount > 0 ? (
                        <span className="absolute top-1.5 right-1.5 h-1.5 w-1.5 rounded-full bg-accent" />
                      ) : null}
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent align="end" className="w-[272px] rounded-[18px] p-2">
                    <button
                      type="button"
                      onClick={() => setSortBy((s) => (s === 'updated' ? 'name' : 'updated'))}
                      className="flex w-full cursor-pointer items-center justify-between rounded-lg border-b border-border/80 px-3 py-3 text-[14px] hover:bg-black/[0.035]"
                    >
                      <span>{t('home.sortBy')}</span>
                      <span className="flex items-center gap-1 text-[13.5px] text-muted-foreground">
                        {sortBy === 'updated' ? t('home.sortUpdated') : t('home.sortName')}
                        <Icon icon="heroicons:chevron-right" className="h-4 w-4" />
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        setTypeFilter((tVal) =>
                          tVal === 'any'
                            ? 'design-system'
                            : tVal === 'design-system'
                              ? 'design'
                              : 'any',
                        )
                      }
                      className="flex w-full cursor-pointer items-center justify-between rounded-lg border-b border-border/80 px-3 py-3 text-[14px] hover:bg-black/[0.035]"
                    >
                      <span>{t('home.type')}</span>
                      <span className="flex items-center gap-1 text-[13.5px] font-medium text-foreground">
                        {typeFilter === 'design-system'
                          ? t('common.designSystem')
                          : typeFilter === 'design'
                            ? t('common.design')
                            : t('home.typeAny')}
                        <Icon icon="heroicons:chevron-right" className="h-4 w-4 text-muted-foreground" />
                      </span>
                    </button>

                    <div className="flex items-center justify-between border-b border-border/80 px-3 py-3 text-[14px]">
                      <span>{t('home.pinned')}</span>
                      <Switch checked={pinnedOnly} onCheckedChange={setPinnedOnly} />
                    </div>

                    <div className="flex items-center justify-between px-3 py-3 text-[14px]">
                      <span className="flex items-center gap-1.5">
                        <span>{t('home.showArchived')}</span>
                        {archivedEntriesCount > 0 ? (
                          <span className="rounded-full bg-black/[0.06] px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground">
                            {archivedEntriesCount}
                          </span>
                        ) : null}
                      </span>
                      <Switch checked={showArchived} onCheckedChange={setShowArchived} />
                    </div>
                  </PopoverContent>
                </Popover>

                <div className="ml-0.5 flex items-center gap-0.5 rounded-[10px] border border-border bg-black/[0.045] p-[3px]">
                  <button
                    type="button"
                    onClick={() => setLayoutView('grid')}
                    title={t('home.gridView')}
                    aria-label={t('home.gridView')}
                    className={`inline-grid h-8 w-8.5 cursor-pointer place-items-center rounded-[7px] transition-all ${
                      layoutView === 'grid'
                        ? 'bg-surface text-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <Icon icon="heroicons:squares-2x2" className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setLayoutView('list')}
                    title={t('home.listView')}
                    aria-label={t('home.listView')}
                    className={`inline-grid h-8 w-8.5 cursor-pointer place-items-center rounded-[7px] transition-all ${
                      layoutView === 'list'
                        ? 'bg-surface text-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <Icon icon="heroicons:list-bullet" className="h-4 w-4" />
                  </button>
                </div>
              </div>
            </div>

            {/* 4-State Body */}
            {projects.length === 0 ? (
              <div className="mx-auto mt-14 max-w-[440px] rounded-2xl border border-border bg-surface-elevated p-6 text-center shadow-xs">
                <div className="mx-auto mb-3 inline-flex h-9 w-9 items-center justify-center rounded-xl border border-border bg-surface text-accent">
                  <Icon icon="heroicons:folder-plus" className="h-4.5 w-4.5" />
                </div>
                <h2 className="text-[15px] font-semibold tracking-[-0.015em]">
                  {t('home.emptyWorkspaceTitle')}
                </h2>
                <p className="mt-1.5 text-[12.5px] text-muted-foreground">
                  {t('home.emptyWorkspaceDesc')}
                </p>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                  <Button variant="default" onClick={onOpenHostsGuide}>
                    <span className={`h-2 w-2 rounded-full ${hostsSummaryDotClass}`} />
                    {t('home.connectAi')}
                  </Button>
                  <Button variant="default" onClick={() => onOpenImport()}>
                    <Icon icon="heroicons:arrow-up-tray" className="h-4 w-4" />
                    {t('home.importHtmlZip')}
                  </Button>
                  <Button
                    variant="primary"
                    disabled={busyAction}
                    className="bg-[#14161b] text-white hover:bg-[#232730]"
                    onClick={() => void onCreateProject(t('home.starterProjectName'))}
                  >
                    <Icon icon="heroicons:plus" className="h-4 w-4" />
                    {busyAction ? t('common.creating') : t('home.newProject')}
                  </Button>
                </div>
              </div>
            ) : filteredEntries.length === 0 ? (
              <div className="mx-auto mt-12 max-w-[420px] rounded-2xl border border-dashed border-border-strong p-6 text-center">
                {activeEntriesCount === 0 && archivedEntriesCount > 0 && !showArchived ? (
                  <>
                    <div className="mx-auto mb-2.5 inline-flex h-9 w-9 items-center justify-center rounded-xl border border-border bg-surface-elevated text-muted-foreground">
                      <Icon icon="lucide:archive" className="h-4.5 w-4.5" />
                    </div>
                    <p className="text-[13.5px] font-semibold text-foreground">
                      {t('home.allArchivedTitle')}
                    </p>
                    <p className="mt-1 text-[12px] text-muted-foreground">
                      {t('home.allArchivedDesc', { count: archivedEntriesCount })}
                    </p>
                    <div className="mt-4 flex justify-center gap-2">
                      <Button variant="default" onClick={() => setShowArchived(true)}>
                        <Icon icon="lucide:archive" className="h-3.5 w-3.5" />
                        {t('home.showArchivedAction')}
                      </Button>
                      <Button
                        variant="primary"
                        disabled={busyAction}
                        className="bg-[#14161b] text-white hover:bg-[#232730]"
                        onClick={() => {
                          const targetProj = projects[0]?.id;
                          if (targetProj) {
                            void onCreateStarterArtifact(
                              targetProj,
                              'design',
                              t('home.starterArtifactTitle'),
                            );
                          }
                        }}
                      >
                        <Icon icon="heroicons:plus" className="h-4 w-4" />
                        {t('home.loadStarterArtifact')}
                      </Button>
                    </div>
                  </>
                ) : (
                  <>
                    <p className="text-[13.5px] font-semibold text-foreground">
                      {t('home.noMatchingTitle')}
                    </p>
                    <p className="mt-1 text-[12px] text-muted-foreground">
                      {allEntries.length === 0
                        ? t('home.noMatchingEmptyDesc')
                        : t('home.noMatchingFilterDesc')}
                    </p>
                    <div className="mt-4 flex justify-center gap-2">
                      {allEntries.length > 0 ? (
                        <Button
                          variant="outline"
                          onClick={() => {
                            setTypeFilter('any');
                            setPinnedOnly(false);
                            setSearchQuery('');
                          }}
                        >
                          {t('home.resetFilters')}
                        </Button>
                      ) : (
                        <Button
                          variant="primary"
                          disabled={busyAction}
                          onClick={() => {
                            const targetProj = projects[0]?.id;
                            if (targetProj) {
                              void onCreateStarterArtifact(
                                targetProj,
                                'design',
                                t('home.starterArtifactTitle'),
                              );
                            }
                          }}
                        >
                          <Icon icon="heroicons:plus" className="h-4 w-4" />
                          {t('home.loadStarterArtifact')}
                        </Button>
                      )}
                    </div>
                  </>
                )}
              </div>
            ) : layoutView === 'grid' ? (
              <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
                {filteredEntries.map(({ project, artifact }) => {
                  const isDs = artifact.kind === 'design-system';
                  const isArchived = Boolean(artifact.archived);
                  const isCardAgentWorking = Boolean(
                    !isArchived &&
                      agentActivity &&
                      (agentActivity.phase === 'working' || agentActivity.phase === 'applying') &&
                      agentActivity.projectId === project.id &&
                      (!agentActivity.artifactId || agentActivity.artifactId === artifact.id),
                  );
                  return (
                    <div
                      key={`${project.id}/${artifact.id}`}
                      onClick={() => {
                        if (isArchived) {
                          setRestoreTarget({ project, artifact });
                        } else {
                          onOpenArtifact(project.id, artifact.id);
                        }
                      }}
                      className={`group cursor-pointer rounded-[14px] border p-3 shadow-[0_1px_2px_rgba(17,19,24,0.025),0_6px_18px_rgba(17,19,24,0.04)] transition-all duration-150 hover:-translate-y-0.5 hover:border-border-strong hover:shadow-[0_12px_26px_rgba(17,19,24,0.075)] ${
                        isArchived
                          ? 'border-dashed border-border-strong/80 bg-surface-elevated/60'
                          : isCardAgentWorking
                            ? 'border-accent/55 bg-surface ring-2 ring-accent/15'
                            : 'border-border bg-surface'
                      }`}
                    >
                      <div
                        className="relative aspect-[16/10] overflow-hidden rounded-[9px] border border-black/[0.06] bg-surface-elevated"
                        style={{
                          backgroundImage:
                            'radial-gradient(rgba(17, 19, 24, 0.09) 1px, transparent 1px)',
                          backgroundSize: '14px 14px',
                        }}
                      >
                        {isArchived ? (
                          <ArchivedArtifactPreview artifact={artifact} />
                        ) : (
                          <ArtifactThumbnail
                            projectId={project.id}
                            artifact={artifact}
                            daemonBaseUrl={daemonBaseUrl}
                            daemonSessionToken={daemonSessionToken}
                            fontFaceCss={fontFaceCss}
                          />
                        )}
                        {isCardAgentWorking ? (
                          <div className="ae-glass pointer-events-none absolute top-2.5 left-2.5 z-10 inline-flex items-center gap-1.5 rounded-full border border-accent/35 px-2.5 py-1 text-[11px] font-medium text-foreground shadow-sm">
                            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />
                            <span>{t('agent.homeWorkingBadge')}</span>
                          </div>
                        ) : null}
                        <div className="absolute top-2.5 right-2.5 z-10">
                          <ArtifactActionMenu
                            variant="card"
                            project={project}
                            artifact={artifact}
                            projects={projects}
                            busy={busyAction}
                            onTogglePin={() => onTogglePin(project.id, artifact)}
                            onToggleLock={() => onToggleLock(project.id, artifact)}
                            onToggleArchive={() => handleToggleArchiveEntry(project, artifact)}
                            onOpenRename={() => setRenameTarget({ project, artifact })}
                            onDuplicate={async () => {
                              await onDuplicateArtifact(project.id, artifact);
                              showToast(t('home.toastDuplicated', { title: artifact.title }));
                            }}
                            onCopyId={() => handleCopyArtifactId(project, artifact)}
                            onUpdateProjectWorkspaces={async (nextPaths, action) => {
                              const ok = await onUpdateProjectWorkspaces(project.id, nextPaths);
                              if (ok) {
                                showToast(
                                  action === 'add'
                                    ? t('actionMenu.repoToastAdded', { name: project.name })
                                    : t('actionMenu.repoToastRemoved', { name: project.name }),
                                );
                              }
                            }}
                            trustedWorkspaces={trustedWorkspaces}
                            deniedWorkspaces={deniedWorkspaces}
                            onToggleWorkspaceTrust={onToggleWorkspaceTrust}
                            onMoveToProject={async (targetProjectId) => {
                              const targetName =
                                projects.find((p) => p.id === targetProjectId)?.name ??
                                targetProjectId;
                              await onMoveArtifact(project.id, artifact, targetProjectId);
                              showToast(t('home.toastMovedTo', { target: targetName }));
                            }}
                            onOpenDelete={() => setDeleteTarget({ project, artifact })}
                          />
                        </div>
                      </div>

                      <div className="flex items-end justify-between gap-2 px-1 pt-3 pb-0.5">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`truncate text-[15px] font-semibold tracking-[-0.02em] ${
                                isArchived ? 'text-muted-foreground' : 'text-foreground'
                              }`}
                            >
                              {artifact.title}
                            </span>
                            {artifact.locked ? (
                              <span title={t('common.locked')}>
                                <Icon
                                  icon="lucide:lock"
                                  className="h-3.5 w-3.5 shrink-0 text-amber-600"
                                />
                              </span>
                            ) : null}
                            {artifact.pinned ? (
                              <Icon
                                icon="lucide:pin"
                                className="h-3.5 w-3.5 shrink-0 text-accent"
                              />
                            ) : null}
                          </div>
                          <div className="mt-0.5 flex items-center gap-1.5 text-[13px] text-muted-foreground">
                            <span className="truncate">{project.name}</span>
                            <span>·</span>
                            <span className="shrink-0">
                              {formatRelativeTime(artifact.updatedAt, t)}
                            </span>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          {isArchived ? (
                            <span className="inline-flex shrink-0 items-center gap-1 rounded-[6px] border border-border-strong bg-surface px-2 py-0.5 text-[11.5px] font-medium tracking-[-0.01em] text-muted-foreground">
                              <Icon icon="lucide:archive" className="h-3 w-3" />
                              <span>{t('common.archived')}</span>
                            </span>
                          ) : null}
                          {isDs ? (
                            <span className="inline-flex shrink-0 items-center gap-1 rounded-[6px] border border-black/[0.08] bg-black/[0.04] px-2 py-0.5 text-[11.5px] font-medium tracking-[-0.01em] text-[#3c404b]">
                              <Icon icon="heroicons:swatch" className="h-3 w-3 text-[#6c717d]" />
                              <span>{t('common.designSystem')}</span>
                            </span>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              /* Frameless List View: zero outer table box */
              <div>
                <div className="grid grid-cols-[2.2fr_1.2fr_0.9fr_0.7fr_104px] border-b border-border px-3 pb-2.5 text-[12px] font-medium tracking-wide text-subtle-foreground">
                  <span>{t('home.tableColArtifact')}</span>
                  <span>{t('home.tableColProject')}</span>
                  <span>{t('home.tableColType')}</span>
                  <span>{t('home.tableColUpdated')}</span>
                  <span className="text-right">{t('home.tableColAction')}</span>
                </div>
                {filteredEntries.map(({ project, artifact }) => {
                  const isDs = artifact.kind === 'design-system';
                  const isArchived = Boolean(artifact.archived);
                  return (
                    <div
                      key={`${project.id}/${artifact.id}`}
                      onClick={() => {
                        if (isArchived) {
                          setRestoreTarget({ project, artifact });
                        } else {
                          onOpenArtifact(project.id, artifact.id);
                        }
                      }}
                      className={`group grid h-[66px] cursor-pointer grid-cols-[2.2fr_1.2fr_0.9fr_0.7fr_104px] items-center rounded-[10px] border-b border-black/[0.055] px-3 transition-colors last:border-b-0 hover:bg-surface-elevated ${
                        isArchived ? 'opacity-85' : ''
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-3.5 pr-3">
                        <div className="h-10 w-16 shrink-0 overflow-hidden rounded-[8px] border border-border bg-surface-elevated">
                          {isArchived ? (
                            <ArchivedArtifactPreview artifact={artifact} compact />
                          ) : (
                            <ArtifactThumbnail
                              projectId={project.id}
                              artifact={artifact}
                              daemonBaseUrl={daemonBaseUrl}
                              daemonSessionToken={daemonSessionToken}
                              fontFaceCss={fontFaceCss}
                              compact
                            />
                          )}
                        </div>
                        <span
                          className={`truncate text-[14.5px] font-semibold tracking-[-0.02em] ${
                            isArchived ? 'text-muted-foreground' : 'text-foreground'
                          }`}
                        >
                          {artifact.title}
                        </span>
                        {isArchived ? (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-[6px] border border-border-strong bg-surface-elevated px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                            <Icon icon="lucide:archive" className="h-3 w-3" />
                            <span>
                              {typeof artifact.archiveCompressedBytes === 'number'
                                ? t('home.archivedSizeCompact', {
                                    compressed: formatStorageBytes(artifact.archiveCompressedBytes),
                                  })
                                : t('common.archived')}
                            </span>
                          </span>
                        ) : null}
                        {artifact.locked ? (
                          <span title={t('common.locked')}>
                            <Icon icon="lucide:lock" className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                          </span>
                        ) : null}
                        {artifact.pinned ? (
                          <Icon icon="lucide:pin" className="h-3.5 w-3.5 shrink-0 text-accent" />
                        ) : null}
                      </div>

                      <span className="truncate text-[13px] text-muted-foreground">
                        {project.name}
                      </span>

                      <div>
                        {isDs ? (
                          <span className="inline-flex items-center gap-1 rounded-[6px] border border-black/[0.08] bg-black/[0.04] px-2 py-0.5 text-[11.5px] font-medium tracking-[-0.01em] text-[#3c404b]">
                            <Icon icon="heroicons:swatch" className="h-3 w-3 text-[#6c717d]" />
                            <span>{t('common.designSystem')}</span>
                          </span>
                        ) : (
                          <span className="text-[13px] text-muted-foreground">
                            {t('common.design')}
                          </span>
                        )}
                      </div>

                      <span className="text-[13px] tabular-nums text-muted-foreground">
                        {formatRelativeTime(artifact.updatedAt, t)}
                      </span>

                      <div className="flex items-center justify-end gap-1.5">
                        <span className="text-[12.5px] font-medium text-accent opacity-0 transition-opacity group-hover:opacity-100">
                          {isArchived ? t('home.restoreArrow') : t('home.openArrow')}
                        </span>
                        <ArtifactActionMenu
                          variant="row"
                          project={project}
                          artifact={artifact}
                          projects={projects}
                          busy={busyAction}
                          onTogglePin={() => onTogglePin(project.id, artifact)}
                          onToggleLock={() => onToggleLock(project.id, artifact)}
                          onToggleArchive={() => handleToggleArchiveEntry(project, artifact)}
                          onOpenRename={() => setRenameTarget({ project, artifact })}
                          onDuplicate={async () => {
                            await onDuplicateArtifact(project.id, artifact);
                            showToast(t('home.toastDuplicated', { title: artifact.title }));
                          }}
                          onCopyId={() => handleCopyArtifactId(project, artifact)}
                          onUpdateProjectWorkspaces={async (nextPaths, action) => {
                            const ok = await onUpdateProjectWorkspaces(project.id, nextPaths);
                            if (ok) {
                              showToast(
                                action === 'add'
                                  ? t('actionMenu.repoToastAdded', { name: project.name })
                                  : t('actionMenu.repoToastRemoved', { name: project.name }),
                              );
                            }
                          }}
                          trustedWorkspaces={trustedWorkspaces}
                          deniedWorkspaces={deniedWorkspaces}
                          onToggleWorkspaceTrust={onToggleWorkspaceTrust}
                          onMoveToProject={async (targetProjectId) => {
                            const targetName =
                              projects.find((p) => p.id === targetProjectId)?.name ??
                              targetProjectId;
                            await onMoveArtifact(project.id, artifact, targetProjectId);
                            showToast(t('home.toastMovedTo', { target: targetName }));
                          }}
                          onOpenDelete={() => setDeleteTarget({ project, artifact })}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </main>

      <RenameArtifactDialog
        entry={renameTarget}
        onClose={() => setRenameTarget(null)}
        onRename={onRenameArtifact}
      />

      <DeleteArtifactDialog
        entry={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onDelete={onDeleteArtifact}
      />

      <RestoreArtifactDialog
        entry={restoreTarget}
        onClose={() => setRestoreTarget(null)}
        onRestore={async (projectId, artifact, openAfterRestore) => {
          await onUnarchiveArtifact(projectId, artifact, {
            openAfterRestore,
            suppressErrorDialog: true,
          });
          if (!openAfterRestore) {
            showToast(t('home.toastUnarchived', { title: artifact.title }));
          }
        }}
      />

      {toastMessage ? (
        <div
          role="status"
          aria-live="polite"
          className="ae-toast-in pointer-events-none fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-full border border-border-strong bg-[#14161b] px-3.5 py-1.5 text-[12.5px] font-medium text-white shadow-[var(--ae-shadow-pop)]"
        >
          {toastMessage}
        </div>
      ) : null}
    </div>
  );
};
